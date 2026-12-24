// Profile writes and the own-games bulk actions (phase-10 plan §7.3 ME-6a/b, ME-8, ME-12a/b, P10-1, P10-2; §8.16;
// §11). Server-only. Every P10 route checks the `account-v3` flag through `accountV3For()` (off → 404, the route does
// not exist yet for that viewer; guests are evaluated as `anon`).
//
// - getMyProfile / updateMyProfile: ME-6a/b. The update runs in one transaction (row lock, users UPDATE, the P9 share
//   flip when the profile turns PRIVATE, one audit_logs row); after commit: the `player:{key}` purges (data cache and
//   CDN), `profile:updated` to the member's own room and the old avatar's deletion (best effort; R2_SWEEP backstops).
// - createAvatarUpload: ME-8, a presigned PUT bound to `avatars/{viewer.ref}/` with type and size signed (D11).
// - listBlocks: `GET /api/me/blocks` (docs/native, 11-profile-settings-onboarding.md B5), a keyset page.
// - blockPlayer / unblockPlayer: ME-12a/b (`blocks:changed` to the BLOCKER's room only; the blocked user is never told).
// - reviewBatch: P10-1, P3's enqueue statement per game at JOB_PRIORITY.REVIEW_BATCH, after one classification read.
// - exportPgn: P10-2, a ReadableStream of keyset pages of 200 that stops when the request is aborted.
import "server-only";
import { randomUUID } from "node:crypto";
import { revalidateTag } from "next/cache";
import { ANALYSIS_MIN_PLIES, JOB_PRIORITY } from "@repo/contracts/internal/jobs";
import { decodeCursor, encodeCursor } from "@repo/contracts/http/cursor";
import { playerCacheTag } from "@repo/contracts/http/players";
import {
  AVATAR_EXT,
  AVATAR_KEY_RE,
  AVATAR_MAX_BYTES,
  AVATAR_TYPES,
  AVATAR_UPLOAD_EXPIRY_SEC,
  EXPORT_PGN_ALL_CAP,
  USERNAME_COOLDOWN_DAYS,
  initialsOf,
  type AvatarUploadBody,
  type AvatarUploadData,
  type BlockData,
  type BlockListItem,
  type ExportPgnQuery,
  type MyProfile,
  type ReviewBatchData,
  type UpdateProfileBody,
} from "@repo/contracts/http/profile";
import { BlocksChangedEvent, type ProfileField } from "@repo/contracts/socket/user";
import { Prisma } from "@repo/db";
import { enqueueAnalysisBatch } from "@repo/db/jobs";
import { buildPgn } from "@repo/game-core/pgn";
import { endMethodFromDb, winnerFromOutcome } from "@repo/game-core/snapshot";
import { ApiError } from "@/lib/api/api-error";
import { getRouteDeps } from "@/lib/api/context";
import { audit } from "@/lib/audit";
import type { Viewer } from "@/lib/auth/viewer";
import { pgnSiteOrigin } from "@/lib/games/site-origin";
import { rawDb, type GamesDb } from "@/lib/games/snapshot.server";
import { InternalFetchConfigError, internalFetch } from "@/lib/internal/fetch";
import { p10WebEnv, type R2Settings } from "@/lib/p10/env.server";
import { emitProfileUpdated } from "@/lib/prefs/emit.server";
import { prisma } from "@/lib/prisma";
import { deleteObject, headObject, presignPut } from "@/lib/r2/presign";
import { kickWorker } from "@/lib/services/analysis/kick";
import { headlineFactsColumns, headlineTextOfFacts, shownDisplayName, type HeadlineFacts } from "@/lib/data/players";
import { containsBlockedText } from "@/lib/profile/blocked-words";
import { RATING_HISTORY_WINDOW_DAYS } from "@/lib/profile/rating-history";

const DAY_MS = 86_400_000;

// ── Flag (account-v3) ────────────────────────────────────────────────────────────────────────────────────────────
export type AccountV3Flag = (viewer: Viewer | null) => Promise<boolean>;
const defaultFlag: AccountV3Flag = async (viewer) => {
  const { getFlags } = await import("@/lib/flags");
  return (await getFlags(viewer))["account-v3"];
};
let flag: AccountV3Flag = defaultFlag;

/** `account-v3` for a viewer (null = a guest, evaluated as `anon`; public routes always pass null: they read no session). */
export function accountV3For(viewer: Viewer | null): Promise<boolean> {
  return flag(viewer);
}

/** Test seam: replaces the flag reader; returns the restore function. */
export function setAccountV3Flag(next: AccountV3Flag): () => void {
  const previous = flag;
  flag = next;
  return () => {
    flag = previous;
  };
}

/** Throws 404 `not_found` while `account-v3` is off for the viewer (the P10 route does not exist for them yet). */
export async function requireAccountV3(viewer: Viewer | null): Promise<void> {
  if (!(await accountV3For(viewer))) throw new ApiError("not_found");
}

/** route()'s `gate` for the signed-in P10 routes (false → 404 before the limiter and the body). */
export const accountV3Gate = (viewer: Viewer): Promise<boolean> => accountV3For(viewer);

// ── Purges (`player:{key}`) ──────────────────────────────────────────────────────────────────────────────────────
export type PlayerPurger = {
  /** The data-cache entries (`getPublicPlayer`, the `/p/{u}` ISR page). Inside the request. */
  page(tag: string): void;
  /** The CDN copies of PLY-1…5 and `/p/{u}` (Vercel-Cache-Tag). In after(); a no-op off Vercel. */
  cdn(tag: string): Promise<void>;
};
const defaultPurger: PlayerPurger = {
  page: (tag) => {
    // Synchronously, inside the request (verify-2 M6: a revalidateTag that ran after a dynamic import resolved could
    // land after the handler had returned, when Next no longer applies the request's tags, so another tab's refetch
    // read the old body). next/cache needs a Next request context; outside one (a script) there is nothing to drop.
    try {
      revalidateTag(tag);
    } catch {
      // No request store (scripts, int tests): nothing cached here.
    }
  },
  cdn: async (tag) => {
    const { invalidateByTag } = await import("@vercel/functions");
    await invalidateByTag(tag);
  },
};
let purger: PlayerPurger = defaultPurger;

export function setPlayerPurger(next: PlayerPurger): () => void {
  const previous = purger;
  purger = next;
  return () => {
    purger = previous;
  };
}

/** Drops every cached copy of the players' public bodies (data cache now, CDN in `after`). */
export function purgePlayers(usernameKeys: readonly (string | null | undefined)[], after: (task: () => unknown) => void): void {
  const tags = [...new Set(usernameKeys.filter((k): k is string => Boolean(k)).map(playerCacheTag))];
  for (const tag of tags) purger.page(tag);
  if (tags.length) {
    after(async () => {
      for (const tag of tags) {
        try {
          await purger.cdn(tag);
        } catch (err) {
          getRouteDeps().log("warn", "profile.cdn_purge_failed", { reason: err instanceof Error ? err.name : "unknown" });
        }
      }
    });
  }
}

// ── ME-6a ───────────────────────────────────────────────────────────────────────────────────────────────────────
type ProfileRow = Partial<HeadlineFacts> & {
  username: string | null;
  usernameKey: string | null;
  displayName: string | null;
  name: string;
  bio: string | null;
  countryCode: string | null;
  visibility: "PUBLIC" | "PRIVATE";
  avatarUrl: string | null;
  avatarKey: string | null;
  usernameChangedAt: Date | null;
};

/** The 90-day window of the headline's rated games (the public profile's). */
const headlineSince = (now: Date) => new Date(now.getTime() - RATING_HISTORY_WINDOW_DAYS * DAY_MS);

export function myProfileSql(userId: bigint, lock: boolean, now: Date): Prisma.Sql {
  return Prisma.sql`SELECT username, "usernameKey", "displayName", name, bio, "countryCode", visibility::text AS visibility,
       "avatarUrl", "avatarKey", "usernameChangedAt", ${headlineFactsColumns(Prisma.sql`users.id`, headlineSince(now))}
  FROM users WHERE id = ${userId} ${lock ? Prisma.sql`FOR UPDATE` : Prisma.empty}`;
}

export function myProfileOf(row: ProfileRow, viewer: Pick<Viewer, "user">, now: Date): MyProfile {
  const displayName = (row.displayName ?? "").trim() || (row.name ?? "").trim().slice(0, 120) || row.username || "Player";
  const changeable = row.usernameChangedAt ? new Date(new Date(row.usernameChangedAt).getTime() + USERNAME_COOLDOWN_DAYS * DAY_MS) : null;
  return {
    username: row.username,
    displayName: displayName.slice(0, 120),
    initials: initialsOf(displayName, row.username) || "?",
    bio: row.bio,
    countryCode: row.countryCode,
    visibility: row.visibility === "PRIVATE" ? "private" : "public",
    avatarUrl: row.avatarUrl,
    // The public profile's headline ("BLITZ 1032?"), not the shell's label (verify-1 UI 7: the preview left it out).
    headlineRating: row.ratings !== undefined ? headlineTextOfFacts({ ratings: row.ratings, rated: row.rated ?? null, linked: row.linked ?? null }) : viewer.user.ratingLabel ? viewer.user.ratingLabel.slice(0, 40) : null,
    usernameChangeableAt: changeable && changeable.getTime() > now.getTime() ? changeable.toISOString() : null,
  };
}

export async function getMyProfile(db: GamesDb, viewer: Pick<Viewer, "id" | "user">, now: Date): Promise<MyProfile> {
  const rows = await db.$queryRaw<ProfileRow[]>(myProfileSql(viewer.id, false, now));
  const row = rows[0];
  if (!row) throw new ApiError("not_found");
  return myProfileOf(row, viewer, now);
}

// ── R2 (ME-8, ME-6b) ────────────────────────────────────────────────────────────────────────────────────────────
type R2Ready = { r2: R2Settings & { bucket: string }; mediaUrl: string };

/** The avatar bucket and the media base, or 503 `not_configured` (no R2 token on this deployment). */
export function avatarStorage(env: Readonly<Record<string, string | undefined>> = process.env): R2Ready {
  const settings = p10WebEnv(env);
  if (!settings.r2 || !settings.r2.bucket || !settings.mediaUrl) {
    throw new ApiError("not_configured", { message: "Photo uploads are not available right now." });
  }
  return { r2: { ...settings.r2, bucket: settings.r2.bucket }, mediaUrl: settings.mediaUrl };
}

/** `avatars/<userRef>/<uuid>.<ext>` (the key prefix is bound to the caller). */
export function avatarKeyFor(userRef: string, contentType: AvatarUploadBody["contentType"], uuid: string = randomUUID()): string {
  return `avatars/${userRef}/${uuid}.${AVATAR_EXT[contentType]}`;
}

/** ME-8. */
export async function createAvatarUpload(viewer: Pick<Viewer, "ref">, body: AvatarUploadBody, now: Date): Promise<AvatarUploadData> {
  if (body.bytes > AVATAR_MAX_BYTES) throw new ApiError("payload_too_large");
  const { r2, mediaUrl } = avatarStorage();
  const key = avatarKeyFor(viewer.ref, body.contentType);
  const put = await presignPut(r2, {
    bucket: r2.bucket,
    key,
    contentType: body.contentType,
    bytes: body.bytes,
    expiresSec: AVATAR_UPLOAD_EXPIRY_SEC,
    now,
  });
  return { uploadUrl: put.url, method: "PUT", headers: put.headers, key, publicUrl: `${mediaUrl}/${key}`, expiresAt: put.expiresAt.toISOString() };
}

/** ME-6b's verification of an uploaded key: own prefix, the object exists, ≤ 2 MiB, an allowed type. */
export async function verifyAvatarObject(r2: R2Ready["r2"], userRef: string, key: string): Promise<void> {
  if (!AVATAR_KEY_RE.test(key) || !key.startsWith(`avatars/${userRef}/`)) {
    throw new ApiError("conflict", { message: "Upload the photo again.", details: { reason: "avatar_missing" } });
  }
  const head = await headObject(r2, r2.bucket, key);
  if (!head.exists) throw new ApiError("conflict", { message: "Upload the photo again.", details: { reason: "avatar_missing" } });
  const type = (head.contentType ?? "").split(";")[0]!.trim().toLowerCase();
  if (head.bytes > AVATAR_MAX_BYTES || !(AVATAR_TYPES as readonly string[]).includes(type)) {
    throw new ApiError("conflict", { message: "Upload a PNG or JPG under 2 MB.", details: { reason: "avatar_missing" } });
  }
}

/** Deletes a replaced or cleared photo from storage; a failure is logged, never thrown (it runs after the response). */
export async function deleteAvatarObject(key: string, storage?: R2Ready): Promise<void> {
  try {
    const store = storage ?? avatarStorage();
    await deleteObject(store.r2, store.r2.bucket, key);
  } catch (err) {
    getRouteDeps().log("warn", "profile.avatar_delete_failed", { reason: err instanceof Error ? err.name : "unknown" });
  }
}

// ── ME-6b ───────────────────────────────────────────────────────────────────────────────────────────────────────
export type ProfileWriteCtx = { now: Date; requestId: string; after: (task: () => unknown) => void };

/** The fields a body changes, as `profile:updated` names them. */
export function changedFields(body: UpdateProfileBody, before: ProfileRow): ProfileField[] {
  const out: ProfileField[] = [];
  if (body.displayName !== undefined && body.displayName !== before.displayName) out.push("displayName");
  if (body.bio !== undefined && (body.bio || null) !== before.bio) out.push("bio");
  if (body.countryCode !== undefined && body.countryCode !== before.countryCode) out.push("country");
  if (body.visibility !== undefined && (body.visibility === "private" ? "PRIVATE" : "PUBLIC") !== before.visibility) out.push("visibility");
  if (body.avatar !== undefined && (body.avatar.kind === "initials" ? before.avatarKey !== null || before.avatarUrl !== null : body.avatar.key !== before.avatarKey)) {
    out.push("avatar");
  }
  return out;
}

/**
 * The blocked-word check of the free-text fields a body CHANGES (docs/native, 11-profile-settings-onboarding.md B13): a
 * member whose stored name predates the rule can still edit their country. 400 `validation_failed` with `fields`.
 */
export function assertCleanProfileText(body: UpdateProfileBody, changed: readonly ProfileField[]): void {
  const fields: Record<string, string> = {};
  if (changed.includes("displayName") && body.displayName && containsBlockedText(body.displayName)) fields.displayName = "Choose a different name.";
  if (changed.includes("bio") && body.bio && containsBlockedText(body.bio)) fields.bio = "Please leave out offensive words.";
  if (Object.keys(fields).length) throw new ApiError("validation_failed", { fields });
}

export async function updateMyProfile(viewer: Viewer, body: UpdateProfileBody, ctx: ProfileWriteCtx): Promise<MyProfile> {
  let avatar: { key: string | null; url: string | null } | undefined;
  let storage: R2Ready | null = null;
  if (body.avatar?.kind === "upload") {
    storage = avatarStorage();
    await verifyAvatarObject(storage.r2, viewer.ref, body.avatar.key);
    avatar = { key: body.avatar.key, url: `${storage.mediaUrl}/${body.avatar.key}` };
  } else if (body.avatar?.kind === "initials") {
    avatar = { key: null, url: null };
  }

  const result = await prisma.$transaction(async (client) => {
    const tx = rawDb(client);
    const before = (await tx.$queryRaw<ProfileRow[]>(myProfileSql(viewer.id, true, ctx.now)))[0];
    if (!before) throw new ApiError("not_found");
    const fields = changedFields(body, before);
    assertCleanProfileText(body, fields);
    const sets: Prisma.Sql[] = [];
    if (body.displayName !== undefined) sets.push(Prisma.sql`"displayName" = ${body.displayName}`);
    if (body.bio !== undefined) sets.push(Prisma.sql`bio = ${body.bio || null}`);
    if (body.countryCode !== undefined) sets.push(Prisma.sql`"countryCode" = ${body.countryCode}`);
    if (body.visibility !== undefined) sets.push(Prisma.sql`visibility = ${body.visibility === "private" ? "PRIVATE" : "PUBLIC"}::"ProfileVisibility"`);
    if (avatar) sets.push(Prisma.sql`"avatarKey" = ${avatar.key}, "avatarUrl" = ${avatar.url}`);
    let after = before;
    if (fields.length > 0) {
      after = (
        await tx.$queryRaw<ProfileRow[]>(Prisma.sql`UPDATE users SET ${Prisma.join(sets, ", ")} WHERE id = ${viewer.id}
          RETURNING username, "usernameKey", "displayName", name, bio, "countryCode", visibility::text AS visibility,
                    "avatarUrl", "avatarKey", "usernameChangedAt", ${headlineFactsColumns(Prisma.sql`users.id`, headlineSince(ctx.now))}`)
      )[0]!;
      // P9 handoff: a profile turning private stops showing the member's username on their position shares.
      if (fields.includes("visibility") && after.visibility === "PRIVATE") {
        await tx.$executeRaw(Prisma.sql`UPDATE shares SET "showUsername" = false
          WHERE "ownerId" = ${viewer.id} AND kind = 'POSITION'::"ShareKind" AND "showUsername"`);
      }
      await audit(tx, {
        category: "ACCOUNT",
        action: "account.profile_updated",
        actorKind: "USER",
        actorUserId: viewer.id,
        targetType: "user",
        targetId: viewer.ref,
        requestId: ctx.requestId,
        meta: { fields: fields.join(",") },
      });
    }
    return { before, after, fields };
  });

  const { before, after, fields } = result;
  if (fields.length > 0) {
    purgePlayers([after.usernameKey], ctx.after);
    const visibility = fields.includes("visibility") ? { private: after.visibility === "PRIVATE" } : {};
    ctx.after(() => emitProfileUpdated(viewer.ref, fields, ctx.now, visibility));
    const oldKey = before.avatarKey;
    if (fields.includes("avatar") && oldKey && oldKey !== after.avatarKey) {
      ctx.after(() => deleteAvatarObject(oldKey, storage ?? undefined));
    }
  }
  return myProfileOf(after, viewer, ctx.now);
}

// ── Blocks (ME-12a/b) ────────────────────────────────────────────────────────────────────────────────────────────
type TargetRow = { id: bigint; ref: string; username: string; usernameKey: string; isActive: boolean };

export function blockTargetSql(usernameKey: string): Prisma.Sql {
  return Prisma.sql`SELECT id, "referenceId" AS ref, username, "usernameKey", "isActive" FROM users WHERE "usernameKey" = ${usernameKey} LIMIT 1`;
}

/** A block in either direction between two users (the challenge accept check, the socket pairer's cold read). */
export function blockedEitherWaySql(a: bigint, b: bigint): Prisma.Sql {
  return Prisma.sql`SELECT EXISTS (SELECT 1 FROM user_blocks WHERE ("blockerId" = ${a} AND "blockedId" = ${b})
                                                         OR ("blockerId" = ${b} AND "blockedId" = ${a})) AS blocked`;
}

/** True when either user blocked the other. P9's challenge accept calls this (WP3A owns that route). */
export async function isBlockedEitherWay(db: GamesDb, a: bigint, b: bigint): Promise<boolean> {
  const rows = await db.$queryRaw<{ blocked: boolean }[]>(blockedEitherWaySql(a, b));
  return rows[0]?.blocked === true;
}

let emitFetch: typeof fetch | undefined;
/** Test seam for the `blocks:changed` transport. */
export function setBlocksEmitTransport(next: typeof fetch | undefined): () => void {
  const previous = emitFetch;
  emitFetch = next;
  return () => {
    emitFetch = previous;
  };
}

/** `blocks:changed` to the BLOCKER's own room only (never to the blocked user). Never throws. */
export async function emitBlocksChanged(blockerRef: string, username: string, blocked: boolean, at: Date): Promise<boolean> {
  const deps = getRouteDeps();
  const data = BlocksChangedEvent.safeParse({ v: 1, username, blocked });
  if (!data.success) return false;
  try {
    const res = await internalFetch("/internal/emit", {
      body: {
        v: 1 as const,
        targets: [{ userRef: blockerRef }],
        event: "blocks:changed" as const,
        data: data.data,
        dedupeKey: `blocks:${blockerRef}:${username.toLowerCase()}:${blocked ? 1 : 0}:${Math.floor(at.getTime() / 1000)}`,
      },
      ...(emitFetch ? { fetchImpl: emitFetch } : {}),
    });
    await res.arrayBuffer().catch(() => undefined);
    return res.ok;
  } catch (err) {
    deps.log("warn", "profile.emit_failed", {
      event: "blocks:changed",
      reason: err instanceof InternalFetchConfigError ? err.message : err instanceof Error ? err.name : "unknown",
    });
    return false;
  }
}

async function blockTarget(db: GamesDb, usernameKey: string): Promise<TargetRow | null> {
  const row = (await db.$queryRaw<TargetRow[]>(blockTargetSql(usernameKey)))[0];
  return row && row.isActive ? row : null;
}

/** ME-12a (idempotent: a second block keeps the first `createdAt`). */
export async function blockPlayer(db: GamesDb, viewer: Pick<Viewer, "id" | "ref">, usernameKey: string, ctx: ProfileWriteCtx): Promise<BlockData> {
  const target = await blockTarget(db, usernameKey);
  if (!target) throw new ApiError("not_found", { message: "No player with that username." });
  if (target.id === viewer.id) throw new ApiError("validation_failed", { message: "You can't block yourself.", details: { reason: "self" } });
  const rows = await db.$queryRaw<{ createdAt: Date }[]>(Prisma.sql`WITH ins AS (
    INSERT INTO user_blocks ("blockerId", "blockedId", "createdAt") VALUES (${viewer.id}, ${target.id}, ${ctx.now})
    ON CONFLICT ("blockerId", "blockedId") DO NOTHING RETURNING "createdAt")
  SELECT "createdAt" FROM ins UNION ALL
  SELECT "createdAt" FROM user_blocks WHERE "blockerId" = ${viewer.id} AND "blockedId" = ${target.id} AND NOT EXISTS (SELECT 1 FROM ins)`);
  ctx.after(() => emitBlocksChanged(viewer.ref, target.username, true, ctx.now));
  return { username: target.username, blockedAt: new Date(rows[0]?.createdAt ?? ctx.now).toISOString() };
}

type BlockListRow = {
  blockedId: bigint;
  createdAt: Date;
  username: string | null;
  displayName: string | null;
  name: string;
  avatarUrl: string | null;
};

/** One keyset page of the viewer's blocks, newest first (`user_blocks` primary key prefix `blockerId`). */
export function blockListSql(viewerId: bigint, after: { createdAt: Date; blockedId: bigint } | null, limit: number): Prisma.Sql {
  const keyset = after ? Prisma.sql`AND (b."createdAt", b."blockedId") < (${after.createdAt}, ${after.blockedId})` : Prisma.empty;
  return Prisma.sql`SELECT b."blockedId", b."createdAt", u.username, u."displayName", u.name, u."avatarUrl"
  FROM user_blocks b JOIN users u ON u.id = b."blockedId"
 WHERE b."blockerId" = ${viewerId} ${keyset}
 ORDER BY b."createdAt" DESC, b."blockedId" DESC
 LIMIT ${limit}`;
}

function blockCursorOf(raw: string | undefined): { createdAt: Date; blockedId: bigint } | null {
  if (!raw) return null;
  const parts = decodeCursor<[string, string]>(raw, 2);
  const at = typeof parts?.[0] === "string" ? new Date(parts[0]) : null;
  if (!parts || !at || Number.isNaN(at.getTime()) || typeof parts[1] !== "string" || !/^\d{1,19}$/.test(parts[1])) {
    throw new ApiError("validation_failed", { fields: { cursor: "Invalid cursor." } });
  }
  return { createdAt: at, blockedId: BigInt(parts[1]) };
}

/** The players the viewer blocked (a suspended or private player is still listed, so they can be unblocked). */
export async function listBlocks(
  db: GamesDb,
  viewer: Pick<Viewer, "id">,
  query: { cursor?: string; limit: number },
): Promise<{ items: BlockListItem[]; nextCursor: string | null }> {
  const rows = await db.$queryRaw<BlockListRow[]>(blockListSql(viewer.id, blockCursorOf(query.cursor), query.limit + 1));
  const page = rows.slice(0, query.limit);
  const last = page[page.length - 1];
  return {
    items: page.map((row) => {
      const displayName = shownDisplayName(row).slice(0, 120);
      return {
        username: row.username,
        displayName,
        avatarUrl: row.avatarUrl,
        initials: initialsOf(displayName, row.username) || "?",
        blockedAt: new Date(row.createdAt).toISOString(),
      };
    }),
    nextCursor: rows.length > query.limit && last ? encodeCursor([new Date(last.createdAt).toISOString(), last.blockedId.toString()]) : null,
  };
}

/** ME-12b (204 whether or not a block existed; an unknown handle is a no-op too). */
export async function unblockPlayer(db: GamesDb, viewer: Pick<Viewer, "id" | "ref">, usernameKey: string, ctx: ProfileWriteCtx): Promise<void> {
  const rows = await db.$queryRaw<{ username: string }[]>(Prisma.sql`DELETE FROM user_blocks b USING users u
    WHERE b."blockerId" = ${viewer.id} AND b."blockedId" = u.id AND u."usernameKey" = ${usernameKey}
    RETURNING u.username`);
  const username = rows[0]?.username;
  if (username) ctx.after(() => emitBlocksChanged(viewer.ref, username, false, ctx.now));
}

// ── P10-1 review batch ──────────────────────────────────────────────────────────────────────────────────────────
type BatchRow = {
  ref: string;
  gameId: bigint | null;
  status: string | null;
  plyCount: number | null;
  analysisStatus: string | null;
  isPlayer: boolean;
};

/** The classification read: one row per requested ref (unknown refs come back with no game). */
export function reviewBatchSql(viewerId: bigint, refs: readonly string[]): Prisma.Sql {
  return Prisma.sql`SELECT r.ref, g.id AS "gameId", g.status::text AS status, g."plyCount", g."analysisStatus"::text AS "analysisStatus",
       (me."userId" IS NOT NULL) AS "isPlayer"
  FROM unnest(${[...refs]}::text[]) WITH ORDINALITY AS r(ref, ord)
  LEFT JOIN games g ON g."referenceId" = r.ref
  LEFT JOIN game_players me ON me."gameId" = g.id AND me."userId" = ${viewerId}
 ORDER BY r.ord`;
}

export async function reviewBatch(db: GamesDb, viewer: Pick<Viewer, "id" | "ref">, refs: readonly string[], ctx: ProfileWriteCtx): Promise<ReviewBatchData> {
  const unique = [...new Set(refs)];
  const rows = await db.$queryRaw<BatchRow[]>(reviewBatchSql(viewer.id, unique));
  const out: ReviewBatchData = { queued: 0, alreadyDone: 0, skipped: [] };
  let seq = 0;
  let latestRunAt: Date | null = null;
  const eligible: BatchRow[] = [];
  for (const row of rows) {
    if (!row.gameId || !row.isPlayer) {
      out.skipped.push({ ref: row.ref, reason: "not_player" });
      continue;
    }
    if (row.status === "IN_PROGRESS" || row.status === "WAITING_FOR_OPPONENT") {
      out.skipped.push({ ref: row.ref, reason: "in_progress" });
      continue;
    }
    if (row.status !== "COMPLETED") {
      out.skipped.push({ ref: row.ref, reason: "not_finished" });
      continue;
    }
    if (Number(row.plyCount ?? 0) < ANALYSIS_MIN_PLIES || row.analysisStatus === "SKIPPED") {
      out.skipped.push({ ref: row.ref, reason: "too_short" });
      continue;
    }
    if (row.analysisStatus === "DONE") {
      out.alreadyDone += 1;
      continue;
    }
    eligible.push(row);
  }
  // NONE → a new job; QUEUED/RUNNING → the priority is raised (never lowered); FAILED → P3's raise policy leaves a
  // terminal job alone, which counts as done (the review ended; Retry on the review page is the one revive path).
  // Every eligible game in ONE statement (plan §7.3 P10-1; verify-1 C5), whatever the batch size.
  const results = await enqueueAnalysisBatch(
    db,
    eligible.map((row) => ({ gameId: BigInt(row.gameId!), gameRef: row.ref, priority: JOB_PRIORITY.REVIEW_BATCH, reason: "opened" as const, fairSeq: seq++ })),
  );
  for (const row of eligible) {
    const result = results.get(String(row.gameId)) ?? { outcome: "ineligible" as const };
    if (result.outcome === "created" || result.outcome === "updated") {
      out.queued += 1;
      if (!latestRunAt || result.job.runAt > latestRunAt) latestRunAt = result.job.runAt;
    } else if (result.outcome === "unchanged" && (result.job.status === "QUEUED" || result.job.status === "RUNNING")) {
      out.queued += 1;
    } else if (result.outcome === "unchanged") {
      out.alreadyDone += 1;
    } else {
      out.skipped.push({ ref: row.ref, reason: "too_short" });
    }
  }
  if (out.queued > 0) {
    const runAt = latestRunAt ?? ctx.now;
    ctx.after(() => kickWorker({ v: 1, reason: "opened", runAt: runAt.toISOString() }));
  }
  return out;
}

// ── P10-2 PGN export ────────────────────────────────────────────────────────────────────────────────────────────
/** Keyset page size of `all=1`. */
export const EXPORT_PGN_PAGE = 200;

type PgnRow = {
  id: bigint;
  ref: string;
  endedAt: Date;
  pgn: string | null;
  mode: string;
  startedAt: Date | null;
  createdAt: Date;
  whiteName: string | null;
  blackName: string | null;
  startingFen: string;
  moves: string | null;
  moveClocksMs: number[] | null;
  timeClass: string | null;
  initialTimeSeconds: number;
  incrementSeconds: number;
  endMethod: string | null;
  outcome: string | null;
};

const PGN_COLUMNS = Prisma.sql`g.id, g."referenceId" AS ref, gp."endedAt", g.pgn, g.mode::text AS mode, g."startedAt", g."createdAt",
       g."whiteName", g."blackName", g."startingFen", g.moves, g."moveClocksMs", g."timeClass"::text AS "timeClass",
       g."initialTimeSeconds", g."incrementSeconds", g."endMethod"::text AS "endMethod", g.outcome::text AS outcome`;

/** `refs=…`: the viewer's finished games among the refs (one statement, newest first). */
export function exportRefsSql(viewerId: bigint, refs: readonly string[]): Prisma.Sql {
  return Prisma.sql`SELECT ${PGN_COLUMNS}
  FROM games g JOIN game_players gp ON gp."gameId" = g.id AND gp."userId" = ${viewerId}
 WHERE g."referenceId" = ANY(${[...refs]}::text[]) AND gp.result = ANY('{WIN,LOSS,DRAW}'::"PlayerResult"[])
 ORDER BY gp."endedAt" DESC, g.id DESC`;
}

/** `all=1`: one keyset page of the viewer's finished games (`game_players_userId_endedAt_gameId_idx`). */
export function exportPageSql(viewerId: bigint, after: { endedAt: Date; gameId: bigint } | null, limit: number): Prisma.Sql {
  const keyset = after ? Prisma.sql`AND (gp."endedAt", gp."gameId") < (${after.endedAt}, ${after.gameId})` : Prisma.empty;
  return Prisma.sql`SELECT ${PGN_COLUMNS}
  FROM game_players gp JOIN games g ON g.id = gp."gameId"
 WHERE gp."userId" = ${viewerId} AND gp.result = ANY('{WIN,LOSS,DRAW}'::"PlayerResult"[]) ${keyset}
 ORDER BY gp."endedAt" DESC, gp."gameId" DESC
 LIMIT ${limit}`;
}

const MODE: Record<string, "BOT" | "FRIEND" | "ONLINE" | "TOURNAMENT"> = {
  BOT: "BOT",
  LEGEND_BOT: "BOT",
  ONLINE: "ONLINE",
  TOURNAMENT: "TOURNAMENT",
};

/**
 * The Seven Tag Roster (Event, Site, Date, Round, White, Black, Result) completed with the PGN standard's unknown values
 * where a stored or built PGN leaves a tag out (P2's builder writes no Round), inserted in roster order.
 */
export function withSevenTagRoster(pgn: string): string {
  const roster: [string, string][] = [["Event", "?"], ["Site", "?"], ["Date", "????.??.??"], ["Round", "-"], ["White", "?"], ["Black", "?"], ["Result", "*"]];
  const lines = pgn.split("\n");
  const tagEnd = lines.findIndex((l) => !/^\[[A-Za-z0-9_]+ "/.test(l));
  const tags = lines.slice(0, tagEnd === -1 ? lines.length : tagEnd);
  const rest = lines.slice(tags.length);
  const out: string[] = [];
  for (const [name, unknown] of roster) {
    const line = tags.find((l) => l.startsWith(`[${name} "`));
    out.push(line ?? `[${name} "${unknown}"]`);
  }
  for (const l of tags) if (!roster.some(([n]) => l.startsWith(`[${n} "`))) out.push(l);
  return [...out, ...rest].join("\n");
}

/** A game's PGN: the stored one, else built from the columns (legacy rows; never written back: GETs do not write). */
export function pgnOfRow(row: PgnRow): string {
  return withSevenTagRoster(rawPgnOfRow(row));
}

function rawPgnOfRow(row: PgnRow): string {
  if (row.pgn && row.pgn.trim()) return row.pgn.trim();
  const method = endMethodFromDb(row.endMethod as Parameters<typeof endMethodFromDb>[0]);
  const untimed = row.timeClass === "UNTIMED";
  const siteOrigin = pgnSiteOrigin();
  return buildPgn({
    ref: row.ref,
    mode: MODE[row.mode] ?? "FRIEND",
    date: new Date(row.startedAt ?? row.createdAt).getTime(),
    white: row.whiteName ?? "White",
    black: row.blackName ?? "Black",
    startFen: row.startingFen,
    moves: row.moves ?? "",
    clocksMs: untimed ? [] : (row.moveClocksMs ?? []),
    result: method ? { winner: winnerFromOutcome(row.outcome as Parameters<typeof winnerFromOutcome>[0]), method } : null,
    tc: untimed ? null : { initialMs: row.initialTimeSeconds * 1000, incrementMs: row.incrementSeconds * 1000 },
    ...(siteOrigin ? { siteOrigin } : {}),
  }).trim();
}

export type ExportPgnHooks = {
  /** Called once per database page read (the abort test counts them). */
  onPage?: (n: number) => void;
  /** Keyset page size of `all=1` (default EXPORT_PGN_PAGE; the abort test uses a small one). */
  pageSize?: number;
};

/**
 * P10-2's body: PGNs separated by a blank line. `refs`: one statement. `all=1`: keyset pages of 200 until the end or
 * EXPORT_PGN_ALL_CAP games (then a closing PGN comment pointing to Account › Download your data). The loop checks the
 * request's abort signal before every page, so a cancelled download stops reading the database.
 */
export function exportPgnStream(db: GamesDb, viewerId: bigint, query: ExportPgnQuery, signal: AbortSignal, hooks: ExportPgnHooks = {}): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let pages = 0;
  let written = 0;
  let cursor: { endedAt: Date; gameId: bigint } | null = null;
  let done = false;
  const pull = async (controller: ReadableStreamDefaultController<Uint8Array>): Promise<void> => {
    if (done) return;
    if (signal.aborted) {
      done = true;
      controller.close();
      return;
    }
    let rows: PgnRow[];
    if (query.refs) {
      rows = await db.$queryRaw<PgnRow[]>(exportRefsSql(viewerId, query.refs));
      done = true;
    } else {
      const left = EXPORT_PGN_ALL_CAP - written;
      const size = Math.min(hooks.pageSize ?? EXPORT_PGN_PAGE, left);
      rows = await db.$queryRaw<PgnRow[]>(exportPageSql(viewerId, cursor, size));
      const last = rows[rows.length - 1];
      if (last) cursor = { endedAt: new Date(last.endedAt), gameId: BigInt(last.id) };
      if (rows.length < size || written + rows.length >= EXPORT_PGN_ALL_CAP) done = true;
    }
    pages += 1;
    hooks.onPage?.(pages);
    if (signal.aborted) {
      done = true;
      controller.close();
      return;
    }
    const text = rows.map((r) => `${pgnOfRow(r)}\n\n`).join("");
    written += rows.length;
    if (text) controller.enqueue(encoder.encode(text));
    if (done) {
      if (!query.refs && written >= EXPORT_PGN_ALL_CAP) {
        controller.enqueue(encoder.encode(`{ This file holds your ${EXPORT_PGN_ALL_CAP} most recent games. Download every game from Settings › Account › Download your data. }\n`));
      }
      controller.close();
    }
  };
  return new ReadableStream<Uint8Array>({
    pull: (controller) =>
      pull(controller).catch((err: unknown) => {
        done = true;
        controller.error(err);
      }),
    cancel: () => {
      done = true;
    },
  });
}

/** The name the archive shows for the viewer (the download's file name falls back to it). */
export function exportOwnerName(row: { username: string | null; displayName: string | null; name: string }): string {
  return row.username ?? shownDisplayName(row);
}

// Admin tournament writes (phase-12 plan §7.3 ADM-8b, 8d, 8e, 8f, §4.14, §7.8, §10.3, D12-18, D-D):
//
//   createTournament   ADM-8b (Idempotency-Key): server refinements (start ≥ now + 10 min and ≤ 60 days; the cap
//                      ≤ TOURNAMENT_MAX_PLAYERS), PUBLISHED positions in the given order (snapshot of FEN, label, note),
//                      slug + invite code (retry on a unique collision), lobby and late-entry times, no auto-join
//   updateTournament   ADM-8d (If-Match = updatedAt epoch ms → 412): before the start only (409 already_started); a
//                      moved start moves the lobby, the late entry and the reminder rows; `rotateInviteCode`
//   cancelAsAdmin      ADM-8e: Clerk reverification when it has players (P10's seam, D-D), then the domain cancel
//   duplicateTournament ADM-8f (Idempotency-Key): the same tournament with a new start (positions copied from the
//                      source's snapshot, the cap clamped to today's TOURNAMENT_MAX_PLAYERS)
//
// Each write is one transaction; `after()` pushes WS-7, purges the list / snapshot / schedule tags, writes the audit
// row (actor ADMIN, meta: slug, name, field NAMES) and sends `admin_action`. Admin authorisation is the route wrapper's
// (`auth: "admin"`, the DB role); nothing here trusts a Clerk claim.
import {
  ADMIN_FORM_COPY,
  maxPlayersIssue,
  tournamentStartIssue,
  type AdminFieldIssue,
  type AdminTournamentDetail,
  type CancelTournamentData,
  type TournamentCreate,
  type TournamentCreated,
  type TournamentDuplicated,
  type TournamentPatch,
} from "@repo/contracts/http/admin";
import { tournamentPath } from "@repo/contracts/http/tournaments";
import { Prisma } from "@repo/db";
import type { SqlClient } from "@repo/db/live";
import { randomBytes } from "node:crypto";
import { epochMs, msOf, utcTs } from "@repo/domain/tournaments/dto";
import { newInviteCode, slugFor } from "@repo/domain/tournaments/invite";
import { cancelTournament, lockTournament } from "@repo/domain/tournaments/lifecycle";
import { endsAtFor, lateJoinUntilFor, lobbyOpensAtFor, TOURNAMENT_CLOCKS } from "@repo/domain/tournaments/limits";
import { moveRemindersSql, reminderRunAt } from "@repo/domain/tournaments/reminders";
import { ApiError } from "@/lib/api/api-error";
import { readIdempotencyKey, requestHash, withIdempotency, type IdempotentOutcome } from "@/lib/api/idempotency";
import { audit } from "@/lib/audit";
import type { Viewer } from "@/lib/auth/viewer";
import { adminDetailOf, adminDetailSql } from "@/lib/data/admin/tournaments";
import { dispatchWriter, kickReminder } from "@/lib/data/tournament-reminders";
import { captureAdminAction, inviteUrlFor, purgeTournamentCdn, purgeTournamentPages, refusalError, tournamentDb, tournamentTx } from "@/lib/data/tournaments";
import { tournamentMaxPlayers } from "@/lib/env-server";
import { pushSchedule } from "@/lib/realtime/tournament-schedule";
import { afterCancel, CANCEL_PURGE } from "@/lib/services/tournament-lifecycle";
import { appUrl } from "@/lib/site-url";

export const ADMIN_TX_OPTIONS = { maxWait: 5_000, timeout: 10_000 } as const;
const SLUG_ATTEMPTS = 4;

type After = (task: () => unknown) => void;

export interface AdminWriteContext {
  viewer: Viewer;
  now: Date;
  requestId: string;
  after: After;
  req: Request;
}

function validation(issues: (AdminFieldIssue | null)[]): void {
  const real = issues.filter((i): i is AdminFieldIssue => i !== null);
  if (!real.length) return;
  throw new ApiError("validation_failed", { fields: Object.fromEntries(real.map((i) => [i.path, i.message])) });
}

/** A cuid-shaped tournament ref (raw SQL has no Prisma `@default(cuid())`). */
export function newTournamentRef(nowMs: number): string {
  const time = nowMs.toString(36).padStart(8, "0").slice(-8);
  let random = "";
  for (const b of randomBytes(16)) random += (b % 36).toString(36);
  return `c${time}${random}`;
}

// ── Positions ───────────────────────────────────────────────────────────────────────────────────────────────────────
interface PositionPick {
  chessPositionId: bigint | null;
  fen: string;
  label: string;
  note: string | null;
  hasLegend: boolean;
}

/** "Byrne vs Fischer, New York 1956" (≤ 80) from the position row, or its title. */
export function positionLabel(p: { title: string | null; white: string | null; black: string | null; event: string | null; year: number | null }): string {
  if (p.title?.trim()) return p.title.trim().slice(0, 80);
  const players = [p.white?.trim(), p.black?.trim()].filter(Boolean).join(" vs ");
  const where = [p.event?.trim(), p.year ? String(p.year) : null].filter(Boolean).join(" ");
  return ([players, where].filter(Boolean).join(", ") || "Starting position").slice(0, 80);
}

async function publishedPositions(tx: SqlClient, refs: readonly string[]): Promise<PositionPick[]> {
  if (new Set(refs).size !== refs.length) {
    throw new ApiError("validation_failed", { fields: { positionRefs: "Pick each position once." } });
  }
  const rows = await tx.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
    SELECT id, "referenceId" AS ref, fen, title, "whitePlayerName" AS white, "blackPlayerName" AS black,
           "tournamentName" AS event, year, blurb, ("whitePlayerId" IS NOT NULL OR "blackPlayerId" IS NOT NULL) AS "hasLegend"
      FROM chess_positions WHERE "referenceId" = ANY(${[...refs]}::text[]) AND status = 'PUBLISHED'`);
  const byRef = new Map(rows.map((r) => [String(r.ref), r]));
  const missing = refs.filter((r) => !byRef.has(r));
  if (missing.length) throw new ApiError("validation_failed", { fields: { positionRefs: "Pick published positions only." } });
  return refs.map((ref) => {
    const r = byRef.get(ref)!;
    return {
      chessPositionId: BigInt(r.id as bigint),
      fen: String(r.fen),
      label: positionLabel({
        title: typeof r.title === "string" ? r.title : null,
        white: typeof r.white === "string" ? r.white : null,
        black: typeof r.black === "string" ? r.black : null,
        event: typeof r.event === "string" ? r.event : null,
        year: r.year === null || r.year === undefined ? null : Number(r.year),
      }),
      note: typeof r.blurb === "string" && r.blurb.trim() ? r.blurb.trim().slice(0, 200) : null,
      hasLegend: r.hasLegend === true,
    };
  });
}

async function hostIdOf(tx: SqlClient, hostRef: string | null | undefined): Promise<bigint | null> {
  if (!hostRef) return null;
  const rows = await tx.$queryRaw<{ id: bigint }[]>(Prisma.sql`SELECT id FROM users WHERE "referenceId" = ${hostRef} AND "isActive"`);
  if (!rows[0]) throw new ApiError("validation_failed", { fields: { hostRef: "No active member has that reference." } });
  return BigInt(rows[0].id);
}

function insertPositionsSql(tournamentId: bigint, positions: readonly PositionPick[]): Prisma.Sql {
  const values = positions.map(
    (p, i) => Prisma.sql`(${tournamentId}::bigint, ${i}::smallint, ${p.chessPositionId}::bigint, ${p.fen}, ${p.label}::varchar(80), ${p.note}::varchar(200))`,
  );
  return Prisma.sql`INSERT INTO tournament_positions ("tournamentId", "order", "chessPositionId", fen, label, note) VALUES ${Prisma.join(values, ", ")}`;
}

// ── Insert ──────────────────────────────────────────────────────────────────────────────────────────────────────────
interface NewTournament {
  name: string;
  description: string;
  clock: keyof typeof TOURNAMENT_CLOCKS;
  durationMinutes: number;
  startsAt: Date;
  maxParticipants: number;
  visibility: "public" | "invite";
  hostUserId: bigint | null;
  createdBy: bigint;
  positions: PositionPick[];
  now: Date;
}

async function insertTournament(tx: SqlClient, t: NewTournament): Promise<{ id: bigint; ref: string; slug: string; inviteCode: string }> {
  const tc = TOURNAMENT_CLOCKS[t.clock];
  const lobbyOpensAt = lobbyOpensAtFor(t.startsAt);
  const lateJoinUntil = lateJoinUntilFor(endsAtFor(t.startsAt, t.durationMinutes));
  const mode = t.positions.length > 0 && t.positions.every((p) => p.hasLegend) ? "LEGEND" : "FREE";
  const ref = newTournamentRef(t.now.getTime());
  for (let attempt = 0; attempt < SLUG_ATTEMPTS; attempt += 1) {
    const slug = slugFor(t.name, ref, attempt);
    const inviteCode = newInviteCode();
    const rows = await tx.$queryRaw<{ id: bigint }[]>(Prisma.sql`
      INSERT INTO tournaments ("referenceId", name, description, mode, status, "maxParticipants", "initialTimeSeconds",
                               "incrementSeconds", "durationMinutes", "chessPositionId", "createdByUserId", "hostUserId",
                               "scheduledStartAt", slug, "inviteCode", visibility, "lobbyOpensAt", "lateJoinUntil",
                               "createdAt", "updatedAt")
      VALUES (${ref}, ${t.name}, ${t.description}, ${mode}::"TournamentMode", 'LOBBY', ${t.maxParticipants}::int,
              ${tc.initialSeconds}::int, ${tc.incrementSeconds}::int, ${t.durationMinutes}::int,
              ${t.positions[0]?.chessPositionId ?? null}::bigint, ${t.createdBy}::bigint, ${t.hostUserId}::bigint,
              ${utcTs(t.startsAt)}, ${slug}, ${inviteCode}, ${t.visibility === "invite" ? "INVITE" : "PUBLIC"}::"TournamentVisibility",
              ${utcTs(lobbyOpensAt)}, ${utcTs(lateJoinUntil)}, ${utcTs(t.now)}, ${utcTs(t.now)})
      ON CONFLICT DO NOTHING
      RETURNING id`);
    if (rows[0]) {
      const id = BigInt(rows[0].id);
      await tx.$executeRaw(insertPositionsSql(id, t.positions));
      return { id, ref, slug, inviteCode };
    }
  }
  throw new ApiError("conflict", { details: { reason: "slug_taken" } });
}

function createdBody(row: { id: bigint; ref: string; slug: string; inviteCode: string }, adminId: bigint): TournamentCreated {
  const url = appUrl(tournamentPath(row.slug));
  return {
    slug: row.slug,
    ref: row.ref,
    url,
    inviteUrl: inviteUrlFor({ tournamentId: row.id, inviteCode: row.inviteCode, userId: adminId, allowed: true }) ?? url,
  };
}

function afterCreated(ctx: AdminWriteContext, slug: string, name: string, action: "tournament.created" | "tournament.duplicated", fields: string[]): void {
  const tags = purgeTournamentPages(slug, ["list", "schedule"]);
  ctx.after(async () => {
    await pushSchedule({ slugs: [slug], now: ctx.now });
    await purgeTournamentCdn(tags);
    await audit(null, {
      category: "TOURNAMENT",
      action,
      actorKind: "ADMIN",
      actorUserId: ctx.viewer.id,
      targetType: "tournament",
      targetId: slug,
      requestId: ctx.requestId,
      meta: { slug, name: name.slice(0, 100), fields },
    }).catch(() => undefined);
    await captureAdminAction({ action, entity: "tournament", fields, ok: true }, ctx.viewer.ref);
  });
}

// ── ADM-8b ──────────────────────────────────────────────────────────────────────────────────────────────────────────
export async function createTournament(ctx: AdminWriteContext, body: TournamentCreate): Promise<IdempotentOutcome<TournamentCreated>> {
  const key = readIdempotencyKey(ctx.req.headers, { required: true })!;
  const db = await tournamentDb();
  return withIdempotency(db, { userId: ctx.viewer.id, key, route: "admin.tournaments.create", hash: requestHash(body), now: ctx.now }, async () => {
    validation([tournamentStartIssue(body.startsAt, ctx.now.getTime()), maxPlayersIssue(body.maxParticipants, tournamentMaxPlayers())]);
    const tx = await tournamentTx();
    const row = await tx.$transaction(async (t) => {
      const positions = await publishedPositions(t, body.positionRefs);
      const hostUserId = await hostIdOf(t, body.hostRef);
      return insertTournament(t, {
        name: body.name,
        description: body.description ?? "",
        clock: body.clock,
        durationMinutes: body.durationMinutes,
        startsAt: new Date(body.startsAt),
        maxParticipants: body.maxParticipants,
        visibility: body.visibility,
        hostUserId,
        createdBy: ctx.viewer.id,
        positions,
        now: ctx.now,
      });
    }, ADMIN_TX_OPTIONS);
    afterCreated(ctx, row.slug, body.name, "tournament.created", Object.keys(body));
    return { status: 201, body: createdBody(row, ctx.viewer.id) };
  });
}

// ── ADM-8d ──────────────────────────────────────────────────────────────────────────────────────────────────────────
function ifMatchVersion(req: Request): number {
  const raw = req.headers.get("if-match");
  const m = raw ? /^\s*(?:W\/)?"?(\d{1,16})"?\s*$/.exec(raw) : null;
  if (!m) {
    throw new ApiError("precondition_failed", { message: "Reload it to see the latest, then save again.", details: { reason: "if_match_required" } });
  }
  return Number(m[1]);
}

export async function updateTournament(ctx: AdminWriteContext, slug: string, patch: TournamentPatch): Promise<AdminTournamentDetail> {
  const expected = ifMatchVersion(ctx.req);
  const fields = Object.keys(patch).filter((k) => (patch as Record<string, unknown>)[k] !== undefined);
  const tx = await tournamentTx();
  const out = await tx.$transaction(async (t) => {
    const rows = await t.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
      SELECT id, "referenceId" AS ref, status::text AS status, name, "participantCount", "durationMinutes",
             "initialTimeSeconds" AS "initialSeconds", "incrementSeconds", "maxParticipants", visibility::text AS visibility,
             ${epochMs('"scheduledStartAt"')} AS "startsAtMs", floor(extract(epoch FROM "updatedAt") * 1000)::float8 AS version
        FROM tournaments WHERE slug = ${slug} AND slug IS NOT NULL FOR UPDATE`);
    const cur = rows[0];
    if (!cur) throw new ApiError("not_found");
    const version = Number(cur.version);
    if (version !== expected) {
      throw new ApiError("precondition_failed", { message: "This tournament changed elsewhere. Reload it to see the latest.", details: { version } });
    }
    if (cur.status !== "LOBBY") throw new ApiError("conflict", { details: { reason: cur.status === "CANCELLED" ? "already_ended" : "already_started" } });
    const players = Number(cur.participantCount ?? 0);
    validation([
      patch.startsAt !== undefined ? tournamentStartIssue(patch.startsAt, ctx.now.getTime()) : null,
      patch.maxParticipants !== undefined ? maxPlayersIssue(patch.maxParticipants, tournamentMaxPlayers(), players) : null,
    ]);
    const id = BigInt(cur.id as bigint);
    const oldStart = msOf(cur.startsAtMs) ?? 0;
    const startsAt = patch.startsAt !== undefined ? new Date(patch.startsAt) : new Date(oldStart);
    const duration = patch.durationMinutes ?? Number(cur.durationMinutes);
    const tc = patch.clock ? TOURNAMENT_CLOCKS[patch.clock] : { initialSeconds: Number(cur.initialSeconds), incrementSeconds: Number(cur.incrementSeconds) };
    const hostUserId = patch.hostRef === undefined ? undefined : await hostIdOf(t, patch.hostRef);
    let positions: PositionPick[] | null = null;
    if (patch.positionRefs) positions = await publishedPositions(t, patch.positionRefs);
    // A public arena made invite-only gets a fresh code (verify-1-cycle-2 security 3): every participant's lobby showed a
    // share link with the public-era code, and the restriction must not admit whoever saw one. Explicit rotation
    // (`rotateInviteCode`, the form's "Reset Invite Link") revokes every earlier link as well.
    const rotate = patch.rotateInviteCode === true || (patch.visibility === "invite" && cur.visibility !== "INVITE");
    let inviteCode: string | null = null;
    for (let i = 0; i < (rotate ? SLUG_ATTEMPTS : 0) && !inviteCode; i += 1) {
      const code = newInviteCode();
      const taken = await t.$queryRaw<unknown[]>(Prisma.sql`SELECT 1 FROM tournaments WHERE "inviteCode" = ${code}`);
      if (!taken.length) inviteCode = code;
    }
    if (rotate && !inviteCode) throw new ApiError("conflict", { details: { reason: "slug_taken" } });
    await t.$executeRaw(Prisma.sql`
      UPDATE tournaments SET
        name = COALESCE(${patch.name ?? null}::text, name),
        description = COALESCE(${patch.description ?? null}::text, description),
        "initialTimeSeconds" = ${tc.initialSeconds}::int, "incrementSeconds" = ${tc.incrementSeconds}::int,
        "durationMinutes" = ${duration}::int,
        "maxParticipants" = COALESCE(${patch.maxParticipants ?? null}::int, "maxParticipants"),
        visibility = COALESCE(${patch.visibility ? (patch.visibility === "invite" ? "INVITE" : "PUBLIC") : null}::"TournamentVisibility", visibility),
        "hostUserId" = ${hostUserId === undefined ? Prisma.sql`"hostUserId"` : Prisma.sql`${hostUserId}::bigint`},
        "inviteCode" = COALESCE(${inviteCode}::text, "inviteCode"),
        "scheduledStartAt" = ${utcTs(startsAt)}, "lobbyOpensAt" = ${utcTs(lobbyOpensAtFor(startsAt))},
        "lateJoinUntil" = ${utcTs(lateJoinUntilFor(endsAtFor(startsAt, duration)))},
        "chessPositionId" = ${positions ? Prisma.sql`${positions[0]?.chessPositionId ?? null}::bigint` : Prisma.sql`"chessPositionId"`},
        "updatedAt" = GREATEST(${utcTs(ctx.now)}, "updatedAt" + interval '1 millisecond')
       WHERE id = ${id}::bigint AND status = 'LOBBY'`);
    if (positions) {
      await t.$executeRaw(Prisma.sql`DELETE FROM tournament_positions WHERE "tournamentId" = ${id}::bigint`);
      await t.$executeRaw(insertPositionsSql(id, positions));
    }
    let movedTo: Date | null = null;
    if (startsAt.getTime() !== oldStart) {
      const runAt = reminderRunAt(startsAt, ctx.now);
      const moved = await t.$executeRaw(moveRemindersSql(id, String(cur.ref), runAt));
      if (moved > 0) {
        await dispatchWriter(t, runAt);
        movedTo = runAt;
      }
    }
    const detail = await t.$queryRaw<Record<string, unknown>[]>(adminDetailSql(slug));
    return { detail: adminDetailOf(detail[0]!, ctx.now, ctx.viewer.id), movedTo, name: String(cur.name) };
  }, ADMIN_TX_OPTIONS);
  const tags = purgeTournamentPages(slug, ["list", "detail", "schedule"]);
  ctx.after(async () => {
    await pushSchedule({ slugs: [slug], now: ctx.now });
    await purgeTournamentCdn(tags);
    if (out.movedTo) await kickReminder(out.movedTo);
    await audit(null, {
      category: "TOURNAMENT",
      action: "tournament.updated",
      actorKind: "ADMIN",
      actorUserId: ctx.viewer.id,
      targetType: "tournament",
      targetId: slug,
      requestId: ctx.requestId,
      meta: { slug, name: out.detail.name, fields },
    }).catch(() => undefined);
    await captureAdminAction({ action: "tournament.updated", entity: "tournament", fields, ok: true }, ctx.viewer.ref);
  });
  return out.detail;
}

// ── ADM-8e ──────────────────────────────────────────────────────────────────────────────────────────────────────────
export async function cancelAsAdmin(ctx: AdminWriteContext, slug: string, reason: string): Promise<CancelTournamentData> {
  const db = await tournamentDb();
  const pre = await db.$queryRaw<{ participantCount: number }[]>(
    Prisma.sql`SELECT "participantCount" FROM tournaments WHERE slug = ${slug} AND slug IS NOT NULL`,
  );
  if (!pre[0]) throw new ApiError("not_found");
  // D-D: a cancel that affects players needs a fresh Clerk verification (P10's seam; never reaches Clerk in tests).
  if (Number(pre[0].participantCount) > 0) {
    const { requireRecentVerification } = await import("@/lib/services/account-deletion");
    await requireRecentVerification("Confirm it's you to cancel this tournament.");
  }
  const out = await cancelTournament(await tournamentTx(), { slug, now: ctx.now, reason });
  if (out.kind === "refused") throw refusalError(out.refusal);
  purgeTournamentPages(out.tournament.slug, CANCEL_PURGE);
  ctx.after(async () => {
    await afterCancel(out.tournament, {
      requestId: ctx.requestId,
      now: ctx.now,
      reason: "admin",
      actor: "ADMIN",
      actorUserId: ctx.viewer.id,
      distinctId: ctx.viewer.ref,
    });
    await captureAdminAction({ action: "tournament.cancelled", entity: "tournament", fields: ["reason"], ok: true }, ctx.viewer.ref);
  });
  return { phase: "cancelled" };
}

// ── ADM-8f ──────────────────────────────────────────────────────────────────────────────────────────────────────────
export async function duplicateTournament(
  ctx: AdminWriteContext,
  slug: string,
  body: { startsAt: string },
): Promise<IdempotentOutcome<TournamentDuplicated>> {
  const key = readIdempotencyKey(ctx.req.headers, { required: true })!;
  const db = await tournamentDb();
  return withIdempotency(db, { userId: ctx.viewer.id, key, route: "admin.tournaments.duplicate", hash: requestHash({ slug, ...body }), now: ctx.now }, async () => {
    validation([tournamentStartIssue(body.startsAt, ctx.now.getTime())]);
    const tx = await tournamentTx();
    const out = await tx.$transaction(async (t) => {
      const src = await lockTournament(t, slug);
      if (!src) throw new ApiError("not_found");
      const meta = await t.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
        SELECT t.description, t.visibility::text AS visibility, t."maxParticipants", t."hostUserId",
               (SELECT json_agg(json_build_object('cp', tp."chessPositionId"::text, 'fen', tp.fen, 'label', tp.label, 'note', tp.note,
                                                  'legend', (cp."whitePlayerId" IS NOT NULL OR cp."blackPlayerId" IS NOT NULL)) ORDER BY tp."order")
                  FROM tournament_positions tp LEFT JOIN chess_positions cp ON cp.id = tp."chessPositionId"
                 WHERE tp."tournamentId" = t.id) AS positions
          FROM tournaments t WHERE t.id = ${src.id}::bigint`);
      const m = meta[0]!;
      const positions: PositionPick[] = ((m.positions as Record<string, unknown>[] | null) ?? []).map((p) => ({
        chessPositionId: typeof p.cp === "string" ? BigInt(p.cp) : null,
        fen: String(p.fen),
        label: String(p.label ?? "").slice(0, 80),
        note: typeof p.note === "string" ? p.note : null,
        hasLegend: p.legend === true,
      }));
      if (!positions.length) throw new ApiError("validation_failed", { fields: { positionRefs: ADMIN_FORM_COPY.tournamentPositions } });
      const clock = (Object.keys(TOURNAMENT_CLOCKS) as (keyof typeof TOURNAMENT_CLOCKS)[]).find(
        (k) => TOURNAMENT_CLOCKS[k].initialSeconds === src.initialSeconds && TOURNAMENT_CLOCKS[k].incrementSeconds === src.incrementSeconds,
      );
      if (!clock) throw new ApiError("validation_failed", { fields: { clock: "Pick 3+2, 5+3 or 10+0." } });
      const cap = tournamentMaxPlayers();
      const max = m.maxParticipants === null || m.maxParticipants === undefined ? cap : Math.min(cap, Number(m.maxParticipants));
      return insertTournament(t, {
        name: src.name,
        description: typeof m.description === "string" ? m.description : "",
        clock,
        durationMinutes: src.durationMinutes,
        startsAt: new Date(body.startsAt),
        maxParticipants: Math.max(2, max),
        visibility: m.visibility === "INVITE" ? "invite" : "public",
        hostUserId: m.hostUserId === null || m.hostUserId === undefined ? null : BigInt(m.hostUserId as bigint),
        createdBy: ctx.viewer.id,
        positions,
        now: ctx.now,
      }).then((row) => ({ row, name: src.name }));
    }, ADMIN_TX_OPTIONS);
    afterCreated(ctx, out.row.slug, out.name, "tournament.duplicated", ["startsAt"]);
    const { slug: newSlug, ref, url } = createdBody(out.row, ctx.viewer.id);
    return { status: 201, body: { slug: newSlug, ref, url } };
  });
}

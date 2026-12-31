// Usernames on Settings › Account (phase-10 plan §7.1 SYS-7, ME-7; §7.3 ME-7; §7.5 Clerk `user.created`; §8.6).
// Server-only. The rules are the pure lib/profile/username.ts (WP0-SCHEMA); this module adds the database facts:
//
// - usernameAvailability: SYS-7. One statement reads the three facts (another user holds the key, another user's
//   handle of the last 90 days, the caller's own key and last change) → decideAvailability; a `taken` answer carries
//   the first free suggestion (one more statement over the candidate keys).
// - changeUsername: ME-7. One transaction: the caller's row FOR UPDATE, the same facts re-read, cooldown → 403
//   `forbidden {reason:"cooldown", until}`, the old handle into username_history (it redirects and stays reserved for
//   90 days), the users UPDATE (a unique violation on "usernameKey" is the race → 409 `username_taken`), one audit row.
//   After commit: the old and new `player:` tags purged, `profile:updated {fields:["username"]}` to the member's room.
// - assignGeneratedUsername: Clerk `user.created` (and nothing else): the §8.6 generator over the free keys, retried
//   on a unique violation.
import "server-only";
import { USERNAME_COOLDOWN_DAYS, USERNAME_HISTORY_DAYS, usernameKeyOf } from "@repo/contracts/http/profile.rules";
import type { UsernameAvailability, UsernameData } from "@repo/contracts/http/account";
import { Prisma } from "@repo/db";
import { ApiError } from "@/lib/api/api-error";
import { audit } from "@/lib/audit";
import type { Viewer } from "@/lib/auth/viewer";
import { rawDb, type GamesDb } from "@/lib/games/snapshot.server";
import { emitProfileUpdated } from "@/lib/prefs/emit.server";
import { prisma } from "@/lib/prisma";
import { decideAvailability, generateUsername, staticUsernameProblem, usernameSuggestions } from "@/lib/profile/username";
import { purgePlayers } from "@/lib/services/profile";

const DAY_MS = 86_400_000;

type FactsRow = {
  takenByOther: boolean;
  historyOfOtherAt: Date | null;
  callerKey: string | null;
  callerName: string | null;
  callerChangedAt: Date | null;
};

/** The availability facts of one key for one caller, in one statement (`lock` = the caller's row FOR UPDATE). */
export function usernameFactsSql(userId: bigint, key: string, lock = false): Prisma.Sql {
  return Prisma.sql`SELECT
      EXISTS (SELECT 1 FROM users o WHERE o."usernameKey" = ${key} AND o.id <> ${userId}) AS "takenByOther",
      (SELECT h."changedAt" FROM username_history h WHERE h."oldKey" = ${key} AND h."userId" <> ${userId}) AS "historyOfOtherAt",
      u."usernameKey" AS "callerKey", u.username AS "callerName", u."usernameChangedAt" AS "callerChangedAt"
    FROM users u WHERE u.id = ${userId} ${lock ? Prisma.sql`FOR UPDATE OF u` : Prisma.empty}`;
}

/** The keys among `keys` nobody holds and no other user's handle of the last 90 days names (order kept). */
export function freeKeysSql(keys: readonly string[], userId: bigint | null, now: Date): Prisma.Sql {
  const since = new Date(now.getTime() - USERNAME_HISTORY_DAYS * DAY_MS);
  return Prisma.sql`SELECT k.key, k.ord FROM unnest(${[...keys]}::text[]) WITH ORDINALITY AS k(key, ord)
    WHERE NOT EXISTS (SELECT 1 FROM users u WHERE u."usernameKey" = k.key ${userId === null ? Prisma.empty : Prisma.sql`AND u.id <> ${userId}`})
      AND NOT EXISTS (SELECT 1 FROM username_history h WHERE h."oldKey" = k.key AND h."changedAt" > ${since}
                      ${userId === null ? Prisma.empty : Prisma.sql`AND h."userId" <> ${userId}`})
    ORDER BY k.ord`;
}

async function firstFreeSuggestion(db: GamesDb, username: string, userId: bigint, now: Date): Promise<string | undefined> {
  const candidates = usernameSuggestions(username, now);
  if (candidates.length === 0) return undefined;
  const rows = await db.$queryRaw<{ key: string }[]>(freeKeysSql(candidates.map(usernameKeyOf), userId, now));
  const free = new Set(rows.map((r) => r.key));
  return candidates.find((c) => free.has(usernameKeyOf(c)));
}

/** SYS-7. `invalid` and `reserved` need no database read. */
export async function usernameAvailability(db: GamesDb, viewer: Pick<Viewer, "id">, username: string, now: Date): Promise<UsernameAvailability> {
  const problem = staticUsernameProblem(username);
  if (problem) return { available: false, reason: problem };
  const key = usernameKeyOf(username);
  const facts = (await db.$queryRaw<FactsRow[]>(usernameFactsSql(viewer.id, key)))[0];
  if (!facts) throw new ApiError("not_found");
  const decision = decideAvailability({
    username,
    takenByOther: facts.takenByOther,
    historyOfOtherAt: facts.historyOfOtherAt,
    callerChangedAt: facts.callerChangedAt,
    callerKey: facts.callerKey,
    now,
  });
  if (decision.available) return { available: true };
  if (decision.reason === "cooldown") return { available: false, reason: "cooldown", nextChangeAt: decision.nextChangeAt!.toISOString() };
  if (decision.reason === "taken") {
    const suggestion = await firstFreeSuggestion(db, username, viewer.id, now);
    return suggestion ? { available: false, reason: "taken", suggestion } : { available: false, reason: "taken" };
  }
  return { available: false, reason: decision.reason };
}

/** A unique violation (Prisma P2002 on a model call, or Postgres 23505 inside a raw statement). */
export function isUniqueViolation(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: unknown; meta?: { code?: unknown }; message?: unknown };
  if (e.code === "P2002" || e.code === "23505") return true;
  if (e.code === "P2010" && e.meta?.code === "23505") return true;
  return typeof e.message === "string" && /23505|unique constraint/i.test(e.message);
}

export type UsernameWriteCtx = { now: Date; requestId: string; after: (task: () => unknown) => void };

/** ME-7. */
export async function changeUsername(viewer: Viewer, username: string, ctx: UsernameWriteCtx): Promise<UsernameData> {
  const problem = staticUsernameProblem(username);
  if (problem) throw new ApiError("validation_failed", { details: { reason: problem } });
  const key = usernameKeyOf(username);
  let result: { oldKey: string | null; changed: boolean; changedAt: Date };
  try {
    result = await prisma.$transaction(async (client) => {
      const tx = rawDb(client);
      const facts = (await tx.$queryRaw<FactsRow[]>(usernameFactsSql(viewer.id, key, true)))[0];
      if (!facts) throw new ApiError("not_found");
      const decision = decideAvailability({
        username,
        takenByOther: facts.takenByOther,
        historyOfOtherAt: facts.historyOfOtherAt,
        callerChangedAt: facts.callerChangedAt,
        callerKey: facts.callerKey,
        now: ctx.now,
      });
      if (!decision.available) {
        if (decision.reason === "cooldown") {
          throw new ApiError("forbidden", {
            message: "You can change your username once every 30 days.",
            details: { reason: "cooldown", until: decision.nextChangeAt!.toISOString() },
          });
        }
        if (decision.reason === "taken") {
          throw new ApiError("conflict", { message: "That name was taken a moment ago.", details: { reason: "username_taken" } });
        }
        throw new ApiError("validation_failed", { details: { reason: decision.reason } });
      }
      if (facts.callerName === username) return { oldKey: facts.callerKey, changed: false, changedAt: facts.callerChangedAt ?? ctx.now };
      const oldKey = facts.callerKey;
      if (oldKey && oldKey !== key && facts.callerName) {
        // The caller's own history row of the new key (A → B → A) goes: the handle is current again.
        await tx.$executeRaw(Prisma.sql`DELETE FROM username_history WHERE "oldKey" = ${key} AND "userId" = ${viewer.id}`);
        await tx.$executeRaw(Prisma.sql`INSERT INTO username_history ("oldKey", "oldName", "userId", "changedAt")
          VALUES (${oldKey}, ${facts.callerName}, ${viewer.id}, ${ctx.now})
          ON CONFLICT ("oldKey") DO UPDATE SET "oldName" = EXCLUDED."oldName", "userId" = EXCLUDED."userId", "changedAt" = EXCLUDED."changedAt"`);
      }
      await tx.$executeRaw(Prisma.sql`UPDATE users SET username = ${username}, "usernameKey" = ${key}, "usernameChangedAt" = ${ctx.now},
          "updatedAt" = ${ctx.now} WHERE id = ${viewer.id}`);
      await audit(tx, {
        category: "ACCOUNT",
        action: "account.username_changed",
        actorKind: "USER",
        actorUserId: viewer.id,
        targetType: "user",
        targetId: viewer.ref,
        requestId: ctx.requestId,
        meta: { caseOnly: oldKey === key },
      });
      return { oldKey, changed: true, changedAt: ctx.now };
    });
  } catch (err) {
    if (err instanceof ApiError) throw err;
    if (isUniqueViolation(err)) {
      throw new ApiError("conflict", { message: "That name was taken a moment ago.", details: { reason: "username_taken" } });
    }
    throw err;
  }
  if (result.changed) {
    purgePlayers([result.oldKey, key], ctx.after);
    ctx.after(() => emitProfileUpdated(viewer.ref, ["username"], ctx.now));
  }
  return {
    username,
    usernameKey: key,
    nextChangeAt: new Date(result.changedAt.getTime() + USERNAME_COOLDOWN_DAYS * DAY_MS).toISOString(),
  };
}

// ── Clerk user.created ───────────────────────────────────────────────────────────────────────────────────────────
type NewUserRow = { username: string | null; code: string; name: string; handles: string[] | null };

/**
 * Gives a user without a username the §8.6 generated one (linked handles first, then `slug(name)_xxxx`), and a display
 * name from the Clerk name (≤ 24 characters) when it has none. Idempotent: a user that already has one keeps it. A
 * unique violation (another request took the key between the free check and the write) retries with the next key.
 */
export async function assignGeneratedUsername(
  userId: bigint,
  input: { displayName: string | null; now: Date },
  db: GamesDb = rawDb(prisma),
): Promise<string | null> {
  for (let attempt = 0; attempt < 5; attempt++) {
    const row = (
      await db.$queryRaw<NewUserRow[]>(Prisma.sql`SELECT u.username, u.code, u.name,
          ARRAY(SELECT la.username FROM linked_accounts la WHERE la."userId" = u.id
                 ORDER BY la."linkedAt") AS handles
        FROM users u WHERE u.id = ${userId}`)
    )[0];
    if (!row) return null;
    if (row.username) return row.username;
    const name = (input.displayName ?? row.name ?? "").trim();
    const generated = await generateUsername({ handles: row.handles ?? [], name, code: row.code }, async (k) => {
      const free = await db.$queryRaw<{ key: string }[]>(freeKeysSql([k], userId, input.now));
      return free.length > 0;
    });
    const display = name ? name.slice(0, 24).trim() : null;
    try {
      const updated = await db.$queryRaw<{ username: string }[]>(Prisma.sql`UPDATE users SET username = ${generated},
          "usernameKey" = ${usernameKeyOf(generated)},
          "displayName" = COALESCE("displayName", ${display}), "updatedAt" = ${input.now}
        WHERE id = ${userId} AND username IS NULL RETURNING username`);
      if (updated[0]) return updated[0].username;
    } catch (err) {
      if (isUniqueViolation(err)) continue;
      throw err;
    }
  }
  return null;
}

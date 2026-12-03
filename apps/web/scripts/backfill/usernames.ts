/**
 * Backfill B8 (phase-10 plan 6.9, §8.6): a username for every member who has none.
 *
 *   predicate  users."usernameKey" IS NULL AND "googleId" NOT LIKE 'system:%'
 *   work       the §8.6 generator (lib/profile/username.ts `generateUsername`): the linked Chess.com handle, then the
 *              Lichess one (when valid and free, display casing kept), else `slug(name)_xxxx` from users.code, then
 *              the `_2` … `_9` collision forms; a key is free when no user holds it and no OTHER member's
 *              username_history row of the last 90 days does. `username` = the candidate, `usernameKey` = lower,
 *              `displayName` = left(name, 24) when null; `usernameChangedAt` stays NULL (the first change has no
 *              cooldown). One guarded UPDATE per member (`"usernameKey" IS NULL`); a unique-key race takes the next
 *              candidate.
 *   verify     0 such rows with a NULL usernameKey, and every usernameKey matches ^[a-z0-9][a-z0-9_]{2,19}$
 *
 *   cd apps/web && DATABASE_URL=… npx tsx scripts/backfill/usernames.ts [--dry-run | --apply]
 *
 * Rules shared by every P10 backfill: ./p10-common.ts (dry run by default, shell URL only, BACKFILL_ALLOWED_HOSTS
 * defaulting to loopback, batches of 500 by id, one audit_logs row per applied run).
 */
import { Prisma, type PrismaClient } from "@repo/db";
import { USERNAME_HISTORY_DAYS, usernameKeyOf } from "@repo/contracts/http/profile.rules";
import { generateUsername } from "../../lib/profile/username";
import {
  BATCH_SIZE,
  eachBatch,
  isEntryPoint,
  recordP10Backfill,
  reportFailure,
  runP10Cli,
  scopeSql,
  type P10BackfillResult,
} from "./p10-common";

interface Candidate {
  id: bigint;
  name: string;
  code: string;
  displayName: string | null;
  chesscom: string | null;
  lichess: string | null;
}

/** The B8 predicate (plan 6.9). */
const PREDICATE = Prisma.sql`u."usernameKey" IS NULL AND u."googleId" NOT LIKE 'system:%'`;

async function countCandidates(db: PrismaClient, scope?: readonly bigint[]): Promise<number> {
  const [r] = await db.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT count(*)::int AS n FROM users u WHERE ${PREDICATE} ${scopeSql(Prisma.sql`u.id`, scope)}`);
  return r?.n ?? 0;
}

/** Plan 6.9 B8 "Verify": members of the predicate's population still without a key, plus any malformed key. */
export async function verifyUsernames(db: PrismaClient, scope?: readonly bigint[]): Promise<number> {
  const [r] = await db.$queryRaw<{ n: number }[]>(Prisma.sql`
    SELECT (SELECT count(*) FROM users u WHERE ${PREDICATE} ${scopeSql(Prisma.sql`u.id`, scope)})::int
         + (SELECT count(*) FROM users u WHERE u."usernameKey" IS NOT NULL AND u."usernameKey" !~ '^[a-z0-9][a-z0-9_]{2,19}$'
              ${scopeSql(Prisma.sql`u.id`, scope)})::int AS n`);
  return r?.n ?? 0;
}

/** Is `key` free for member `userId` (no user holds it; no other member's history row of the last 90 days)? */
async function isFree(db: PrismaClient, key: string, userId: bigint, now: Date, reserved: ReadonlySet<string>): Promise<boolean> {
  if (reserved.has(key)) return false;
  const since = new Date(now.getTime() - USERNAME_HISTORY_DAYS * 86_400_000);
  const rows = await db.$queryRaw<{ taken: boolean }[]>(Prisma.sql`
    SELECT EXISTS (SELECT 1 FROM users WHERE "usernameKey" = ${key})
        OR EXISTS (SELECT 1 FROM username_history WHERE "oldKey" = ${key} AND "userId" <> ${userId}
                     AND "changedAt" > (${since.toISOString()}::timestamptz AT TIME ZONE 'UTC')) AS taken`);
  return rows[0]?.taken === false;
}

function isUniqueViolation(error: unknown): boolean {
  const e = error as { code?: string; meta?: { code?: string }; message?: string };
  return e?.code === "P2010" ? e.meta?.code === "23505" : e?.code === "P2002" || /23505|unique constraint/i.test(e?.message ?? "");
}

export async function backfillUsernames(
  db: PrismaClient,
  opts: { apply: boolean; now: Date; log?: (line: string) => void; batchSize?: number; scope?: readonly bigint[] },
): Promise<P10BackfillResult> {
  const log = opts.log ?? (() => undefined);
  const candidates = await countCandidates(db, opts.scope);
  let changed = 0;
  // A dry run writes nothing, so the keys it hands out are remembered here (two members never get the same one).
  const planned = new Set<string>();
  const batches = await eachBatch(async (cursor, limit) => {
    const rows = await db.$queryRaw<Candidate[]>(Prisma.sql`
      SELECT u.id, u.name, u.code, u."displayName",
             (SELECT la.username FROM linked_accounts la WHERE la."userId" = u.id AND la.provider = 'CHESSCOM' AND la.status = 'ACTIVE' LIMIT 1) AS chesscom,
             (SELECT la.username FROM linked_accounts la WHERE la."userId" = u.id AND la.provider = 'LICHESS' AND la.status = 'ACTIVE' LIMIT 1) AS lichess
        FROM users u
       WHERE ${PREDICATE} ${scopeSql(Prisma.sql`u.id`, opts.scope)} AND u.id > ${cursor}
       ORDER BY u.id
       LIMIT ${limit}`);
    for (const r of rows) {
      const handles = [r.chesscom, r.lichess].filter((h): h is string => !!h);
      const tried = new Set<string>();
      for (;;) {
        const username = await generateUsername({ handles, name: r.name, code: r.code }, async (key) => !tried.has(key) && (await isFree(db, key, r.id, opts.now, planned)));
        const key = usernameKeyOf(username);
        if (!opts.apply) {
          planned.add(key);
          break;
        }
        try {
          const n = await db.$executeRaw(Prisma.sql`
            UPDATE users SET username = ${username}, "usernameKey" = ${key},
                   "displayName" = COALESCE("displayName", left(name, 24)), "updatedAt" = (now() AT TIME ZONE 'UTC')
             WHERE id = ${r.id} AND "usernameKey" IS NULL`);
          changed += n;
          break;
        } catch (error) {
          if (!isUniqueViolation(error)) throw error;
          tried.add(key); // another writer took it between the check and the update: the next candidate
        }
      }
    }
    log(`  batch: ${rows.length} member(s)${opts.apply ? `, ${changed} named so far` : ""}`);
    return { last: rows.at(-1)?.id ?? null, size: rows.length };
  }, opts.batchSize ?? BATCH_SIZE);
  const verifyFailures = await verifyUsernames(db, opts.scope);
  if (opts.apply) await recordP10Backfill(db, "usernames", { candidates, changed, batches, verifyFailures });
  return { name: "usernames", apply: opts.apply, candidates, changed, batches, verifyFailures };
}

if (isEntryPoint(import.meta.url)) {
  runP10Cli("usernames (B8)", process.argv.slice(2), (db, o) => backfillUsernames(db, o)).catch((err) => reportFailure("usernames (B8)", err));
}

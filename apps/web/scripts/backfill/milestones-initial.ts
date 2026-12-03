/**
 * Backfill B14 (phase-10 plan 6.9, §7.8, §8.9): one silent MILESTONES_EVALUATE per member who has played, so the
 * Milestones tab of existing members starts from their history (no toasts, no notifications: `silent: true`).
 *
 *   predicate  users with ≥ 1 game_players row and no MILESTONES_EVALUATE row yet (dedupe key ms:<userId>)
 *   work       lib/notify/jobs.server.ts `milestonesJobSql(userId, "backfill", { silent: true })`: priority
 *              JOB_PRIORITY.MILESTONES (10), runAt now + 60 s (the debounce), one statement per member, batches of 500
 *              by id. The rows are on the worker's I/O lane; it claims them at its next wake (a kick, a drain's final
 *              read, or DAILY_PLAN within 24 h). Run it after the worker that runs MILESTONES_EVALUATE is deployed.
 *   verify     job count = members: 0 members with a game and no ms:<userId> row
 *
 *   cd apps/web && DATABASE_URL=… npx tsx scripts/backfill/milestones-initial.ts [--dry-run | --apply]
 *
 * Rules shared by every P10 backfill: ./p10-common.ts.
 */
import { Prisma, type PrismaClient } from "@repo/db";
import { milestonesJobSql } from "../../lib/notify/jobs.server";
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

/** Members with a game and no MILESTONES_EVALUATE row (`ms:` || id is milestonesDedupeKey's format, checked by the test). */
const PREDICATE = Prisma.sql`EXISTS (SELECT 1 FROM game_players gp WHERE gp."userId" = u.id)
  AND NOT EXISTS (SELECT 1 FROM jobs j WHERE j."dedupeKey" = 'ms:' || u.id::text)`;

export async function verifyMilestonesInitial(db: PrismaClient, scope?: readonly bigint[]): Promise<number> {
  const [r] = await db.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT count(*)::int AS n FROM users u WHERE ${PREDICATE} ${scopeSql(Prisma.sql`u.id`, scope)}`);
  return r?.n ?? 0;
}

export async function backfillMilestonesInitial(
  db: PrismaClient,
  opts: { apply: boolean; now: Date; log?: (line: string) => void; batchSize?: number; scope?: readonly bigint[] },
): Promise<P10BackfillResult> {
  const log = opts.log ?? (() => undefined);
  const candidates = await verifyMilestonesInitial(db, opts.scope);
  let changed = 0;
  const batches = await eachBatch(async (cursor, limit) => {
    const ids = await db.$queryRaw<{ id: bigint }[]>(Prisma.sql`SELECT u.id FROM users u WHERE ${PREDICATE} ${scopeSql(Prisma.sql`u.id`, opts.scope)} AND u.id > ${cursor} ORDER BY u.id LIMIT ${limit}`);
    if (opts.apply && ids.length > 0) {
      // One statement per member, one transaction per batch; the verification below fails if the predicate's key
      // format ever drifted from milestonesDedupeKey's (the rows would not match it).
      const results = await db.$transaction(ids.map((r) => db.$queryRaw<{ created: boolean }[]>(milestonesJobSql(r.id, "backfill", { now: opts.now, silent: true }))));
      changed += results.filter((rows) => rows[0]?.created === true).length;
    }
    log(`  batch: ${ids.length} member(s)`);
    return { last: ids.at(-1)?.id ?? null, size: ids.length };
  }, opts.batchSize ?? BATCH_SIZE);
  const verifyFailures = await verifyMilestonesInitial(db, opts.scope);
  if (opts.apply) await recordP10Backfill(db, "milestones_initial", { candidates, changed, batches, verifyFailures });
  return { name: "milestones_initial", apply: opts.apply, candidates, changed, batches, verifyFailures };
}

if (isEntryPoint(import.meta.url)) {
  runP10Cli("milestones-initial (B14)", process.argv.slice(2), (db, o) => backfillMilestonesInitial(db, o)).catch((err) =>
    reportFailure("milestones-initial (B14)", err),
  );
}

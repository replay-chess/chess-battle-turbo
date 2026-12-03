/**
 * Backfill B13 (phase-10 plan 6.9, 6.2): the name snapshot of every tournament standings row, so finished standings
 * keep a name after C3 lets a member's deletion leave tournament_participants."userId" NULL.
 *
 *   predicate  tournament_participants."displayName" IS NULL (with a member: a row whose member is already gone has
 *              nothing to copy and is read as "Deleted player")
 *   work       "displayName" = left(COALESCE(users."displayName", users.name), 40), batches of 500 by id
 *   verify     0 rows with a NULL "displayName" and a non-NULL "userId"
 *
 *   cd apps/web && DATABASE_URL=… npx tsx scripts/backfill/participant-names.ts [--dry-run | --apply]
 *
 * Rules shared by every P10 backfill: ./p10-common.ts.
 */
import { Prisma, type PrismaClient } from "@repo/db";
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

const PREDICATE = Prisma.sql`tp."displayName" IS NULL AND tp."userId" IS NOT NULL`;

export async function verifyParticipantNames(db: PrismaClient, scope?: readonly bigint[]): Promise<number> {
  const [r] = await db.$queryRaw<{ n: number }[]>(
    Prisma.sql`SELECT count(*)::int AS n FROM tournament_participants tp WHERE ${PREDICATE} ${scopeSql(Prisma.sql`tp."userId"`, scope)}`,
  );
  return r?.n ?? 0;
}

export async function backfillParticipantNames(
  db: PrismaClient,
  opts: { apply: boolean; now: Date; log?: (line: string) => void; batchSize?: number; scope?: readonly bigint[] },
): Promise<P10BackfillResult> {
  const log = opts.log ?? (() => undefined);
  const candidates = await verifyParticipantNames(db, opts.scope);
  let changed = 0;
  const batches = await eachBatch(async (cursor, limit) => {
    const ids = await db.$queryRaw<{ id: bigint }[]>(
      Prisma.sql`SELECT tp.id FROM tournament_participants tp WHERE ${PREDICATE} ${scopeSql(Prisma.sql`tp."userId"`, opts.scope)} AND tp.id > ${cursor} ORDER BY tp.id LIMIT ${limit}`,
    );
    if (opts.apply && ids.length > 0) {
      changed += await db.$executeRaw(Prisma.sql`
        UPDATE tournament_participants tp SET "displayName" = left(COALESCE(u."displayName", u.name), 40)
          FROM users u
         WHERE u.id = tp."userId" AND tp.id = ANY(${ids.map((r) => r.id)}::bigint[]) AND tp."displayName" IS NULL`);
    }
    log(`  batch: ${ids.length} row(s)`);
    return { last: ids.at(-1)?.id ?? null, size: ids.length };
  }, opts.batchSize ?? BATCH_SIZE);
  const verifyFailures = await verifyParticipantNames(db, opts.scope);
  if (opts.apply) await recordP10Backfill(db, "participant_names", { candidates, changed, batches, verifyFailures });
  return { name: "participant_names", apply: opts.apply, candidates, changed, batches, verifyFailures };
}

if (isEntryPoint(import.meta.url)) {
  runP10Cli("participant-names (B13)", process.argv.slice(2), (db, o) => backfillParticipantNames(db, o)).catch((err) =>
    reportFailure("participant-names (B13)", err),
  );
}

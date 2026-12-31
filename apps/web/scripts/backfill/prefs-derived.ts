/**
 * Backfill B12 (phase-10 plan 6.9, §8.10): the derived reminder columns of members who saved notification preferences
 * before the derivation existed.
 *
 *   predicate  user_settings rows with "reminderUtcMinute" IS NULL AND prefs ? 'notifications'
 *   work       lib/prefs/derived.ts `deriveNotificationColumns` on the stored section with its defaults applied
 *              (CT/http/preferences.ts `NotificationPrefs`) and users."timeZone" (the only stored zone): the reminder
 *              and quiet-hours UTC minutes and the email / push opt-ins; a row is written only when a column differs
 *              (members whose reminders are off keep matching the predicate and are left alone, so a second --apply
 *              changes 0 rows). `prefsVersion` is not bumped: the derived columns are not part of the client document.
 *   verify     every predicate row plus 20 sampled rows across at least 3 zones (when the data has them) equal a fresh
 *              derivation (plan 6.9 "spot check 20 rows in 3 zones")
 *
 *   cd apps/web && DATABASE_URL=… npx tsx scripts/backfill/prefs-derived.ts [--dry-run | --apply]
 *
 * Rules shared by every P10 backfill: ./p10-common.ts.
 */
import { Prisma, type PrismaClient } from "@repo/db";
import { NotificationPrefs } from "@repo/contracts/http/preferences";
import { deriveNotificationColumns, type DerivedColumns } from "../../lib/prefs/derived";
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

interface Row extends DerivedColumns {
  userId: bigint;
  timeZone: string;
  notifications: unknown;
}

const PREDICATE = Prisma.sql`s."reminderUtcMinute" IS NULL AND s.prefs ? 'notifications'`;
/** The spot check's sample size (plan 6.9). */
export const SPOT_CHECK_ROWS = 20;

/** The five columns for one stored row: the section with its defaults, the member's zone, at `now`. */
export function derivedFor(notifications: unknown, timeZone: string, now: Date): DerivedColumns {
  const section = notifications !== null && typeof notifications === "object" && !Array.isArray(notifications) ? notifications : {};
  return deriveNotificationColumns(NotificationPrefs.parse(section), timeZone, now);
}

const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

export function differs(stored: DerivedColumns, fresh: DerivedColumns): boolean {
  return (
    stored.reminderUtcMinute !== fresh.reminderUtcMinute ||
    stored.quietStartUtcMinute !== fresh.quietStartUtcMinute ||
    stored.quietEndUtcMinute !== fresh.quietEndUtcMinute ||
    !same(stored.emailOptIns, fresh.emailOptIns) ||
    !same(stored.pushOptIns, fresh.pushOptIns)
  );
}

const SELECT = Prisma.sql`
  SELECT s."userId", u."timeZone", s.prefs -> 'notifications' AS notifications, s."reminderUtcMinute", s."quietStartUtcMinute",
         s."quietEndUtcMinute", s."emailOptIns", s."pushOptIns"
    FROM user_settings s JOIN users u ON u.id = s."userId"`;

/** Rows whose stored columns disagree with a fresh derivation: every predicate row and a 20-row sample over 3+ zones. */
export async function verifyPrefsDerived(db: PrismaClient, now: Date, scope?: readonly bigint[]): Promise<number> {
  const rows = await db.$queryRaw<Row[]>(Prisma.sql`
    WITH pred AS (${SELECT} WHERE ${PREDICATE} ${scopeSql(Prisma.sql`s."userId"`, scope)}),
    sample AS (
      SELECT * FROM (
        SELECT x.*, row_number() OVER (PARTITION BY x."timeZone" ORDER BY x."userId") AS rn,
               dense_rank() OVER (ORDER BY x."timeZone") AS zr
          FROM (${SELECT} WHERE s.prefs ? 'notifications' ${scopeSql(Prisma.sql`s."userId"`, scope)}) x) y
       ORDER BY rn, zr LIMIT ${SPOT_CHECK_ROWS})
    SELECT "userId", "timeZone", notifications, "reminderUtcMinute", "quietStartUtcMinute", "quietEndUtcMinute", "emailOptIns", "pushOptIns" FROM pred
    UNION
    SELECT "userId", "timeZone", notifications, "reminderUtcMinute", "quietStartUtcMinute", "quietEndUtcMinute", "emailOptIns", "pushOptIns" FROM sample`);
  return rows.filter((r) => differs(r, derivedFor(r.notifications, r.timeZone, now))).length;
}

export async function backfillPrefsDerived(
  db: PrismaClient,
  opts: { apply: boolean; now: Date; log?: (line: string) => void; batchSize?: number; scope?: readonly bigint[] },
): Promise<P10BackfillResult> {
  const log = opts.log ?? (() => undefined);
  const [c] = await db.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT count(*)::int AS n FROM user_settings s WHERE ${PREDICATE} ${scopeSql(Prisma.sql`s."userId"`, opts.scope)}`);
  const candidates = c?.n ?? 0;
  let changed = 0;
  let stale = 0;
  const batches = await eachBatch(async (cursor, limit) => {
    const rows = await db.$queryRaw<Row[]>(Prisma.sql`${SELECT} WHERE ${PREDICATE} ${scopeSql(Prisma.sql`s."userId"`, opts.scope)} AND s."userId" > ${cursor} ORDER BY s."userId" LIMIT ${limit}`);
    const updates = rows.map((r) => ({ r, fresh: derivedFor(r.notifications, r.timeZone, opts.now) })).filter(({ r, fresh }) => differs(r, fresh));
    stale += updates.length;
    if (opts.apply && updates.length > 0) {
      const values = updates.map(
        ({ r, fresh }) =>
          Prisma.sql`(${r.userId}::bigint, ${fresh.reminderUtcMinute}::smallint, ${fresh.quietStartUtcMinute}::smallint,
                      ${fresh.quietEndUtcMinute}::smallint, ${fresh.emailOptIns}::text[], ${fresh.pushOptIns}::text[])`,
      );
      changed += await db.$executeRaw(Prisma.sql`
        UPDATE user_settings s SET "reminderUtcMinute" = v.rem, "quietStartUtcMinute" = v.qs, "quietEndUtcMinute" = v.qe,
               "emailOptIns" = v.email, "pushOptIns" = v.push, "updatedAt" = (now() AT TIME ZONE 'UTC')
          FROM (VALUES ${Prisma.join(values)}) AS v(uid, rem, qs, qe, email, push)
         WHERE s."userId" = v.uid AND ${PREDICATE}`);
    }
    log(`  batch: ${rows.length} row(s), ${updates.length} stale`);
    return { last: rows.at(-1)?.userId ?? null, size: rows.length };
  }, opts.batchSize ?? BATCH_SIZE);
  const verifyFailures = await verifyPrefsDerived(db, opts.now, opts.scope);
  if (opts.apply) await recordP10Backfill(db, "prefs_derived", { candidates, stale, changed, batches, verifyFailures });
  return { name: "prefs_derived", apply: opts.apply, candidates, changed, batches, verifyFailures };
}

if (isEntryPoint(import.meta.url)) {
  runP10Cli("prefs-derived (B12)", process.argv.slice(2), (db, o) => backfillPrefsDerived(db, o)).catch((err) => reportFailure("prefs-derived (B12)", err));
}

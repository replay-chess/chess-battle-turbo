/**
 * Backfill B15 (FIX-2, verify-2 C7): the signed-in members' stored cookie choice moves from Phase 11's stand-in (the
 * newest consent_records row of the user) to `user_settings.consent` (P9's column, read since P10's swap:
 * lib/consent/stored-choice.server.ts). Without it, every member who chose on a deployment with P11 and without P10 is
 * asked again on their next new device.
 *
 *   predicate  users with a consent_records row and no user_settings.consent yet
 *   work       one INSERT … SELECT DISTINCT ON ("userId") per batch of 500 members by id: the newest record (highest id)
 *              of the current policy version from the banner or Settings, as @repo/db/json buildConsentFromRecord
 *              builds it ({v:1, analytics, replay, marketing, at: the record's ISO time, source}); ON CONFLICT
 *              ("userId") DO UPDATE only while the stored choice is still NULL (never overwrites a newer choice; never
 *              touches prefs, prefsVersion or the derived columns)
 *   verify     0 members with a current-version record and no stored choice
 *
 *   cd apps/web && DATABASE_URL=… npx tsx scripts/backfill/consent-choice.ts [--dry-run | --apply]
 *
 * Run once in stage B before `account-v3` goes on (owner action). Rules shared by every P10 backfill: ./p10-common.ts.
 */
import { Prisma, type PrismaClient } from "@repo/db";
import { CONSENT_SOURCES_DB, CONSENT_VERSION } from "@repo/db/json";
import { BATCH_SIZE, eachBatch, isEntryPoint, recordP10Backfill, reportFailure, runP10Cli, scopeSql, type P10BackfillResult } from "./p10-common";

/** The records a stored choice can be built from (buildConsentFromRecord's rules). */
const USABLE = Prisma.sql`r.version = ${CONSENT_VERSION} AND r.source = ANY(${[...CONSENT_SOURCES_DB]}::text[]) AND r."userId" IS NOT NULL`;

/** Members with a usable record and no stored choice. */
const PREDICATE = Prisma.sql`EXISTS (SELECT 1 FROM consent_records r WHERE r."userId" = u.id AND ${USABLE})
  AND NOT EXISTS (SELECT 1 FROM user_settings s WHERE s."userId" = u.id AND s.consent IS NOT NULL)`;

export async function verifyConsentChoice(db: PrismaClient, scope?: readonly bigint[]): Promise<number> {
  const [r] = await db.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT count(*)::int AS n FROM users u WHERE ${PREDICATE} ${scopeSql(Prisma.sql`u.id`, scope)}`);
  return r?.n ?? 0;
}

/** One batch: the newest usable record of each member in `ids`, written where no choice is stored yet. */
export function consentChoiceSql(ids: readonly bigint[]): Prisma.Sql {
  return Prisma.sql`INSERT INTO user_settings ("userId", consent, "updatedAt")
SELECT DISTINCT ON (r."userId") r."userId",
       jsonb_build_object('v', 1, 'analytics', r.analytics, 'replay', r.replay, 'marketing', r.marketing,
                          'at', to_char(r."createdAt", 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'source', r.source),
       (now() AT TIME ZONE 'UTC')
  FROM consent_records r
 WHERE r."userId" = ANY(${[...ids]}::bigint[]) AND ${USABLE}
 ORDER BY r."userId", r.id DESC
ON CONFLICT ("userId") DO UPDATE SET consent = EXCLUDED.consent, "updatedAt" = EXCLUDED."updatedAt"
 WHERE user_settings.consent IS NULL`;
}

export async function backfillConsentChoice(
  db: PrismaClient,
  opts: { apply: boolean; now: Date; log?: (line: string) => void; batchSize?: number; scope?: readonly bigint[] },
): Promise<P10BackfillResult> {
  const log = opts.log ?? (() => undefined);
  const candidates = await verifyConsentChoice(db, opts.scope);
  let changed = 0;
  const batches = await eachBatch(async (cursor, limit) => {
    const ids = await db.$queryRaw<{ id: bigint }[]>(
      Prisma.sql`SELECT u.id FROM users u WHERE ${PREDICATE} ${scopeSql(Prisma.sql`u.id`, opts.scope)} AND u.id > ${cursor} ORDER BY u.id LIMIT ${limit}`,
    );
    if (opts.apply && ids.length > 0) changed += await db.$executeRaw(consentChoiceSql(ids.map((r) => r.id)));
    log(`  batch: ${ids.length} member(s)`);
    return { last: ids.at(-1)?.id ?? null, size: ids.length };
  }, opts.batchSize ?? BATCH_SIZE);
  const verifyFailures = await verifyConsentChoice(db, opts.scope);
  if (opts.apply) await recordP10Backfill(db, "consent_choice", { candidates, changed, batches, verifyFailures });
  return { name: "consent_choice", apply: opts.apply, candidates, changed, batches, verifyFailures };
}

if (isEntryPoint(import.meta.url)) {
  runP10Cli("consent-choice (B15)", process.argv.slice(2), (db, o) => backfillConsentChoice(db, o)).catch((err) => reportFailure("consent-choice (B15)", err));
}

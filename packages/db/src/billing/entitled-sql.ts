// The SQL form of the web's entitlement predicate, `isEntitled` in apps/web/lib/billing/entitlement-rules.ts
// (phase-07 plan 7.8 HOUSEKEEPING step 4: "the count of entitled members"; interface-check §4). A member is entitled
// when the subscription is
//   * `active`;
//   * `cancelled` with cancelAtPeriodEnd and a currentPeriodEnd still in the future (a scheduled cancellation);
//   * in a grace status (`on_hold`, `past_due`) with a currentPeriodEnd still in the future;
// and never otherwise (no status, `pending`, `paused`, `failed`, `expired`, an immediate `cancel`, a NULL period end).
// The expression is wrapped in COALESCE(…, false), so it is a total boolean (never NULL) in a select list as well.
// The JS rules stay the source of truth: test/m7.int.test.ts evaluates both on the same rows of a real Postgres and
// src/billing/entitled-sql.test.ts pins the status lists to the web module's. Admins are not "entitled" here (the
// web's isMember adds them on top; the breaker budget counts paying and trialling members only).
//
//   entitledSql(alias, at?)          the boolean expression, a Prisma.Sql to embed in a query
//   entitledSqlText(alias, nowSql)   the same as plain text for drivers that build statement strings (the worker)
//   countEntitledSql(at?)            SELECT count(*) of entitled users
//   countEntitledMembers(db, at?)    runs it
//
// Prisma DateTime columns are timestamp(3) without zone, stored in UTC, so "now" is (now() AT TIME ZONE 'UTC') or the
// caller's business clock converted the same way. The query reads users."subscriptionStatus", "cancelAtPeriodEnd" and
// "currentPeriodEnd" (replay_worker has SELECT on those through replay_worker.p4.sql) and, since P10, the pause window
// "pausedFrom" / "pausedUntil" (replay_worker.p10.sql), and is served by users_subscriptionStatus_idx.
import { Prisma } from "#generated";
import type { SqlClient } from "../live/types";

/** Always entitled. */
export const ENTITLED_ACTIVE_STATUS = "active";
/** Entitled until currentPeriodEnd (entitlement-rules.ts GRACE_STATUSES). */
export const ENTITLED_GRACE_STATUSES = ["on_hold", "past_due"] as const;
/** Entitled until currentPeriodEnd only with cancelAtPeriodEnd. */
export const ENTITLED_SCHEDULED_CANCEL_STATUS = "cancelled";

/** `(now() AT TIME ZONE 'UTC')`, the database clock as a UTC timestamp without zone. */
export const UTC_NOW_SQL = "(now() AT TIME ZONE 'UTC')";

const ALIAS = /^[a-z_][a-z0-9_]{0,30}$/;
/** What `entitledSqlText` accepts as "now": the database clock or a positional parameter ($3, $3::timestamp). */
const NOW_TEXT = /^(\(now\(\) AT TIME ZONE 'UTC'\)|\$[1-9]\d{0,2}(::timestamp(\(3\))?)?)$/;

function checkAlias(alias: string): string {
  if (!ALIAS.test(alias)) throw new RangeError(`entitled SQL: bad table alias ${JSON.stringify(alias)}`);
  return alias;
}

const graceList = ENTITLED_GRACE_STATUSES.map((s) => `'${s}'`).join(", ");

/** The predicate as text over `<alias>.` columns, with `nowSql` as the current time (see NOW_TEXT). */
export function entitledSqlText(alias = "u", nowSql: string = UTC_NOW_SQL): string {
  const a = checkAlias(alias);
  if (!NOW_TEXT.test(nowSql)) throw new RangeError("entitled SQL: now must be the UTC clock or a $n parameter");
  return (
    `COALESCE(${a}."subscriptionStatus" = '${ENTITLED_ACTIVE_STATUS}'` +
    ` OR (${a}."subscriptionStatus" = '${ENTITLED_SCHEDULED_CANCEL_STATUS}' AND ${a}."cancelAtPeriodEnd"` +
    ` AND ${a}."currentPeriodEnd" > ${nowSql})` +
    ` OR (${a}."subscriptionStatus" IN (${graceList}) AND ${a}."currentPeriodEnd" > ${nowSql}), false)` +
    // P10 (D6): inside a pause window [pausedFrom, pausedUntil) nobody is entitled (the web's isInPauseWindow).
    ` AND NOT COALESCE(${a}."pausedFrom" <= ${nowSql} AND ${nowSql} < ${a}."pausedUntil", false)`
  );
}

/** The predicate as a Prisma.Sql; `at` is the business clock (default: the database clock). */
export function entitledSql(alias = "u", at?: Date): Prisma.Sql {
  if (!at) return Prisma.raw(entitledSqlText(alias));
  const a = checkAlias(alias);
  const now = Prisma.sql`(${at.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
  return Prisma.sql`COALESCE(${Prisma.raw(`${a}."subscriptionStatus"`)} = ${ENTITLED_ACTIVE_STATUS}
    OR (${Prisma.raw(`${a}."subscriptionStatus"`)} = ${ENTITLED_SCHEDULED_CANCEL_STATUS} AND ${Prisma.raw(`${a}."cancelAtPeriodEnd"`)}
        AND ${Prisma.raw(`${a}."currentPeriodEnd"`)} > ${now})
    OR (${Prisma.raw(`${a}."subscriptionStatus"`)} IN (${Prisma.join([...ENTITLED_GRACE_STATUSES])})
        AND ${Prisma.raw(`${a}."currentPeriodEnd"`)} > ${now}), false)
    AND NOT COALESCE(${Prisma.raw(`${a}."pausedFrom"`)} <= ${now} AND ${now} < ${Prisma.raw(`${a}."pausedUntil"`)}, false)`;
}

/** `SELECT count(*)::int AS n FROM users u WHERE <entitled>`. */
export function countEntitledSql(at?: Date): Prisma.Sql {
  return Prisma.sql`SELECT count(*)::int AS n FROM users u WHERE ${entitledSql("u", at)}`;
}

/** The number of entitled members now (or at `at`). */
export async function countEntitledMembers(db: SqlClient, at?: Date): Promise<number> {
  const rows = await db.$queryRaw<{ n: number | bigint | string }[]>(countEntitledSql(at));
  return Number(rows[0]?.n ?? 0);
}

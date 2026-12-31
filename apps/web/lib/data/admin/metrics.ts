// ADM-1 (phase-12 plan §7.3, §4.10, §9.2): the dashboard's six tiles from ONE statement of scalar subqueries, kept in
// Next's Data Cache for 60 s under the tag `admin:metrics` (admin writes mark it stale; the tiles may lag a minute).
//
// `members.active` is the SQL twin of `isEntitled()` (`@repo/db/billing/entitled-sql`, not a hand copy; the int test
// checks the two agree on generated users); `games` count platform games (source REPLAY) that completed, `today` in the
// admin's time zone; `positions.total` leaves archived rows out; `tournaments.upcoming` is LOBBY.
import "server-only";
import type { AdminMetrics } from "@repo/contracts/http/admin";
import { Prisma } from "@repo/db";
import { entitledSql } from "@repo/db/billing/entitled-sql";
import { cachedData } from "@/lib/api/context";

export { ADMIN_METRICS_TAG } from "@/lib/admin/admin-action.server";
import { ADMIN_METRICS_TAG } from "@/lib/admin/admin-action.server";
export const ADMIN_METRICS_REVALIDATE_SEC = 60;

type Db = { $queryRaw<T = unknown>(query: Prisma.Sql): PromiseLike<T> };

/** An IANA zone Postgres accepts, else UTC (users.timeZone is user data). */
export function safeTimeZone(tz: string | null | undefined): string {
  if (!tz || !/^[A-Za-z0-9_+\-/]{1,64}$/.test(tz)) return "UTC";
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return tz;
  } catch {
    return "UTC";
  }
}

/** The one statement (§7.3 ADM-1). `at` is the request clock; `tz` the admin's zone for "today". */
export function adminMetricsSql(at: Date, tz: string): Prisma.Sql {
  const now = Prisma.sql`(${at.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
  const zone = safeTimeZone(tz);
  const dayStart = Prisma.sql`((date_trunc('day', ${at.toISOString()}::timestamptz AT TIME ZONE ${zone}) AT TIME ZONE ${zone}) AT TIME ZONE 'UTC')`;
  return Prisma.sql`SELECT
    (SELECT count(*) FROM users WHERE "isActive")::int                                                    AS users_total,
    (SELECT count(*) FROM users WHERE "createdAt" > ${now} - interval '7 days')::int                    AS users_week,
    (SELECT count(*) FROM games WHERE source = 'REPLAY' AND status = 'COMPLETED')::int                  AS games_total,
    (SELECT count(*) FROM games WHERE source = 'REPLAY' AND status = 'COMPLETED'
                                 AND "completedAt" >= ${dayStart})::int                                AS games_today,
    (SELECT count(*) FROM users u WHERE ${entitledSql("u", at)})::int                                   AS members_active,
    (SELECT count(*) FROM users WHERE "subscriptionStatus" IN ('on_hold', 'past_due'))::int            AS members_past_due,
    (SELECT count(*) FROM chess_positions WHERE status <> 'ARCHIVED')::int                             AS positions_total,
    (SELECT count(*) FROM chess_positions WHERE status = 'DRAFT')::int                                 AS positions_drafts,
    (SELECT count(*) FROM legends WHERE "isActive")::int                                               AS legends_total,
    (SELECT count(*) FROM legends WHERE "isActive" AND "profilePhotoUrl" IS NULL)::int                 AS legends_no_portrait,
    (SELECT count(*) FROM tournaments WHERE status <> 'CANCELLED')::int                                AS t_total,
    (SELECT count(*) FROM tournaments WHERE status = 'ACTIVE')::int                                    AS t_live,
    (SELECT count(*) FROM tournaments WHERE status = 'LOBBY')::int                                     AS t_upcoming`;
}

type MetricsRow = Record<
  | "users_total"
  | "users_week"
  | "games_total"
  | "games_today"
  | "members_active"
  | "members_past_due"
  | "positions_total"
  | "positions_drafts"
  | "legends_total"
  | "legends_no_portrait"
  | "t_total"
  | "t_live"
  | "t_upcoming",
  number | bigint | null
>;

const n = (v: number | bigint | null | undefined) => Number(v ?? 0);

export function metricsOf(row: MetricsRow, at: Date): AdminMetrics {
  return {
    users: { total: n(row.users_total), week: n(row.users_week) },
    games: { total: n(row.games_total), today: n(row.games_today) },
    members: { active: n(row.members_active), pastDue: n(row.members_past_due) },
    positions: { total: n(row.positions_total), drafts: n(row.positions_drafts) },
    legends: { total: n(row.legends_total), needPortraits: n(row.legends_no_portrait) },
    tournaments: { total: n(row.t_total), live: n(row.t_live), upcoming: n(row.t_upcoming) },
    asOf: at.toISOString(),
  };
}

/** Uncached read (the int test and the cache's loader). */
export async function readAdminMetrics(db: Db, at: Date, tz: string): Promise<AdminMetrics> {
  const rows = await db.$queryRaw<MetricsRow[]>(adminMetricsSql(at, tz));
  return metricsOf(rows[0]!, at);
}

/** `getAdminMetrics()` (§5.7): the dashboard's first paint and ADM-1, Data Cache 60 s per time zone. */
export async function getAdminMetrics(tz: string, at: Date): Promise<AdminMetrics> {
  const zone = safeTimeZone(tz);
  const [{ prisma }, { rawDb }] = await Promise.all([import("@/lib/prisma"), import("@/lib/games/snapshot.server")]);
  return cachedData(() => readAdminMetrics(rawDb(prisma), at, zone), ["admin-metrics", zone], {
    tags: [ADMIN_METRICS_TAG],
    revalidate: ADMIN_METRICS_REVALIDATE_SEC,
  })();
}

// The rating a member is paired and rated at, per pool (phase-09 plan 7.7, 8.7): the stored player_ratings row, else the
// seed rule (linked accounts, then the onboarding level), else 1500 / 350. ONE statement for any number of users: the
// users rows, their two possible linked accounts (unique per provider) and a LATERAL over player_ratings_pkey (≤ 3 rows
// per user); the rule itself runs in TypeScript (@repo/game-core/rating/seed), so it is the same code the socket and the
// backfill use. Readers: the socket token's `r` claim when the viewer read has no rows, the public challenge projection's
// fallback, the backfill's dry run and the recompute tool's anchors.
import { Prisma } from "@repo/db";
import type { SqlClient } from "@repo/db/live";
import { SEED_POOLS, effectiveRating, type EffectiveRating, type SeedPool, type StoredPoolRating } from "@repo/game-core/rating/seed";
import { SEED_INPUTS_COLUMNS, SEED_INPUTS_FROM, seedInputsOf, type SeedInputRow } from "./inputs";

export interface UserEffectiveRatings {
  userId: bigint;
  ref: string;
  pools: Record<SeedPool, EffectiveRating>;
}

interface StoredJson {
  pool?: unknown;
  rating?: unknown;
  rd?: unknown;
  volatility?: unknown;
  games?: unknown;
  peak?: unknown;
  seededFrom?: unknown;
  updatedAt?: unknown;
}

interface Row extends SeedInputRow {
  ref: string;
  rows: StoredJson[] | null;
}

export function getEffectiveRatingsSql(userIds: readonly bigint[]): Prisma.Sql {
  return Prisma.sql`
    SELECT ${SEED_INPUTS_COLUMNS}, u."referenceId" AS ref, pr.rows
    ${SEED_INPUTS_FROM}
    LEFT JOIN LATERAL (
      SELECT json_agg(json_build_object('pool', p.pool::text, 'rating', p.rating, 'rd', p.rd, 'volatility', p.volatility,
                                        'games', p.games, 'peak', p.peak, 'seededFrom', p."seededFrom",
                                        'updatedAt', p."updatedAt")) AS rows
        FROM player_ratings p WHERE p."userId" = u.id
    ) pr ON true
    WHERE u.id = ANY(${[...userIds]}::bigint[])`;
}

function num(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
}

/** json_build_object renders timestamp(3) without a zone; the columns hold UTC (P6 interface-check 0.4). */
function utc(v: unknown): Date | null {
  if (typeof v !== "string" || v === "") return null;
  const d = new Date(/[zZ]$|[+-]\d\d:?\d\d$/.test(v) ? v : `${v}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

function stored(rows: StoredJson[] | null, pool: SeedPool): StoredPoolRating | null {
  const j = rows?.find((r) => r.pool === pool);
  if (!j) return null;
  const rating = num(j.rating);
  const rd = num(j.rd);
  const volatility = num(j.volatility);
  const games = num(j.games);
  if (rating == null || rd == null || volatility == null || games == null) return null;
  return {
    rating,
    rd,
    volatility,
    games,
    peak: num(j.peak),
    seededFrom: typeof j.seededFrom === "string" ? j.seededFrom : null,
    updatedAt: utc(j.updatedAt),
  };
}

/** Builds one user's result from the statement's row (pure; exported for tests). */
export function effectiveRatingsOf(row: Row): UserEffectiveRatings {
  const inputs = seedInputsOf(row);
  const pools = Object.fromEntries(SEED_POOLS.map((pool) => [pool, effectiveRating(pool, stored(row.rows, pool), inputs)])) as Record<
    SeedPool,
    EffectiveRating
  >;
  return { userId: row.userId, ref: row.ref, pools };
}

/** Effective ratings of each existing user in `userIds` (unknown ids are absent from the map). One statement. */
export async function getEffectiveRatings(db: SqlClient, userIds: readonly bigint[]): Promise<Map<bigint, UserEffectiveRatings>> {
  const out = new Map<bigint, UserEffectiveRatings>();
  if (userIds.length === 0) return out;
  const rows = await db.$queryRaw<Row[]>(getEffectiveRatingsSql([...new Set(userIds)]));
  for (const row of rows) out.set(row.userId, effectiveRatingsOf(row));
  return out;
}

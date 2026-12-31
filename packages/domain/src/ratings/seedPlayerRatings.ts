// Seed rows for a member's game ratings (phase-09 plan 6.6, 8.7): called after a successful Chess.com / Lichess link
// (WEB/lib/accounts/link-service.ts) and when the onboarding Level step is saved, by WP-B. Each pool a rule covers gets one
// player_ratings row with games = 0 and the recompute anchor (seedRating = rating, seedRd = rd). `ON CONFLICT DO
// NOTHING`: a seed never overwrites a row, so a member who links Chess.com after five rated games keeps the earned rating,
// and calling it twice is harmless. Two statements at most: the inputs read (skipped when the caller passes them) and the
// insert (skipped when no rule applies). Pass the caller's `tx` to run inside its transaction.
//
// The backfill (WEB/scripts/backfill/seed-player-ratings.ts) uses insertSeedRowsSql for batches of 500 users.
import { Prisma } from "@repo/db";
import type { SqlClient } from "@repo/db/live";
import { seedsFor, type RatingSeed, type SeedInputs, type SeedPool } from "@repo/game-core/rating/seed";
import { SEED_INPUTS_COLUMNS, SEED_INPUTS_FROM, seedInputsOf, type SeedInputRow } from "./inputs";

export interface SeedRow {
  userId: bigint;
  seed: RatingSeed;
}

export interface SeedPlayerRatingsResult {
  /** Pools a row was written for now. */
  inserted: SeedPool[];
  /** Pools a rule covers whose row already existed (left as it is). */
  kept: SeedPool[];
  /** What the rule produced (0–3 seeds). */
  seeds: RatingSeed[];
}

/** One INSERT for any number of seed rows (unnest), ON CONFLICT DO NOTHING; RETURNING the rows written. */
export function insertSeedRowsSql(rows: readonly SeedRow[]): Prisma.Sql {
  const ids = rows.map((r) => r.userId);
  const pools = rows.map((r) => r.seed.pool);
  const ratings = rows.map((r) => r.seed.rating);
  const rds = rows.map((r) => r.seed.rd);
  const vols = rows.map((r) => r.seed.volatility);
  const sources = rows.map((r) => r.seed.seededFrom);
  return Prisma.sql`
    INSERT INTO player_ratings ("userId", pool, rating, rd, volatility, games, "seededFrom", "seedRating", "seedRd", "updatedAt")
    SELECT v.uid, v.pool::"TimeClass", v.rating, v.rd, v.vol, 0, v.src, v.rating, v.rd, (now() AT TIME ZONE 'UTC')
      FROM unnest(${ids}::bigint[], ${pools}::text[], ${ratings}::real[], ${rds}::real[], ${vols}::real[], ${sources}::varchar[])
           AS v(uid, pool, rating, rd, vol, src)
    ON CONFLICT ("userId", pool) DO NOTHING
    RETURNING "userId", pool::text AS pool`;
}

export function seedInputsSql(userId: bigint): Prisma.Sql {
  return Prisma.sql`SELECT ${SEED_INPUTS_COLUMNS} ${SEED_INPUTS_FROM} WHERE u.id = ${userId}`;
}

/** Reads the seed inputs of one user (one statement). null when the user does not exist. */
export async function readSeedInputs(db: SqlClient, userId: bigint): Promise<SeedInputs | null> {
  const rows = await db.$queryRaw<SeedInputRow[]>(seedInputsSql(userId));
  return rows[0] ? seedInputsOf(rows[0]) : null;
}

/**
 * Writes the member's seed rows (never overwriting). `inputs` skips the read when the caller already holds them (the link
 * service has the fresh ratings in hand); otherwise they are read from the database.
 */
export async function seedPlayerRatings(db: SqlClient, userId: bigint, inputs?: SeedInputs): Promise<SeedPlayerRatingsResult> {
  const resolved = inputs ?? (await readSeedInputs(db, userId));
  if (!resolved) throw new Error(`seedPlayerRatings: no user ${userId}`);
  const seeds = seedsFor(resolved);
  if (seeds.length === 0) return { inserted: [], kept: [], seeds };
  const written = await db.$queryRaw<{ userId: bigint; pool: string }[]>(insertSeedRowsSql(seeds.map((seed) => ({ userId, seed }))));
  const inserted = new Set(written.map((w) => w.pool));
  return {
    inserted: seeds.filter((s) => inserted.has(s.pool)).map((s) => s.pool),
    kept: seeds.filter((s) => !inserted.has(s.pool)).map((s) => s.pool),
    seeds,
  };
}

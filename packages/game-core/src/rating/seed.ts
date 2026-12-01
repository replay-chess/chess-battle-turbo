// Game rating seeds (phase-09 plan 8.7): where a member's Glicko-2 rating in a pool starts before their first rated
// game. Pure and dependency-free: the web (seedPlayerRatings at link / onboarding level, the backfill, the socket token's
// `r` claim through getEffectiveRatings) and the socket (cold-cache reads) all decide with these functions, so the value
// a member is paired at is the value their first rated game starts from.
//
// Per pool, the first matching rule wins:
//   Chess.com linked, ≥ 10 games in that pool  → the Chess.com rating, RD 200, seededFrom "chesscom"
//   Chess.com linked, 1–9 games in that pool   → the Chess.com rating, RD 250, "chesscom"
//   Lichess linked, ≥ 1 game in that pool      → the Lichess rating − offset (Bullet 250, Blitz 200, Rapid 150; D8), RD 250,
//                                                "lichess"
//   onboarding level                           → User.initialRating, else the midpoint of ratingBand, RD 300, "self"
//   nothing known                              → no seed: 1500 / 350 apply in code and no row is written
// Every seed is clamped to 400 … 2800, volatility 0.06, and is written with games = 0 and seedRating / seedRd equal to
// the values (the recompute anchor, plan 6.10). A later seed never overwrites an existing row (the writer's ON CONFLICT
// DO NOTHING); seed rows are never inflated for inactivity.

/** The rated pools (TimeClass values). CLASSICAL-stored 30+0 games rate in RAPID (plan 8.1). */
export const SEED_POOLS = ["BULLET", "BLITZ", "RAPID"] as const;
export type SeedPool = (typeof SEED_POOLS)[number];

/** Glickman's defaults: the rating every pool starts from when nothing is known (data-model PlayerRating defaults). */
export const RATING_DEFAULTS = Object.freeze({ rating: 1500, rd: 350, volatility: 0.06 });

export const SEED_MIN = 400;
export const SEED_MAX = 2800;
export const SEED_VOLATILITY = 0.06;
export const SEED_RD = Object.freeze({ chesscomEstablished: 200, chesscomFew: 250, lichess: 250, self: 300 });
/** Chess.com games in a pool from which its rating counts as established (RD 200). */
export const CHESSCOM_ESTABLISHED_GAMES = 10;
/** Lichess runs higher than Chess.com; subtracted per pool (owner decision D8, recalibrated after 4 weeks of data). */
export const LICHESS_OFFSET: Readonly<Record<SeedPool, number>> = Object.freeze({ BULLET: 250, BLITZ: 200, RAPID: 150 });

/** P4 onboarding bands and the rating each stands for (the same table as P5's puzzle seed, chess-training/rating.ts). */
export const RATING_BAND_MIDPOINTS = Object.freeze({
  NEW_TO_CHESS: 600,
  UNDER_800: 700,
  R800_1200: 1000,
  R1200_1600: 1400,
  R1600_2000: 1800,
  R2000_PLUS: 2100,
});
export type RatingBandKey = keyof typeof RATING_BAND_MIDPOINTS;

export type SeededFrom = "chesscom" | "lichess" | "self";

/** One provider pool as P4 stores it (`linked_accounts.ratings`, RatingsV1 entries; `best` is not used here). */
export interface ProviderPoolRating {
  rating: number;
  games: number;
}
/** A linked account's ratings by the provider's lower-case pool names (RatingsV1 without `v`). */
export type ProviderRatings = Partial<Record<"bullet" | "blitz" | "rapid", ProviderPoolRating>>;

export interface SeedInputs {
  /** The Chess.com link's ratings; null/absent = not linked. */
  chesscom?: ProviderRatings | null;
  /** The Lichess link's ratings; null/absent = not linked. */
  lichess?: ProviderRatings | null;
  /** P4 `users.initialRating` (the onboarding Level step). */
  initialRating?: number | null;
  /** P4 `users.ratingBand` (used when there is no initialRating). */
  ratingBand?: RatingBandKey | null;
}

export interface RatingSeed {
  pool: SeedPool;
  rating: number;
  rd: number;
  volatility: number;
  seededFrom: SeededFrom;
}

const PROVIDER_POOL: Readonly<Record<SeedPool, "bullet" | "blitz" | "rapid">> = { BULLET: "bullet", BLITZ: "blitz", RAPID: "rapid" };

export function clampSeed(rating: number): number {
  return Math.min(SEED_MAX, Math.max(SEED_MIN, Math.round(rating)));
}

function usable(entry: ProviderPoolRating | undefined): entry is ProviderPoolRating {
  return !!entry && Number.isFinite(entry.rating) && Number.isFinite(entry.games) && entry.games >= 1;
}

function isBand(value: unknown): value is RatingBandKey {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(RATING_BAND_MIDPOINTS, value);
}

/** The seed of one pool, or null when nothing is known (the defaults apply and no row is written). */
export function seedFor(pool: SeedPool, inputs: SeedInputs): RatingSeed | null {
  const key = PROVIDER_POOL[pool];
  const seed = (rating: number, rd: number, seededFrom: SeededFrom): RatingSeed => ({
    pool,
    rating: clampSeed(rating),
    rd,
    volatility: SEED_VOLATILITY,
    seededFrom,
  });
  const chesscom = inputs.chesscom?.[key];
  if (usable(chesscom)) {
    const rd = chesscom.games >= CHESSCOM_ESTABLISHED_GAMES ? SEED_RD.chesscomEstablished : SEED_RD.chesscomFew;
    return seed(chesscom.rating, rd, "chesscom");
  }
  const lichess = inputs.lichess?.[key];
  if (usable(lichess)) return seed(lichess.rating - LICHESS_OFFSET[pool], SEED_RD.lichess, "lichess");
  const self =
    inputs.initialRating != null && Number.isFinite(inputs.initialRating)
      ? inputs.initialRating
      : isBand(inputs.ratingBand)
        ? RATING_BAND_MIDPOINTS[inputs.ratingBand]
        : null;
  if (self != null) return seed(self, SEED_RD.self, "self");
  return null;
}

/** Every pool's seed (0–3 rows, in SEED_POOLS order): what seedPlayerRatings and the backfill insert. */
export function seedsFor(inputs: SeedInputs): RatingSeed[] {
  return SEED_POOLS.flatMap((pool) => {
    const s = seedFor(pool, inputs);
    return s ? [s] : [];
  });
}

/** A stored player_ratings row, as the readers select it. */
export interface StoredPoolRating {
  rating: number;
  rd: number;
  volatility: number;
  games: number;
  peak: number | null;
  seededFrom: string | null;
  updatedAt: Date | null;
}

/** The rating a member is paired and rated at in one pool. */
export interface EffectiveRating {
  pool: SeedPool;
  rating: number;
  rd: number;
  volatility: number;
  games: number;
  peak: number | null;
  seededFrom: string | null;
  /** Last rating change or seed (inactivity input); null when no row exists. */
  updatedAt: Date | null;
  /** row = a stored player_ratings row; seed = the rule above (no row yet); default = 1500 / 350 (nothing known). */
  source: "row" | "seed" | "default";
}

/** The stored row wins; else the seed rule; else the defaults (plan 7.7: "the row, or the seed rule when there is no row"). */
export function effectiveRating(pool: SeedPool, row: StoredPoolRating | null | undefined, inputs: SeedInputs): EffectiveRating {
  if (row) {
    return {
      pool,
      rating: row.rating,
      rd: row.rd,
      volatility: row.volatility,
      games: row.games,
      peak: row.peak,
      seededFrom: row.seededFrom,
      updatedAt: row.updatedAt,
      source: "row",
    };
  }
  const seed = seedFor(pool, inputs);
  if (seed) {
    return { pool, rating: seed.rating, rd: seed.rd, volatility: seed.volatility, games: 0, peak: null, seededFrom: seed.seededFrom, updatedAt: null, source: "seed" };
  }
  return { pool, ...RATING_DEFAULTS, games: 0, peak: null, seededFrom: null, updatedAt: null, source: "default" };
}

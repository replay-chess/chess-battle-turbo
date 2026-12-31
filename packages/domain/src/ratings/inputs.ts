// What the game rating seed rule (@repo/game-core/rating/seed, phase-09 plan 8.7) reads from the database: the member's
// linked accounts' ratings (P4 RatingsV1 in linked_accounts.ratings) and the onboarding level (users.initialRating,
// users.ratingBand). One SQL fragment per user, shared by getEffectiveRatings (with the stored rows, one statement) and
// seedPlayerRatings, so both decide from the same columns.
import { Prisma } from "@repo/db";
import { parseRatings } from "@repo/db/json";
import type { ProviderRatings, RatingBandKey, SeedInputs } from "@repo/game-core/rating/seed";
import { RATING_BAND_MIDPOINTS } from "@repo/game-core/rating/seed";

/** The columns a seed reads, as the inputs statement selects them. */
export interface SeedInputRow {
  userId: bigint;
  initialRating: number | null;
  ratingBand: string | null;
  chesscom: unknown;
  lichess: unknown;
}

/**
 * SELECT list + joins for the seed inputs of `users u` (callers add the WHERE and any extra column). One row per user:
 * linked_accounts is unique on (userId, provider), so each join matches at most one row.
 */
export const SEED_INPUTS_FROM = Prisma.sql`
  FROM users u
  LEFT JOIN linked_accounts cc ON cc."userId" = u.id AND cc.provider = 'CHESSCOM'
  LEFT JOIN linked_accounts li ON li."userId" = u.id AND li.provider = 'LICHESS'`;

export const SEED_INPUTS_COLUMNS = Prisma.sql`
  u.id AS "userId", u."initialRating", u."ratingBand"::text AS "ratingBand", cc.ratings AS chesscom, li.ratings AS lichess`;

function providerRatings(value: unknown): ProviderRatings | null {
  if (value == null) return null;
  const r = parseRatings(value);
  const out: ProviderRatings = {};
  for (const key of ["bullet", "blitz", "rapid"] as const) {
    const e = r[key];
    if (e) out[key] = { rating: e.rating, games: e.games };
  }
  return out;
}

function band(value: string | null): RatingBandKey | null {
  return value != null && Object.prototype.hasOwnProperty.call(RATING_BAND_MIDPOINTS, value) ? (value as RatingBandKey) : null;
}

/** The seed rule's inputs from one row. A link with no ratings yet (first sync pending) counts as linked with no pools. */
export function seedInputsOf(row: SeedInputRow): SeedInputs {
  return {
    chesscom: providerRatings(row.chesscom),
    lichess: providerRatings(row.lichess),
    initialRating: row.initialRating,
    ratingBand: band(row.ratingBand),
  };
}

// Phase 9 pieces of the finish statement (phase-09 plan 7.4, 7.5, 8.6 "Write in the finish statement"): a rated game's
// Glicko-2 result is written IN THE SAME STATEMENT that finishes it, so a finished rated game without its rating update
// (or a rating applied twice) is impossible:
//
//   gp's SET  "ratingBefore" / "ratingAfter" / "ratingDelta" per colour. An extension of P2's gp SET list, not a second
//             CTE: two data-modifying CTEs may not update the same game_players row in one statement (Postgres applies
//             one). "ratingBefore" was first written at creation (createMatchedGame / the challenge accept); the finish
//             writes it again as ratingAfter − ratingDelta (the value the socket rated from), so a stored row always
//             reads after − before = delta, even when player_ratings changed between the creation and the start.
//   pr        INSERT INTO player_ratings … ON CONFLICT ("userId", pool) DO UPDATE … WHERE player_ratings.games =
//             EXCLUDED.games - 1. `FROM g` makes a replayed finish insert nothing (g matched no IN_PROGRESS row), so a
//             rating is applied exactly once; the guard detects a concurrent change of the row the socket computed from
//             (practically impossible: one live rated game per user). seededFrom / seedRating / seedRd are written with
//             a pool's first row and never overwritten (the recompute anchor, plan 6.10).
//   SELECT    rated_rows: rows the pr CTE wrote (2 = both players rated; < 2 = the socket runs repairRatings and counts
//             ratings.guard_retry; read it with ratedRowsOf()).
//
// Inert unless the caller passes `FinishGameInput.ratings` (only the socket does, and only for rated games): with no
// ratings its `when` is false and finish.ts leaves it out, so P2's and P3's finish statements are byte-for-byte
// unchanged. Two more guards keep a wrong input from rating the wrong thing: the pr CTE joins the game row and requires `rated` and that each
// user id is one of the game's two players; the gp items apply only to rows with `rated`.
//
// Like P3's file, this module imports only TYPES from ./finish (no ESM cycle); finish.ts applies it to every statement.
import { Prisma } from "#generated";
import type { FinishFragment, FinishGameInput, FinishGameResult } from "./finish";

/** The rated pools (TimeClass values). CLASSICAL-stored 30+0 games are rated in RAPID (plan 8.1). */
export type RatedPool = "BULLET" | "BLITZ" | "RAPID";
export const RATED_POOLS: readonly RatedPool[] = ["BULLET", "BLITZ", "RAPID"];

/** One player's new rating, computed by the socket from the pre-game values of both players (plan 8.6). */
export interface FinishRatingSide {
  /** users.id of the player on this colour (must be the game's whitePlayerId / blackPlayerId). */
  userId: bigint;
  /** Glicko-2 values after the game (rating clamped 100 … 3200, RD 45 … 350 by the rating module). */
  rating: number;
  rd: number;
  volatility: number;
  /** Rated games in the pool after this one: the stored count + 1 (the guard compares with the stored count). */
  games: number;
  /** max(stored peak, round(rating)); peakAt is when it was set (the update keeps the stored one unless it rises). */
  peak: number;
  peakAt: Date | null;
  /** The pool's start (only stored when this game creates the pool's first row: no seed row existed). */
  seededFrom: "chesscom" | "lichess" | "self" | null;
  seedRating: number | null;
  seedRd: number | null;
  /** game_players display values: round(rating after) and round(after) − round(before) ("(+8)", plan 8.8). */
  ratingAfter: number;
  ratingDelta: number;
  /**
   * false: the socket rated this side from no stored row (the defaults or a token's seed-rule value). A row that exists
   * at the finish was written since (a seed from a Chess.com/Lichess link or the onboarding Level), so the upsert must not
   * overwrite it: the guard rejects the side and repairRatings recomputes it from that row. Default true.
   * regression: seed-after-identity (verify-1 correctness #2).
   */
  fromRow?: boolean;
}

export interface FinishRatings {
  pool: RatedPool;
  w: FinishRatingSide;
  b: FinishRatingSide;
}

const SMALLINT_MIN = -32768;
const SMALLINT_MAX = 32767;

function smallint(name: string, value: number): number {
  if (!Number.isFinite(value)) throw new Error(`finishGame ratings: ${name} is not a number`);
  const v = Math.round(value);
  if (v < SMALLINT_MIN || v > SMALLINT_MAX) throw new Error(`finishGame ratings: ${name} ${v} does not fit SMALLINT`);
  return v;
}

function real(name: string, value: number): number {
  if (!Number.isFinite(value)) throw new Error(`finishGame ratings: ${name} is not a number`);
  return value;
}

/** Validates the socket's input before any SQL is built (a programming error, never user input). */
export function checkFinishRatings(r: FinishRatings): void {
  if (!RATED_POOLS.includes(r.pool)) throw new Error(`finishGame ratings: pool ${String(r.pool)} is not rated`);
  if (r.w.userId === r.b.userId) throw new Error("finishGame ratings: white and black are the same user");
  for (const [c, s] of [["w", r.w], ["b", r.b]] as const) {
    real(`${c}.rating`, s.rating);
    real(`${c}.rd`, s.rd);
    real(`${c}.volatility`, s.volatility);
    if (!Number.isInteger(s.games) || s.games < 1) throw new Error(`finishGame ratings: ${c}.games must be ≥ 1 (stored + 1)`);
    smallint(`${c}.peak`, s.peak);
    smallint(`${c}.ratingAfter`, s.ratingAfter);
    smallint(`${c}.ratingDelta`, s.ratingDelta);
  }
}

function sideValues(s: FinishRatingSide): Prisma.Sql {
  return Prisma.sql`(${s.userId}::bigint, ${real("rating", s.rating)}::real, ${real("rd", s.rd)}::real,
                     ${real("volatility", s.volatility)}::real, ${s.games}::int, ${smallint("peak", s.peak)}::smallint,
                     (${s.peakAt}::timestamptz AT TIME ZONE 'UTC'), ${s.seededFrom}::varchar(12), ${s.seedRating}::real,
                     ${s.seedRd}::real)`;
}

/** Users rated from no stored row: a conflicting row (written since) is never overwritten by the finish. */
function noRowIds(r: FinishRatings): bigint[] {
  return [r.w, r.b].filter((s) => s.fromRow === false).map((s) => s.userId);
}

function ratingsOf(input: FinishGameInput): FinishRatings {
  if (!input.ratings) throw new Error("finishGame ratings: the pr fragment ran without input.ratings (its `when` is false)");
  checkFinishRatings(input.ratings);
  return input.ratings;
}

/** The P9 fragment: gp's rating SET items, the pr CTE and the rated_rows column. Inert without `input.ratings`. */
export const P9_RATINGS_FRAGMENT: FinishFragment = {
  name: "pr",
  when: (input: FinishGameInput) => input.ratings != null,
  playerSet: (input: FinishGameInput) => {
    const r = ratingsOf(input);
    const pick = (w: number, b: number) =>
      Prisma.sql`CASE WHEN p.rated THEN (CASE p.color WHEN 'w' THEN ${w}::smallint ELSE ${b}::smallint END) END`;
    const before = (c: "w" | "b", s: FinishRatingSide) => smallint(`${c}.ratingBefore`, s.ratingAfter - s.ratingDelta);
    return [
      Prisma.sql`"ratingBefore" = ${pick(before("w", r.w), before("b", r.b))}`,
      Prisma.sql`"ratingAfter" = ${pick(smallint("w.ratingAfter", r.w.ratingAfter), smallint("b.ratingAfter", r.b.ratingAfter))}`,
      Prisma.sql`"ratingDelta" = ${pick(smallint("w.ratingDelta", r.w.ratingDelta), smallint("b.ratingDelta", r.b.ratingDelta))}`,
    ];
  },
  cte: (input: FinishGameInput) => {
    const r = ratingsOf(input);
    return Prisma.sql`
      INSERT INTO player_ratings ("userId", pool, rating, rd, volatility, games, peak, "peakAt", "seededFrom", "seedRating",
                                  "seedRd", "updatedAt")
      SELECT v.uid, ${r.pool}::"TimeClass", v.r, v.rd, v.vol, v.games, v.peak, v."peakAt", v.seed, v."seedR", v."seedRd",
             (${input.endedAt}::timestamptz AT TIME ZONE 'UTC')
        FROM g JOIN games x ON x.id = g.id AND x.rated
        CROSS JOIN (VALUES ${sideValues(r.w)}, ${sideValues(r.b)})
             AS v(uid, r, rd, vol, games, peak, "peakAt", seed, "seedR", "seedRd")
       WHERE v.uid IN (x."whitePlayerId", x."blackPlayerId")
      ON CONFLICT ("userId", pool) DO UPDATE
         SET rating = EXCLUDED.rating, rd = EXCLUDED.rd, volatility = EXCLUDED.volatility, games = EXCLUDED.games,
             peak = GREATEST(COALESCE(player_ratings.peak, 0), EXCLUDED.peak),
             "peakAt" = CASE WHEN EXCLUDED.peak > COALESCE(player_ratings.peak, 0) THEN EXCLUDED."peakAt"
                             ELSE player_ratings."peakAt" END,
             "updatedAt" = EXCLUDED."updatedAt"
       WHERE player_ratings.games = EXCLUDED.games - 1
         AND NOT (player_ratings."userId" = ANY(${noRowIds(r)}::bigint[]))
      RETURNING "userId"`;
  },
  select: () => [Prisma.sql`(SELECT count(*) FROM pr)::int AS rated_rows`],
};

/** Every P9 fragment, in order. finish.ts applies them to every statement (each is inert without its input). */
export const P9_FINISH_FRAGMENTS: readonly FinishFragment[] = [P9_RATINGS_FRAGMENT];

/**
 * The player_ratings rows the finish wrote: 2 = both players rated; 0 or 1 with `finished: true` = the guard rejected a
 * row (the socket runs repairRatings); null = the statement carried no ratings (an unrated game, or no P9 input).
 * A replayed finish (finished: false) reports 0: nothing was applied a second time.
 */
export function ratedRowsOf(result: Pick<FinishGameResult, "extra">): number | null {
  if (!("rated_rows" in result.extra)) return null;
  const v = result.extra.rated_rows;
  const n = typeof v === "bigint" ? Number(v) : typeof v === "number" ? v : Number(v ?? 0);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

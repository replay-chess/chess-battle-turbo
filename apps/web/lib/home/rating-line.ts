// Home's rating lines (phase-09 plan 4.9, R27; V3Home): the header stat "Blitz 1184" and the This-week line
// "Blitz 1176 → 1184 since Monday". Pure: the headline comes from the viewer statement's ratings (0 statements) and the
// week line from the rows of P5's existing (h3) "this week" read, which P9 widens by three columns (rated, timeClass,
// ratingBefore) instead of adding a statement. `rated` there means a rated game of ours (source REPLAY): imported
// Chess.com / Lichess rows are "rated" on their own site and carry that site's rating.
//
//   headline  the pool with the most rated games (seeds count with 0 games), ties → Blitz; "1102?" while provisional
//             (fewer than 5 rated games); no row and no seed in any pool → the whole label is null (hidden).
//   week      `ratingBefore` of the FIRST rated game of the headline pool this local week (the value before it was
//             played: "1176 → 1184 since Monday" starts before that game), then the current rating; null when the
//             member played no rated game of that pool since Monday.
import type { HomeRatingLabel } from "@repo/contracts/http/home";
import { headlinePool, poolLabel } from "@repo/game-core/rating/display";
import type { EffectiveRating } from "@repo/game-core/rating/seed";
import { ratingPoolOf, type RatingPool } from "@repo/game-core/rules/timeClass";
import { ratingHeadline } from "@/lib/auth/viewer-dto";

/** One row of the (h3) read (`weekGamesSql`). */
export type WeekGameRow = {
  endedAt: Date | string;
  /** A rated Replay Chess game: `game_players.rated AND source = 'REPLAY'` (null on legacy rows). */
  rated?: boolean | null;
  /** `game_players."timeClass"` as text (null on legacy rows). */
  timeClass?: string | null;
  /** `game_players."ratingBefore"`: written when the rated game was created. */
  ratingBefore?: number | null;
};

const time = (d: Date | string): number => (d instanceof Date ? d : new Date(d)).getTime();

/** The pool of a stored time class, or null (DAILY / UNTIMED / unknown). */
function poolOfRow(timeClass: string | null | undefined): RatingPool | null {
  return timeClass ? ratingPoolOf(timeClass as Parameters<typeof ratingPoolOf>[0]) : null;
}

/** "Blitz 1176 → 1184 since Monday", or null. `rows` may come in any order (the read returns newest first). */
export function weekRatingLine(
  pool: RatingPool,
  currentRating: number,
  rows: readonly WeekGameRow[],
  weekStartUtc: Date,
): string | null {
  const from = weekStartUtc.getTime();
  let first: WeekGameRow | null = null;
  for (const row of rows) {
    if (row.rated !== true || row.ratingBefore === null || row.ratingBefore === undefined) continue;
    if (time(row.endedAt) < from || poolOfRow(row.timeClass) !== pool) continue;
    if (first === null || time(row.endedAt) < time(first.endedAt)) first = row;
  }
  if (first === null) return null;
  return `${poolLabel(pool)} ${Math.round(Number(first.ratingBefore))} → ${Math.round(currentRating)} since Monday`;
}

/** HomeData.stats.ratingLabel from the viewer's effective ratings and the week's rows; null hides the stat. */
export function homeRatingLabel(
  ratings: readonly EffectiveRating[],
  weekRows: readonly WeekGameRow[],
  weekStartUtc: Date,
): HomeRatingLabel | null {
  const headline = ratingHeadline(ratings);
  if (headline === null) return null;
  const known = ratings.filter((r) => r.source !== "default");
  const pool = headlinePool(known.map((r) => ({ pool: r.pool, rating: r.rating, games: r.games })))!;
  const current = known.find((r) => r.pool === pool)!;
  return { headline, week: weekRatingLine(pool, current.rating, weekRows, weekStartUtc) };
}

// Lesson stars (phase-08 plan §8.7, S7, S8): self-assessed, unranked (D8-14). Browser-safe (`/lesson/stars`): the
// player shows "2 of 3 stars so far" and the server's LRN-2 `complete` applies the same rule, so the two cannot drift.
// No ts-fsrs, no zod, no chess.js.
//
//   stars = max(1, 3 − hints − shown)     (the board's `_rv0`, verbatim)
//
// `hints` counts checkpoints solved after using Hint, `shown` counts checkpoints revealed with "Show me", and a correct
// move after one or more wrong ones (`after_wrong`) costs nothing, as in the design.

/** How one checkpoint was resolved (the wire `LessonEvent.checkpoint.result`, plan §7.3 LRN-2). */
export type CheckpointResult = "first_try" | "after_wrong" | "hint" | "shown";

export const CHECKPOINT_RESULTS = ["first_try", "after_wrong", "hint", "shown"] as const satisfies readonly CheckpointResult[];

/** The most stars a lesson run can earn. */
export const MAX_STARS = 3;
/** The fewest: finishing always earns one. */
export const MIN_STARS = 1;

/** The counts a lesson run is scored by. */
export interface LessonCounts {
  hints: number;
  shown: number;
  firstTry: number;
}

/** `max(1, 3 − hints − shown)`. Negative or fractional inputs are treated as whole non-negative counts. */
export function starsFor(counts: Pick<LessonCounts, "hints" | "shown">): number {
  const hints = Math.max(0, Math.floor(counts.hints));
  const shown = Math.max(0, Math.floor(counts.shown));
  return Math.max(MIN_STARS, MAX_STARS - hints - shown);
}

/** The counts of a run's per-checkpoint results: `hints = #hint`, `shown = #shown`, `firstTry = #first_try`. */
export function countResults(results: Readonly<Record<number, CheckpointResult>>): LessonCounts & { afterWrong: number } {
  const out = { hints: 0, shown: 0, firstTry: 0, afterWrong: 0 };
  for (const r of Object.values(results)) {
    if (r === "hint") out.hints += 1;
    else if (r === "shown") out.shown += 1;
    else if (r === "first_try") out.firstTry += 1;
    else if (r === "after_wrong") out.afterWrong += 1;
  }
  return out;
}

/** Stars straight from the per-checkpoint results. */
export function starsForResults(results: Readonly<Record<number, CheckpointResult>>): number {
  return starsFor(countResults(results));
}

/**
 * Client counts clamped to the lesson's checkpoint count (the LRN-2 `complete` fallback when the server's row does not
 * hold every checkpoint, plan §8.7): each count is a whole number in `[0, checkpoints]` and together they never
 * exceed it (hints, then shown, then first-try keep their share in that order).
 */
export function clampCounts(counts: LessonCounts, checkpoints: number): LessonCounts {
  const n = Math.max(0, Math.floor(checkpoints));
  const fit = (v: number, room: number) => Math.min(Math.max(0, Math.floor(Number.isFinite(v) ? v : 0)), room);
  const hints = fit(counts.hints, n);
  const shown = fit(counts.shown, n - hints);
  const firstTry = fit(counts.firstTry, n - hints - shown);
  return { hints, shown, firstTry };
}

/** "2 of 3 stars" (the `StarRating` accessible name, S8). */
export function starsLabel(stars: number): string {
  return `${stars} of ${MAX_STARS} stars`;
}

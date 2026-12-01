// Position of the day (phase-09 plan 8.3): everyone in every legend bucket studies the same position on a UTC day,
// so liquidity is not split by position. The hub's Online preview, the queue's board and the `queue:join` ack all
// call this one function with the same pool, so the preview never disagrees with the game. The pool is a parameter:
// the generated `LEGEND_POOL` file belongs to the socket package's build step (WP-C).

import { fnv1a32 } from "./hash";

/** Fewer positions than this → no legend option (the Online tab hides "Legend Position"; buckets use the start). */
export const MIN_LEGEND_POOL = 3;

/** "2026-11-18" for the UTC day of `now`. */
export function utcDay(now: number | Date): string {
  return new Date(typeof now === "number" ? now : now.getTime()).toISOString().slice(0, 10);
}

export function legendPoolUsable(pool: readonly unknown[]): boolean {
  return pool.length >= MIN_LEGEND_POOL;
}

/** pool[fnv1a32("rc-pod:" + UTC day) % pool.length]. Throws when the pool has fewer than 3 positions. */
export function positionOfTheDay<T>(now: number | Date, pool: readonly T[]): T {
  if (!legendPoolUsable(pool)) {
    throw new Error(`positionOfTheDay: the legend pool has ${pool.length} positions (needs ${MIN_LEGEND_POOL})`);
  }
  return pool[fnv1a32(`rc-pod:${utcDay(now)}`) % pool.length]!;
}

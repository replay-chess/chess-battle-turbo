// Bucket keys (phase-09 plan 8.2.2): one bucket per group and start, `"{ns}{group}:std"` for the standard start and
// `"{ns}{group}:legend:{slug}"` for the legend start, where `group` is the preset's pool, `slug` the position of the day
// at join time and `ns` the token's `e2eRun` claim (APP_ENV=test) followed by ":", else empty. Different groups and
// legend vs standard never share a bucket; the slug keeps two players who joined either side of the UTC day rollover
// apart. With fewer than 3 legend positions, a legend join falls back to the standard start.

import { presetPool, type TcPreset } from "../rules/timeClass";
import { legendPoolUsable, positionOfTheDay } from "./position-of-day";
import type { QueueGroup, QueueStart } from "./types";

export function groupOf(preset: TcPreset): QueueGroup {
  return presetPool(preset).toLowerCase() as QueueGroup;
}

export interface BucketKeyInput {
  preset: TcPreset;
  start: QueueStart;
  /** Required for the legend start. */
  slug?: string | null;
  /** The token's `e2eRun` claim (test only). */
  e2eRun?: string | null;
}

export function bucketKey(input: BucketKeyInput): string {
  const ns = input.e2eRun ? `${input.e2eRun}:` : "";
  const group = groupOf(input.preset);
  if (input.start === "legend") {
    if (!input.slug) throw new Error("bucketKey: the legend start needs the position's slug");
    return `${ns}${group}:legend:${input.slug}`;
  }
  return `${ns}${group}:std`;
}

export interface ResolvedBucket<P extends { slug: string }> {
  key: string;
  group: QueueGroup;
  /** The start actually used (legend falls back to `start` without a usable pool). */
  start: QueueStart;
  /** The position of the day for a legend bucket, else null. */
  position: P | null;
}

/** The bucket of a join at `now`: the legend start uses the position of the day of `pool`. */
export function resolveBucket<P extends { slug: string }>(input: {
  preset: TcPreset;
  start: QueueStart;
  now: number | Date;
  pool: readonly P[];
  e2eRun?: string | null;
}): ResolvedBucket<P> {
  const group = groupOf(input.preset);
  if (input.start === "legend" && legendPoolUsable(input.pool)) {
    const position = positionOfTheDay(input.now, input.pool);
    return {
      key: bucketKey({ preset: input.preset, start: "legend", slug: position.slug, e2eRun: input.e2eRun ?? null }),
      group,
      start: "legend",
      position,
    };
  }
  return {
    key: bucketKey({ preset: input.preset, start: "start", e2eRun: input.e2eRun ?? null }),
    group,
    start: "start",
    position: null,
  };
}

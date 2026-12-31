// The queue screen's server-render data (phase-09 plan §5.3 queue row): the position of the day from the same pure
// function and pool the socket's matchmaker uses (`resolveBucket` over `LEGEND_POOL`, so the preview never disagrees
// with the game; no usable pool → the standard start, as the matchmaker does), and the member's pool rating from the
// viewer read (`viewer.ratings`: the stored row, else the seed rule, else 1500). No database statement of its own.
import "server-only";
import type { PositionPreview } from "@repo/contracts/http/challenges";
import { resolveBucket } from "@repo/game-core/matchmaking/bucket-key";
import { LEGEND_POOL } from "@repo/game-core/matchmaking/legend-pool";
import type { LegendPoolEntry } from "@repo/game-core/matchmaking/types";
import { ratingText } from "@repo/game-core/rating/display";
import { initialsOf } from "@repo/game-core/rules/describe";
import { presetPool } from "@repo/game-core/rules/timeClass";
import type { Viewer } from "@/lib/auth/viewer";
import type { QueueParams } from "./queue-machine";
import type { QueueInitial } from "./QueueScreen";

/** What the screen paints before the socket answers. `pool` is the legend pool (a parameter for the tests). */
export function queueInitialOf(
  viewer: Pick<Viewer, "user" | "ratings">,
  params: QueueParams,
  nowMs: number,
  pool: readonly LegendPoolEntry[] = LEGEND_POOL,
): QueueInitial {
  const ratingPool = presetPool(params.tc);
  const eff = viewer.ratings?.find((r) => r.pool === ratingPool);
  const rating = eff?.rating ?? 1_500;
  const bucket = resolveBucket({ preset: params.tc, start: params.pos, now: nowMs, pool });
  const p = bucket.position;
  const preview: PositionPreview | null = p
    ? { slug: p.slug, name: p.name, event: p.event, year: p.year, sideToMove: p.sideToMove, afterLabel: p.afterLabel, fen: p.fen }
    : null;
  const name = viewer.user.name.trim() || "You";
  return {
    params,
    preview,
    me: {
      name,
      initials: initialsOf(name),
      avatarUrl: viewer.user.avatarUrl,
      rating: ratingText(rating, eff?.games ?? 0),
      ratingValue: Math.round(rating),
    },
  };
}

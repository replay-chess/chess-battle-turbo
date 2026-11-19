// Legend positions for Phase 9 (the Play hub's Legend tab, challenges and shares from a legend position, the queue's
// legend pool and bot fallback): the P8 adapter (phase-09 plan §2.3 row P8; P9 interface-check §6). Server-only.
//
// Phase 8 owns the catalogue (`WEB/lib/data/catalog/*`, `/play/legend/[slug]`, CAT-4/CAT-5) and is built in parallel,
// so P9 reads legend positions ONLY through this module, with Phase 8's planned names and DTO fields:
//
//   practicePositions()      → {items: PositionCard[] (≤ 50, practice order), nextCursor: null}   tag "positions"
//   getPosition(slug)        → PositionDetail | null (public: no pgn, no legendMove*)          tags "positions", "position:<slug>"
//   getPositionForPlay(slug) → PositionForPlay | null (server-only: legend move, row id, game meta)   same tags
//   legendPlayHref / startLegendBotBody / legendPlayTarget (client-safe, from ./legend-play)
//
// Today they read `chess_positions` + `legends` through lib/prisma (legend-source.read.ts). The swap to Phase 8 is
// `build/phase9/handbacks/p8-swap.patch`: this file's bodies become re-exports of P8's loaders and the play target
// becomes `/play/legend/<slug>`; no caller changes.
import "server-only";
import { unstable_cache } from "next/cache";
import { cache } from "react";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import type { PositionDetail, PracticePositions } from "./legend-play";
import {
  POSITION_SLUG,
  readPosition,
  readPositionForPlay,
  readPracticePositions,
  type PositionForPlay,
} from "./legend-source.read";

export {
  LEGEND_ROUTE_READY,
  SPOILER_KEYS,
  filterPositions,
  legendPlayHref,
  legendPlayTarget,
  startLegendBotBody,
  tcKey,
  type LegendFrom,
  type LegendPlayOptions,
  type LegendPlayTarget,
  type LegendRef,
  type PositionCard,
  type PositionDetail,
  type PositionTc,
  type PracticePositions,
} from "./legend-play";
export type { PositionForPlay } from "./legend-source.read";

/** P8's catalogue tag (phase-08 plan §8.11): purged by P8's admin writes and INT-R once P8 lands. */
export const POSITIONS_TAG = "positions";
export const positionTag = (slug: string): string => `position:${slug}`;
/**
 * Today nothing purges the tags (the legacy admin position routes do not call revalidateTag), so the entries also
 * expire after 10 minutes. P8 drops time-based revalidation (D8-17) because its writers purge.
 */
const REVALIDATE_SEC = 600;
const KEY = "p9-legend-source-v1";

/** The hub's Legend list (P8 `positionsVolume()` practice set, available items only). */
export const practicePositions = cache(
  (): Promise<PracticePositions> =>
    unstable_cache(() => readPracticePositions(rawDb(prisma)), [KEY, "practice"], {
      tags: [POSITIONS_TAG],
      revalidate: REVALIDATE_SEC,
    })(),
);

/** A position's public detail (P8 `getPosition(slug)`), or null. */
export const getPosition = cache(
  (slug: string): Promise<PositionDetail | null> =>
    POSITION_SLUG.test(slug)
      ? unstable_cache(() => readPosition(rawDb(prisma), slug), [KEY, "detail", slug], {
          tags: [POSITIONS_TAG, positionTag(slug)],
          revalidate: REVALIDATE_SEC,
        })()
      : Promise.resolve(null),
);

/**
 * The server-only play DTO (P8 `getPositionForPlay(slug)`): never pass it to a client component or a response
 * body as is (it holds the legend's move). Null when unknown, inactive or not playable.
 */
export const getPositionForPlay = cache(
  (slug: string): Promise<PositionForPlay | null> =>
    POSITION_SLUG.test(slug)
      ? unstable_cache(() => readPositionForPlay(rawDb(prisma), slug), [KEY, "play", slug], {
          tags: [POSITIONS_TAG, positionTag(slug)],
          revalidate: REVALIDATE_SEC,
        })()
      : Promise.resolve(null),
);

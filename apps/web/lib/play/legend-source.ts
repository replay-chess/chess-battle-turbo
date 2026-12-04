// Legend positions for Phase 9 (the Play hub's Legend tab, challenges and shares from a legend position, the queue's
// legend pool and bot fallback): the P8 seam (phase-09 plan §2.3 row P8; P9 interface-check §6). Server-only.
//
// Two slug spaces, one seam:
//   - Phase 8's catalogue (`lib/data/catalog/*`, `/play/legend/[slug]`): editorial slugs, the verified practice set
//     (`practiceOrder`, `verifiedAt`, `availableFrom`). The hub lists it when `learn-v3` is on (`hubPractice`), and its
//     CTA opens P8's practice route.
//   - The pre-P8 reader (`legend-source.read.ts`): `chess_positions.referenceId` as the slug, every active
//     legend-linked position. The hub lists it when `learn-v3` is off (`/play/legend/*` is a 404 then), and it backs the
//     referenceIds that challenges, shares and the generated `LEGEND_POOL` carry.
//   practicePositions()       → the pre-P8 list (≤ 50, design order)                    tag "positions"
//   hubPractice(learnV3, now) → the Legend tab's list and whether its CTA plays P8's route
//   getPosition(slug)         → PositionDetail | null (public: no pgn, no legendMove*)   either space
//   getPositionForPlay(slug)  → PositionForPlay | null (server-only: legend move, row id, game meta)   either space
//   legendPlayHref / startLegendBotBody / legendPlayTarget (client-safe, from ./legend-play)
import "server-only";
import { unstable_cache } from "next/cache";
import { cache } from "react";
import { available } from "@repo/game-core/legend/practice-set";
import { Ref } from "@repo/contracts/http/common";
import { practiceSet, toPositionCard as catalogCard, toPositionDetail as catalogDetail } from "@/lib/catalog/positions";
import { getPositionForPlay as catalogPositionForPlay } from "@/lib/data/catalog/positions-play";
import { positionsBySlug, positionsVolume } from "@/lib/data/catalog/volumes";
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import type { PositionCard, PositionDetail, PracticePositions } from "./legend-play";
import { metaFromDetail } from "./legend-meta";
import {
  POSITION_SLUG,
  PRACTICE_LIMIT,
  readPosition,
  readPositionForPlay,
  readPracticePositions,
  type PositionForPlay,
} from "./legend-source.read";

export {
  SPOILER_KEYS,
  fenKey,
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

/** The catalogue tag (phase-08 plan §8.11), shared with P8's volumes: P8's writers purge it. */
export const POSITIONS_TAG = "positions";
export const positionTag = (slug: string): string => `position:${slug}`;
/**
 * The pre-P8 reader's entries: the legacy admin position routes do not call revalidateTag, so they also expire after
 * 10 minutes. P8's own volumes drop time-based revalidation (D8-17) because its writers purge.
 */
const REVALIDATE_SEC = 600;
const KEY = "p9-legend-source-v1";

/** The pre-P8 Legend list (referenceId slugs): the hub with `learn-v3` off. */
export const practicePositions = cache(
  (): Promise<PracticePositions> =>
    unstable_cache(() => readPracticePositions(rawDb(prisma)), [KEY, "practice"], {
      tags: [POSITIONS_TAG],
      revalidate: REVALIDATE_SEC,
    })(),
);

/** The pre-P8 reader serves `slug` (a referenceId: a cuid); anything else is a Phase 8 catalogue slug. */
const isRef = (slug: string): boolean => Ref.safeParse(slug).success;

/** The pre-P8 reader's detail of a referenceId (cached), or null. */
const legacyPosition = (slug: string): Promise<PositionDetail | null> =>
  unstable_cache(() => readPosition(rawDb(prisma), slug), [KEY, "detail", slug], {
    tags: [POSITIONS_TAG, positionTag(slug)],
    revalidate: REVALIDATE_SEC,
  })();

const legacyPositionForPlay = (slug: string): Promise<PositionForPlay | null> =>
  unstable_cache(() => readPositionForPlay(rawDb(prisma), slug), [KEY, "play", slug], {
    tags: [POSITIONS_TAG, positionTag(slug)],
    revalidate: REVALIDATE_SEC,
  })();

/** A verified, available Phase 8 catalogue position's public detail (P8's positions volume), or null. */
async function catalogPosition(slug: string, now: Date): Promise<PositionDetail | null> {
  const row = (await positionsBySlug()).get(slug);
  return row && row.verified && available(row, now) ? catalogDetail(row) : null;
}

/** A position's public detail (either slug space), or null. */
export const getPosition = cache(async (slug: string): Promise<PositionDetail | null> => {
  if (!POSITION_SLUG.test(slug)) return null;
  if (isRef(slug)) {
    const legacy = await legacyPosition(slug);
    if (legacy) return legacy;
  }
  return catalogPosition(slug, new Date());
});

/**
 * The server-only play DTO (either slug space): never pass it to a client component or a response body as is (it
 * holds the legend's move). Null when unknown, inactive, unverified (P8), not yet available (P8) or not playable. A P8
 * slug reads P8's `getPositionForPlay` (the verified legend move) and its public detail; the game meta is
 * `metaFromDetail` of that detail (the mapping legend-source.int.test.ts proves equal to P2's `metaForPosition`).
 */
export const getPositionForPlay = cache(async (slug: string): Promise<PositionForPlay | null> => {
  if (!POSITION_SLUG.test(slug)) return null;
  if (isRef(slug)) {
    const legacy = await legacyPositionForPlay(slug);
    if (legacy) return legacy;
  }
  const now = new Date();
  const [play, detail] = await Promise.all([catalogPositionForPlay(slug, { now }), catalogPosition(slug, now)]);
  if (!play || !detail) return null;
  return {
    ...detail,
    positionId: play.id,
    legendMoveUci: play.legendMoveUci,
    legendMoveSan: play.legendMoveSan,
    legendMateMove: play.legendMateMove,
    meta: metaFromDetail(detail),
  };
});

/** Only the public card keys (a catalogue card may carry more). */
const cardOf = (p: PositionCard): PositionCard => ({
  slug: p.slug,
  white: p.white,
  black: p.black,
  event: p.event,
  year: p.year,
  fen: p.fen,
  sideToMove: p.sideToMove,
  heroSide: p.heroSide,
  themes: p.themes,
  blurb: p.blurb,
  tc: p.tc,
  label: p.label,
  availableFrom: p.availableFrom,
});

/** Phase 8's legend-practice set (D8-2: active, verified, `practiceOrder`), available now, in practice order, ≤ 50. */
export async function catalogPractice(now: Date): Promise<PracticePositions> {
  const volume = await positionsVolume();
  const items = practiceSet(volume.data)
    .filter((row) => available(row, now))
    .slice(0, PRACTICE_LIMIT)
    .map((row) => cardOf(catalogCard(row)));
  return { items, nextCursor: null };
}

/**
 * The Play hub's Legend list and where its CTA goes: with `learn-v3` on, Phase 8's verified practice set by P8 slug
 * and P8's practice route (`practice: true`); off, the pre-P8 list by referenceId and a bot game from the position.
 */
export async function hubPractice(learnV3: boolean, now: Date): Promise<PracticePositions & { practice: boolean }> {
  const list = learnV3 ? await catalogPractice(now) : await practicePositions();
  return { ...list, practice: learnV3 };
}

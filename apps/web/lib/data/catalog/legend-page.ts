// One legend's page (phase-08 plan §5.3 S6): the legend, its published lessons and its playable positions, composed in
// memory from the cached catalogue volumes (0 statements once they are warm). Read by `/legends/<slug>` and, as
// `LegendDetail`, by GET /api/catalog/legends/{slug} (native N1). Server only.
import "server-only";
import { cache } from "react";
import type { LegendCard, LegendDetail, LegendLesson, PositionCard } from "@repo/contracts/http/catalog";
import { articlesForLegend } from "@/lib/blog-related";
import { isVisibleLegend, legendMinPositions, shortNameOf, toLegendCard, type LegendVolumeRow } from "@/lib/catalog/legends";
import { legendPositions, toPositionCard } from "@/lib/catalog/positions";
import { lessonSubLine, positionRowTitle } from "@/lib/catalog/titles";
import { getLessonPayload } from "./lessons";
import { legendsVolume, lessonsIndexVolume, positionsVolume, type LessonIndexRow } from "./volumes";

export type FamousGame = LegendLesson;
export type PlayRow = { position: PositionCard; title: string };

export type LegendPageData = {
  row: LegendVolumeRow;
  card: LegendCard;
  /** Published lessons of the legend, in `legendOrder` (S6 "Famous games"). */
  lessons: FamousGame[];
  /** The legend's playable positions (hero side), in practice order. */
  positions: PlayRow[];
};

/** The legend's published lessons from the lessons index, in `legendOrder`. */
function lessonsOf(index: readonly LessonIndexRow[], legendSlug: string): LessonIndexRow[] {
  return index.filter((l) => l.legendSlug === legendSlug).sort((a, b) => a.legendOrder - b.legendOrder || (a.slug < b.slug ? -1 : 1));
}

/** S6: a visible legend by slug, composed from the legends, lessons and positions volumes; null when hidden/unknown. */
export const getLegendPage = cache(async (slug: string): Promise<LegendPageData | null> => {
  const [legends, lessons, positions] = await Promise.all([legendsVolume(), lessonsIndexVolume(), positionsVolume()]);
  const row = legends.data.find((r) => r.slug === slug);
  if (!row || !isVisibleLegend(row, legendMinPositions())) return null;
  const famous = await Promise.all(
    lessonsOf(lessons.data, slug).map(async (l): Promise<FamousGame | null> => {
      const payload = await getLessonPayload(l.slug);
      if (!payload) return null;
      return {
        slug: l.slug,
        title: l.title,
        sub: lessonSubLine({ whiteName: l.whiteName, blackName: l.blackName, event: payload.event, year: l.year }),
        fen: payload.startFen,
        orient: payload.orient,
      };
    }),
  );
  return {
    row,
    card: toLegendCard(row, process.env.NEXT_PUBLIC_MEDIA_URL),
    lessons: famous.filter((f): f is FamousGame => f !== null),
    positions: legendPositions(positions.data, slug).map((p) => ({ position: toPositionCard(p), title: positionRowTitle(p, row.name) })),
  };
});

/** Native N1: the page's data as the public DTO. */
export function toLegendDetail({ row, card, lessons, positions }: LegendPageData): LegendDetail {
  return {
    card,
    short: shortNameOf(row.name),
    birthPlace: row.birthPlace,
    bio: row.bio ?? row.shortDescription,
    themes: row.themes,
    lessons,
    positions,
    articles: [...articlesForLegend(row.slug)],
  };
}

// The published lessons as list rows (native N2): the learning path (phase-08 plan S12, "Start with these five games")
// and every lesson by legend. Pure over the cached volumes; read by `/learn/legends` and GET /api/catalog/lessons.
import type { LegendCard, LessonBrief, LessonsData } from "@repo/contracts/http/catalog";
import { pathLessons } from "@/lib/catalog/titles";
import { lessonMinutes } from "@/lib/learn/minutes";
import type { LessonIndexRow } from "./volumes";

type LegendRow = Pick<LegendCard, "slug" | "initials">;

function toLessonBrief(l: LessonIndexRow, initials: ReadonlyMap<string, string>): LessonBrief {
  return {
    slug: l.slug,
    title: l.title,
    idea: l.idea,
    legendSlug: l.legendSlug,
    legendName: l.legendName,
    legendShort: l.legendShort,
    year: l.year,
    initials: initials.get(l.legendSlug) ?? l.legendShort.slice(0, 2).toUpperCase(),
    minutes: lessonMinutes(l.durationSec),
  };
}

/**
 * `legends` are the visible legends in the catalogue's display order: lessons are grouped in that order, then by the
 * legend's own `legendOrder`; the lessons of a legend the catalogue does not list come last.
 */
export function lessonsDataOf(lessons: readonly LessonIndexRow[], legends: readonly LegendRow[]): LessonsData {
  const initials = new Map(legends.map((c) => [c.slug, c.initials]));
  const rank = new Map(legends.map((c, i) => [c.slug, i]));
  const rankOf = (l: LessonIndexRow) => rank.get(l.legendSlug) ?? legends.length;
  const order = (a: LessonIndexRow, b: LessonIndexRow) =>
    rankOf(a) - rankOf(b) || a.legendSlug.localeCompare(b.legendSlug, "en") || a.legendOrder - b.legendOrder || (a.slug < b.slug ? -1 : 1);
  return {
    path: pathLessons(lessons).map((l) => toLessonBrief(l, initials)),
    lessons: [...lessons].sort(order).map((l) => toLessonBrief(l, initials)),
  };
}

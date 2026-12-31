// The models of the hub's two Learn rows (phase-08 plan §4 S13 L1, L5). Pure, for LegendLessonsRow, OpeningLinesRow
// and their unit test.
import type { TrainToday } from "@repo/contracts/http/train";

/** L1: "Morphy 2 of 5 · Tal 0 of 4" and the target: the first listed legend's next lesson, else the catalogue. */
export function legendLessonsModel(lessons: NonNullable<TrainToday["lessons"]>): { sub: string; href: string } {
  const next = lessons.find((l) => l.nextSlug !== null)?.nextSlug ?? null;
  return {
    sub: lessons.map((l) => `${l.legendShort} ${l.done} of ${l.total}`).join(" · "),
    href: next ? `/learn/lessons/${next}?from=train` : "/legends",
  };
}

export type OpeningLinesModel = { kind: "start"; sub: string } | { kind: "link"; sub: string; href: string };

/**
 * L5 (D8-10): hidden (null) without the field or an opening card; "3 due" starts an `openings` session; nothing due
 * reads "Next due Tomorrow 08:00" and opens the openings guide to add lines.
 */
export function openingLinesModel(lines: TrainToday["openingLines"]): OpeningLinesModel | null {
  if (!lines || lines.total < 1) return null;
  if (lines.due > 0) return { kind: "start", sub: `${lines.due} due` };
  return { kind: "link", sub: lines.nextDueLabel ? `Next due ${lines.nextDueLabel}` : `${lines.total} ${lines.total === 1 ? "line" : "lines"} saved`, href: "/learn/openings" };
}

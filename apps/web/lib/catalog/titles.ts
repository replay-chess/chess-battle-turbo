// Titles and lines of the catalogue rows (phase-08 plan S1, S6, S12): the rules the public pages and the catalogue API
// share (`/legends/<slug>` and GET /api/catalog/legends/{slug}; `/learn/legends` and GET /api/catalog/lessons). Pure and
// client-safe (type imports only).
import type { PositionCard } from "@repo/contracts/http/catalog";

/** The last name token: "Garry Kasparov" → "Kasparov"; "D. Byrne" → "Byrne". */
export function shortName(full: string): string {
  const tokens = full.trim().split(/\s+/).filter(Boolean);
  return tokens[tokens.length - 1] ?? full;
}

/** The full-move number of a FEN (field 6), 1 when absent. */
export function moveNumberOf(fen: string): number {
  const n = Number(fen.trim().split(/\s+/)[5]);
  return Number.isInteger(n) && n >= 1 ? n : 1;
}

/**
 * S6 "Positions to play" row title: "vs Anderssen, move 14" — the opponent from the position's title when the title
 * reads "<Legend> vs <Opponent>" (or the reverse), else from the opponent's name; then the move number.
 */
export function positionRowTitle(
  p: Pick<PositionCard, "white" | "black" | "heroSide" | "fen"> & { title: string | null },
  legendName: string,
): string {
  const legend = shortName(legendName).toLowerCase();
  let opponent: string | null = null;
  const parts = p.title?.split(/\s+vs\.?\s+/i) ?? [];
  if (parts.length === 2) {
    const [a, b] = parts.map((s) => s.trim());
    if (a && b && shortName(a).toLowerCase() === legend) opponent = b;
    else if (a && b && shortName(b).toLowerCase() === legend) opponent = a;
  }
  if (!opponent) opponent = shortName(p.heroSide === "w" ? p.black : p.white);
  return `vs ${opponent}, move ${moveNumberOf(p.fen)}`.slice(0, 80);
}

/** S6 famous game line: "Morphy vs Duke Karl of Brunswick and Count Isouard · Paris Opera 1858". */
export function lessonSubLine(l: { whiteName: string; blackName: string; event: string | null; year: number | null }): string {
  const who = `${shortName(l.whiteName)} vs ${l.blackName.trim()}`;
  const event = l.event?.trim() ?? "";
  const when = l.year && !event.includes(String(l.year)) ? `${event ? `${event} ` : ""}${l.year}` : event;
  return when ? `${who} · ${when}` : who;
}

export type PathLesson = {
  slug: string;
  title: string;
  idea: string;
  legendSlug: string;
  legendName: string;
  legendShort: string;
  year: number;
  pathOrder: number | null;
};

/** S12 "Start with these five games": published lessons on the learning path, in `pathOrder`, at most five. */
export function pathLessons<T extends Pick<PathLesson, "pathOrder" | "slug">>(lessons: readonly T[]): T[] {
  return lessons
    .filter((l) => l.pathOrder !== null)
    .sort((a, b) => (a.pathOrder ?? 0) - (b.pathOrder ?? 0) || (a.slug < b.slug ? -1 : 1))
    .slice(0, 5);
}

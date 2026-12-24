// Legend positions (phase-08 plan §5.3 S1/S2, §7.2 CAT-4/CAT-5, §8.3). Pure: positions-volume rows → the public DTOs,
// the practice set and "Next position" (wrappers over GC's practice-set module), and the CAT-5 collections.
//
// SPOILER RULE (§11): a volume row has no `legendMove*`, no `legendMateMove` and no `pgn`; nothing here can add them.
// Client-safe (type imports and GC's pure module only).
import {
  available,
  legendSet,
  nextInSet as gcNextInSet,
  practiceSet as gcPracticeSet,
  upcomingHint,
  type PracticeItem,
} from "@repo/game-core/legend/practice-set";
import type { PositionCard, PositionCollection, PositionDetail, PositionLegendRef } from "@repo/contracts/http/catalog";
import { articlesForPosition } from "@/lib/blog-related";
import { foldText } from "./openings";

/** One positions-volume row (active positions with a slug; built once per content version). */
export type PositionVolumeRow = {
  /** `chess_positions.id` as a string (the practice-set tie-break; never on the wire). */
  id: string;
  ref: string;
  slug: string;
  white: string;
  black: string;
  event: string | null;
  year: number | null;
  /** ISO date of the game, or null. */
  eventDate: string | null;
  fen: string;
  sideToMove: "w" | "b";
  heroSide: "w" | "b";
  themes: string[];
  blurb: string | null;
  tc: { initialSeconds: number; incrementSeconds: number };
  availableFrom: string | null;
  title: string | null;
  round: string | null;
  ecoCode: string | null;
  openingName: string | null;
  whiteLegend: PositionLegendRef | null;
  blackLegend: PositionLegendRef | null;
  prefixSans: string;
  startPly: number;
  hasExplanation: boolean;
  practiceOrder: number | null;
  verified: boolean;
  featured: boolean;
  createdAt: string;
};

const SIDE_NAME = { w: "White", b: "Black" } as const;

function shortName(full: string): string {
  const tokens = full.trim().split(/\s+/).filter(Boolean);
  return tokens[tokens.length - 1] ?? full;
}

/** a11y: "Kasparov vs Topalov, Wijk aan Zee 1999. White to move." */
export function positionLabel(row: Pick<PositionVolumeRow, "white" | "black" | "event" | "year" | "sideToMove">): string {
  const who = `${shortName(row.white)} vs ${shortName(row.black)}`;
  const event = row.event?.trim() ?? "";
  const when = row.year && !event.includes(String(row.year)) ? `${event ? `${event} ` : ""}${row.year}` : event;
  return `${who}${when ? `, ${when}` : ""}. ${SIDE_NAME[row.sideToMove]} to move.`.slice(0, 160);
}

/** The row's heading: the position's `title` ("Kasparov vs Topalov"), else "{white} vs {black}" (≤ 80). */
export function positionTitle(row: Pick<PositionVolumeRow, "title" | "white" | "black">): string {
  return (row.title?.trim() || `${row.white} vs ${row.black}`).slice(0, 80);
}

export function toPositionCard(row: PositionVolumeRow): PositionCard {
  return {
    slug: row.slug,
    title: positionTitle(row),
    white: row.white.slice(0, 80),
    black: row.black.slice(0, 80),
    event: row.event ? row.event.slice(0, 120) : null,
    year: row.year,
    fen: row.fen,
    sideToMove: row.sideToMove,
    heroSide: row.heroSide,
    themes: row.themes.filter((t) => /^[a-z][a-zA-Z]{2,30}$/.test(t)).slice(0, 8),
    blurb: row.blurb,
    tc: row.tc,
    label: positionLabel(row),
    availableFrom: row.availableFrom,
  };
}

export function toPositionDetail(row: PositionVolumeRow): PositionDetail {
  return {
    ...toPositionCard(row),
    title: row.title,
    round: row.round,
    ecoCode: row.ecoCode,
    openingName: row.openingName,
    legendRefs: { white: row.whiteLegend, black: row.blackLegend },
    prefixSans: row.prefixSans,
    startPly: row.startPly,
    hasExplanation: row.hasExplanation,
    articles: [...articlesForPosition(row.slug)],
  };
}

/** The legend on the hero side, or null. */
export function heroLegendOf(row: Pick<PositionVolumeRow, "heroSide" | "whiteLegend" | "blackLegend">): PositionLegendRef | null {
  return row.heroSide === "w" ? row.whiteLegend : row.blackLegend;
}

function practiceItem(row: PositionVolumeRow): PositionVolumeRow & PracticeItem {
  const hero = heroLegendOf(row);
  return { ...row, isActive: true, heroLegendSlug: hero?.slug ?? null, heroLegendName: hero ? shortName(hero.name) : null };
}

/** S1 / CAT-5 `legend-practice`: the one practice set (active, verified, `practiceOrder`), every item. */
export function practiceSet(rows: readonly PositionVolumeRow[]): PositionVolumeRow[] {
  return gcPracticeSet(rows.map(practiceItem));
}

/** "Next position" (§8.3): the next available item after `slug`, wrapping; a legend-detail position uses its legend's set. */
export function nextInSet(rows: readonly PositionVolumeRow[], slug: string, now: Date): PositionVolumeRow | null {
  return gcNextInSet(rows.map(practiceItem), slug, now);
}

/** A legend's own playable positions (hero side; practiceOrder NULLS LAST, eventDate, id). */
export function legendPositions(rows: readonly PositionVolumeRow[], legendSlug: string): PositionVolumeRow[] {
  return legendSet(rows.map(practiceItem), legendSlug);
}

/** Positions shown as public detail pages: active (the volume holds only those) and verified. */
export function isPublicPosition(row: PositionVolumeRow): boolean {
  return row.verified;
}

export type CollectionResult = {
  items: PositionVolumeRow[];
  themes: { key: string; count: number }[];
  hint: string | null;
  /** True when an item of the collection is hidden because its `availableFrom` is still in the future. */
  hasUpcoming: boolean;
};

/**
 * CAT-5: the rows of a collection at `now` (future `availableFrom` excluded, D8-17), the theme counts (over the
 * collection, before the theme filter), `meta.hint`, then the `theme` and `q` filters. `legend:<slug>` uses that
 * legend's set; `featured` is the featured verified positions, newest first. Returns null for an unknown legend.
 */
export function positionsForCollection(
  rows: readonly PositionVolumeRow[],
  collection: PositionCollection,
  opts: { now: Date; theme?: string; q?: string; knownLegendSlugs: ReadonlySet<string> },
): CollectionResult | null {
  let base: PositionVolumeRow[];
  if (collection === "legend-practice") base = practiceSet(rows);
  else if (collection === "featured") {
    base = rows.filter((r) => r.verified && r.featured).sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0));
  } else {
    const slug = collection.slice("legend:".length);
    if (!opts.knownLegendSlugs.has(slug)) return null;
    base = legendPositions(rows, slug);
  }
  const hint = upcomingHint(base.map(practiceItem), opts.now);
  const live = base.filter((r) => available(r, opts.now));
  const counts = new Map<string, number>();
  for (const r of live) for (const t of new Set(r.themes)) counts.set(t, (counts.get(t) ?? 0) + 1);
  const themes = [...counts.entries()]
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => b.count - a.count || (a.key < b.key ? -1 : 1));
  let items = opts.theme ? live.filter((r) => r.themes.includes(opts.theme!)) : live;
  if (opts.q) {
    const tokens = foldText(opts.q).split(" ").filter(Boolean);
    items = items.filter((r) => {
      const hay = foldText([r.white, r.black, r.event ?? "", r.title ?? "", r.openingName ?? "", String(r.year ?? "")].join(" "));
      return tokens.every((t) => hay.includes(t));
    });
  }
  return { items, themes, hint, hasUpcoming: live.length < base.length };
}

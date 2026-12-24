// Server loaders of the public legend pages (phase-08 plan §5.3 S1, S2, S5, S6, S12). Each one composes its page in
// memory from the cached catalogue volumes (WEB/lib/data/catalog/volumes.ts): 0 statements once they are warm, never a
// per-view Neon read (D8-6). No `headers()`, no `cookies()`, no session: the pages stay static (D8-17, AP-14).
import "server-only";
import { cache } from "react";
import type { LegendCard, LessonBrief, PositionCard, PositionDetail } from "@repo/contracts/http/catalog";
import { isCuid } from "@/lib/catalog/slug";
import { legendCards, legendMinPositions, type LegendVolumeRow } from "@/lib/catalog/legends";
import { heroLegendOf, isPublicPosition, positionTitle, practiceSet, toPositionCard, toPositionDetail } from "@/lib/catalog/positions";
import { lessonsDataOf } from "@/lib/data/catalog/lesson-list";
import { lessonsIndexVolume, legendsVolume, positionsBySlug, positionsVolume } from "@/lib/data/catalog/volumes";
import { fallBackAtBuild } from "./catalogue-view";

const mediaUrl = () => process.env.NEXT_PUBLIC_MEDIA_URL;

/** Reads `read()`; at build time on a database without catalogue tables (CI's verify job), `fallback` instead. */
export async function buildSafe<T>(read: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await read();
  } catch (err) {
    if (fallBackAtBuild(err)) return fallback;
    throw err;
  }
}

// ── S5 legends catalogue ─────────────────────────────────────────────────────────────────────────────────────────

export type LegendsPageData = { cards: LegendCard[]; minPositions: number };

/** The visible legends (D8-15) as cards, in display order (≤ 60). */
export const getLegendsPage = cache(async (): Promise<LegendsPageData> => {
  const minPositions = legendMinPositions();
  const rows = await buildSafe(async () => (await legendsVolume()).data, [] as LegendVolumeRow[]);
  return { cards: legendCards(rows, { minPositions, mediaUrl: mediaUrl() }), minPositions };
});

// ── S1 positions catalogue / S2 position detail ──────────────────────────────────────────────────────────────────

export type PositionsPageData = {
  items: PositionCard[];
  /** The rows' display titles ("Kasparov vs Topalov", the position's `title`; "{white} vs {black}" without one). */
  titles: Record<string, string>;
  v: string | null;
};

/** S1: the practice set, every item (future `availableFrom` items included and marked by the island, D8-17). */
export const getPositionsPage = cache(async (): Promise<PositionsPageData> => {
  const entry = await buildSafe(() => positionsVolume(), null);
  if (!entry) return { items: [], titles: {}, v: null };
  const set = practiceSet(entry.data);
  return {
    items: set.map(toPositionCard),
    titles: Object.fromEntries(set.map((r) => [r.slug, positionTitle(r)])),
    v: entry.v,
  };
});

export type PositionPageData = {
  detail: PositionDetail;
  /** The hero side's legend (About This Game; the living-legend copy), or null. */
  hero: { slug: string; name: string; living: boolean } | null;
  /** The positions volume version (the OG image's cache key). */
  v: string;
};

/** S2: a public (active, verified) position by slug, or null. */
export const getPositionPage = cache(async (slug: string): Promise<PositionPageData | null> => {
  const entry = await positionsVolume();
  const row = (await positionsBySlug()).get(slug);
  if (!row || !isPublicPosition(row)) return null;
  const hero = heroLegendOf(row);
  return { detail: toPositionDetail(row), hero: hero ? { slug: hero.slug, name: hero.name, living: hero.living } : null, v: entry.v };
});

/** S2 `generateStaticParams`: the practice set + the featured verified positions (≤ 60). */
export async function positionStaticSlugs(): Promise<string[]> {
  const rows = await buildSafe(async () => (await positionsVolume()).data, []);
  const slugs = new Set(practiceSet(rows).map((r) => r.slug));
  for (const r of rows) if (r.verified && r.featured) slugs.add(r.slug);
  return [...slugs].slice(0, 60);
}

/** A cuid `[slug]` param of S2: the slug of the active position with that `referenceId`, or null. */
export async function positionSlugForRef(ref: string): Promise<string | null> {
  if (!isCuid(ref)) return null;
  const row = (await positionsVolume()).data.find((r) => r.ref === ref);
  return row && isPublicPosition(row) ? row.slug : null;
}

/** The first practice position (the dimmed board of the S2 not-found page), or null. */
export async function firstPracticePosition(): Promise<PositionCard | null> {
  const rows = await buildSafe(async () => (await positionsVolume()).data, []);
  const first = practiceSet(rows)[0];
  return first ? toPositionCard(first) : null;
}

// ── S6 legend detail (the loader is shared with GET /api/catalog/legends/{slug}) ─────────────────────────────────

export { getLegendPage, type FamousGame, type LegendPageData, type PlayRow } from "@/lib/data/catalog/legend-page";

/** S6 `generateStaticParams`: every visible legend (≤ 60). */
export async function legendStaticSlugs(): Promise<string[]> {
  return (await getLegendsPage()).cards.map((c) => c.slug);
}

/** A cuid `[slug]` param of S6: the slug of the visible legend with that `referenceId`, or null. */
export async function legendSlugForRef(ref: string): Promise<string | null> {
  if (!isCuid(ref)) return null;
  const { cards } = await getLegendsPage();
  return cards.find((c) => c.ref === ref)?.slug ?? null;
}

// ── S12 guide ────────────────────────────────────────────────────────────────────────────────────────────────────

export type GuidePageData = { cards: LegendCard[]; path: LessonBrief[] };

/** S12: the visible legends (era names) and the learning path (published lessons with a `pathOrder`, ≤ 5). */
export const getGuidePage = cache(async (): Promise<GuidePageData> => {
  const [{ cards }, lessons] = await Promise.all([getLegendsPage(), buildSafe(async () => (await lessonsIndexVolume()).data, [])]);
  return { cards, path: lessonsDataOf(lessons, cards).path };
});

// The public catalogue as Phase 11 reads it (phase-11 plan §2.3 P8 row, §6.3, §7.3 A1/A2, §8.3, §8.10, §9.3-§9.4 L3):
// P8's tagged loader NAMES and DTO shapes, implemented on TODAY's tables (legends, chess_positions, openings), so the
// public search (WP-D) and the return targets (WP-C) are real now and need no change when P8 lands.
//
//   getLegendCards()            visible legends as cards                     (legendsVolume + positionsVolume)
//   getLegendDetail(slug)       one visible legend + its positions, or null  (in memory over the same volumes)
//   listPracticePositions()     the practice set: featured legend positions  (positionsVolume, ≤ 30)
//   getPosition(slug)           one active position, no spoilers, or null    (positionsVolume)
//   searchOpenings(q, family?)  P8 §8.9 scoring over the opening volumes     (openingsVolume(a..e), ≤ 48)
//   getOpeningDetail(slug)      one active opening with its plies, or null   (openingSlugIndex + openingsVolume)
//
// Caching (P8 §8.10-§8.11): every volume is ONE statement on a Data Cache miss and 0 on a hit, through route()'s data
// cache seam (lib/api/context.ts cachedData → unstable_cache), with P8's tag names: `legends`, `positions`, `lessons`,
// `openings`, `openings:<letter>`. The loaders compose the volumes in memory. Until P8 adds revalidateTag() to the admin
// writes, entries also expire after a day (CATALOG_REVALIDATE_SEC); P8's loaders use tags only (D8-17).
//
// Slugs: P8's M8 `slug` column when the row has one (assignSlugs); otherwise derived with P8 §8.1's rules (legends:
// slugify(name); positions: slugify("<white> <black> <year>"); openings: the shortest line of a name owns
// slugify(name), the others get "-<eco>"; collisions "-2", "-3" in id order). Every loader that takes a slug also
// accepts the row's referenceId (today's URLs: /legends/<ref>, /position/<ref>, /openings/<ref>), and every DTO carries
// `ref`; `catalogHref` builds today's URLs.
//
// Spoilers: no DTO carries a PGN, the legend's next move or anything after the position (P8 §7.1); a position's
// `prefixSans` is the moves that LED to it.
//
// CROSS-PHASE ADAPTER (interface check 2, build plan WP0-DATA): when P8 merges, this file's body becomes re-exports of
// P8's loaders from `@/lib/data/catalog` (names per P8's hand-back) and `catalogHref` switches to P8's slug URLs; the
// callers do not change. The int test (p11-catalog-source.int.test.ts) is the contract both must keep.
import "server-only";
import { Chess } from "chess.js";
import { Prisma } from "@repo/db";
import { cachedData } from "@/lib/api/context";
// rawDb(): every web caller of a Prisma.Sql goes through it (a foreign Sql loses its getters in Prisma's arg clone;
// INTEGRATE-2: the lazily compiled return-target chunk failed with "Argument `query` is missing" under next dev).
import { rawDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";
import {
  classifyOpeningQ,
  colorOf,
  eraKeyOf,
  formatLine,
  initialsOf,
  isLiving,
  moveLabel,
  normaliseCatalogQ,
  prefixToPosition,
  sansOf,
  scoreOpening,
  assignSlugs,
  slugify,
  yearsOf,
  type Color,
  type EraKey,
} from "./p11-catalog-rules";

export type { Color, EraKey };

// ── DTOs (P8 §7.1 shapes; `ref` added for today's URLs) ─────────────────────────────────────────────────────────────

export type Letter = "a" | "b" | "c" | "d" | "e";

export type LegendRef = { slug: string; name: string; living: boolean };

/**
 * `ref` (the row's referenceId) exists only while the adapter serves today's URLs: pass the whole DTO to catalogHref()
 * and never store or print `ref`; P8's DTOs do not have it.
 */
export type LegendCard = {
  slug: string;
  ref: string;
  name: string;
  initials: string;
  /** "1837–1884" | "born 1963" | "" */
  years: string;
  living: boolean;
  eraKey: EraKey | null;
  style: string | null;
  portrait: { url96: string; url256: string; credit: string } | null;
  positionsCount: number;
  lessonsCount: number;
  /** The legend's first playable position (P9's hub, "Play as …"). */
  playSlug: string | null;
};

export type LegendDetail = LegendCard & { bio: string | null; positions: PositionCard[] };

export type PositionCard = {
  slug: string;
  ref: string;
  white: string;
  black: string;
  event: string | null;
  year: number | null;
  fen: string;
  sideToMove: Color;
  heroSide: Color;
  themes: string[];
  blurb: string | null;
  /** a11y: "Kasparov vs Topalov, Wijk aan Zee 1999. White to move." */
  label: string;
  availableFrom: string | null;
};

export type PositionDetail = PositionCard & {
  title: string | null;
  round: string | null;
  ecoCode: string | null;
  openingName: string | null;
  legendRefs: { white: LegendRef | null; black: LegendRef | null };
  /** The SAN moves that led to the position, space-separated (AP-16: one string). */
  prefixSans: string;
  startPly: number;
  hasExplanation: boolean;
};

export type OpeningCard = {
  slug: string;
  ref: string;
  eco: string;
  name: string;
  /** "1.e4 e5 2.Nf3 Nc6 3.Bc4" (first 8 plies) */
  line: string;
  /** FEN field 1, for a MiniBoard */
  placement: string;
  sideToMove: Color;
};

export type OpeningDetail = {
  slug: string;
  ref: string;
  eco: string;
  name: string;
  family: Letter;
  fen: string;
  plies: { san: string[]; uci: string[]; fens: string[] };
  ideas: (string | null)[];
  userColor: Color;
  explanationUrl: string | null;
};

// ── Constants ────────────────────────────────────────────────────────────────────────────────────────────────────

/** P8 §8.11 tag names. */
export const CATALOG_TAGS = {
  legends: "legends",
  positions: "positions",
  lessons: "lessons",
  openings: "openings",
  openingsLetter: (letter: Letter) => `openings:${letter}`,
} as const;

/** Safety net while nothing calls revalidateTag on today's admin writes (P8 adds it, then tags only). */
export const CATALOG_REVALIDATE_SEC = 86_400;
export const LETTERS: readonly Letter[] = ["a", "b", "c", "d", "e"];
export const PRACTICE_SET_MAX = 30;
export const OPENING_SEARCH_MAX = 48;
const PREFIX_SANS_MAX = 2400;
// v2: the volumes carry P8's stored slugs (assignSlugs); the Data Cache outlives deploys, so v1 entries must not be read.
const KEY = "p11-catalog-v2";

/** Today's URLs for a catalogue row (P8 swaps these to its slug routes). */
export const catalogHref = {
  legend: (l: { ref: string }) => `/legends/${l.ref}`,
  position: (p: { ref: string }) => `/position/${p.ref}`,
  opening: (o: { ref: string }) => `/openings/${o.ref}`,
} as const;

// ── Volumes (one statement each on a Data Cache miss) ─────────────────────────────────────────────────────────────

type LegendVolumeRow = {
  ref: string;
  slug: string;
  name: string;
  era: string;
  birthYear: number | null;
  deathYear: number | null;
  style: string | null;
  bio: string | null;
  visible: boolean;
  positionsCount: number;
};

type PositionVolumeRow = PositionDetail & { featured: boolean; whiteLegendRef: string | null; blackLegendRef: string | null };

type LegendSqlRow = {
  ref: string;
  name: string;
  era: string;
  birthYear: number | null;
  deathYear: number | null;
  style: string | null;
  bio: string | null;
  visible: boolean;
  positionsCount: number;
  slug: string | null;
};

/** Every active legend (slugs are assigned over all of them in id order, so hiding one never renames another). */
async function loadLegendsVolume(): Promise<LegendVolumeRow[]> {
  const rows = await rawDb(prisma).$queryRaw<LegendSqlRow[]>(Prisma.sql`
    SELECT l."referenceId" AS ref, l.name, l.era, l."birthYear", l."deathYear", l."playingStyle" AS style,
           l."shortDescription" AS bio, l."isVisible" AS visible, l.slug,
           (SELECT count(*)::int FROM chess_positions p
             WHERE p."isActive" AND (p."whitePlayerId" = l.id OR p."blackPlayerId" = l.id)) AS "positionsCount"
      FROM legends l
     WHERE l."isActive"
     ORDER BY l.id`);
  const slugs = assignSlugs(rows, (r) => r.slug, (r) => slugify(r.name));
  return rows.map((r, i) => ({ ...r, slug: slugs[i]! }));
}

type PositionSqlRow = {
  ref: string;
  active: boolean;
  fen: string;
  sideToMove: string;
  pgn: string | null;
  moveNumber: number | null;
  white: string | null;
  black: string | null;
  event: string | null;
  eventDate: Date | null;
  positionType: string | null;
  context: unknown;
  featured: boolean;
  hasExplanation: boolean;
  whiteLegendRef: string | null;
  blackLegendRef: string | null;
  slug: string | null;
};

const THEME = /^[a-z][a-zA-Z]{2,30}$/;

function sideWord(c: Color): string {
  return c === "w" ? "White" : "Black";
}

function positionLabel(white: string, black: string, event: string | null, year: number | null, side: Color): string {
  const players = white && black ? `${white} vs ${black}` : white || black || "Position";
  const where = [event, year].filter((v) => v !== null && v !== "").join(" ");
  return `${players}${where ? `, ${where}` : ""}. ${sideWord(side)} to move.`.slice(0, 160);
}

/** Every position (slugs over all rows in id order); only active rows are returned. */
async function loadPositionsVolume(): Promise<PositionVolumeRow[]> {
  const rows = await rawDb(prisma).$queryRaw<PositionSqlRow[]>(Prisma.sql`
    SELECT p."referenceId" AS ref, p."isActive" AS active, p.fen, p."sideToMove", p.pgn, p."moveNumber",
           p."whitePlayerName" AS white, p."blackPlayerName" AS black, p."tournamentName" AS event, p."eventDate",
           p."positionType", p."positionContext" AS context, p.featured, (p.explanation IS NOT NULL) AS "hasExplanation",
           wl."referenceId" AS "whiteLegendRef", bl."referenceId" AS "blackLegendRef", p.slug
      FROM chess_positions p
      LEFT JOIN legends wl ON wl.id = p."whitePlayerId"
      LEFT JOIN legends bl ON bl.id = p."blackPlayerId"
     ORDER BY p.id`);
  const slugs = assignSlugs(
    rows,
    (r) => r.slug,
    (r) => {
      const year = r.eventDate ? r.eventDate.getUTCFullYear() : null;
      return slugify([r.white?.trim() ?? "", r.black?.trim() ?? "", year].filter(Boolean).join(" ")) || slugify(r.event ?? "") || slugify(r.ref);
    },
  );
  const out: PositionVolumeRow[] = [];
  for (const [i, r] of rows.entries()) {
    const year = r.eventDate ? r.eventDate.getUTCFullYear() : null;
    const white = r.white?.trim() ?? "";
    const black = r.black?.trim() ?? "";
    const slug = slugs[i]!;
    if (!r.active) continue;
    const side = colorOf(r.sideToMove);
    const prefix = prefixToPosition(r.pgn, r.fen);
    const fullmove = Number(r.fen.split(" ")[5]);
    const startPly = prefix.reached
      ? prefix.sans.length
      : Number.isFinite(fullmove) && fullmove > 0
        ? (fullmove - 1) * 2 + (side === "b" ? 1 : 0)
        : 0;
    const description = (r.context as { description?: unknown } | null)?.description;
    out.push({
      slug,
      ref: r.ref,
      white,
      black,
      event: r.event?.trim() || null,
      year,
      fen: r.fen,
      sideToMove: side,
      heroSide: side,
      themes: r.positionType && THEME.test(r.positionType) ? [r.positionType] : [],
      blurb: typeof description === "string" && description.trim() ? description.trim().slice(0, 280) : null,
      label: positionLabel(white, black, r.event?.trim() || null, year, side),
      availableFrom: null,
      title: null,
      round: null,
      ecoCode: null,
      openingName: null,
      legendRefs: { white: null, black: null },
      prefixSans: prefix.sans.join(" ").slice(0, PREFIX_SANS_MAX),
      startPly,
      hasExplanation: r.hasExplanation,
      featured: r.featured,
      whiteLegendRef: r.whiteLegendRef,
      blackLegendRef: r.blackLegendRef,
    });
  }
  return out;
}

type OpeningIndexEntry = [ref: string, slug: string, letter: Letter, mainline: 0 | 1];

type OpeningSqlRow = {
  ref: string;
  eco: string;
  name: string;
  moveCount: number;
  slug: string | null;
  pgn: string;
  fen: string;
  sideToMove: string;
  hasExplanation: boolean;
};

/** P8 §8.1 opening slugs over every active opening (needs the whole table: the shortest line of a name owns its slug). */
function slugIndexOf(rows: readonly Pick<OpeningSqlRow, "ref" | "eco" | "name" | "moveCount" | "slug">[]): OpeningIndexEntry[] {
  const byName = new Map<string, (typeof rows)[number][]>();
  for (const r of rows) {
    const group = byName.get(r.name);
    if (group) group.push(r);
    else byName.set(r.name, [r]);
  }
  // Mainline = fewest plies, then lowest eco, then lowest id (rows are in id order, so a stable sort keeps it).
  const mainline = new Set<string>();
  for (const group of byName.values()) {
    const owner = [...group].sort((a, b) => a.moveCount - b.moveCount || a.eco.localeCompare(b.eco))[0]!;
    mainline.add(owner.ref);
  }
  // Stored slugs first (assignSlugs); then mainlines claim their base slug, so a variant can never take it.
  const ordered = [...rows.filter((r) => mainline.has(r.ref)), ...rows.filter((r) => !mainline.has(r.ref))];
  const assigned = assignSlugs(ordered, (r) => r.slug, (r) => (mainline.has(r.ref) ? slugify(r.name) : `${slugify(r.name)}-${r.eco.toLowerCase()}`));
  const slugs = new Map(ordered.map((r, i) => [r.ref, assigned[i]!]));
  return rows.map((r) => [r.ref, slugs.get(r.ref)!, r.eco.charAt(0).toLowerCase() as Letter, mainline.has(r.ref) ? 1 : 0]);
}

/** One row of an opening volume (precomputed once per volume build, P8 §8.9). */
type OpeningVolumeRow = OpeningCard & {
  fen: string;
  pgn: string;
  isMainline: boolean;
  nameNorm: string;
  movesNorm: string;
  hasExplanation: boolean;
};

function openingVolumeRow(r: OpeningSqlRow, entry: OpeningIndexEntry): OpeningVolumeRow {
  const sans = sansOf(r.pgn) ?? [];
  return {
    slug: entry[1],
    ref: r.ref,
    eco: r.eco,
    name: r.name,
    line: formatLine(sans),
    placement: r.fen.split(" ")[0] ?? "",
    sideToMove: colorOf(r.sideToMove),
    fen: r.fen,
    pgn: r.pgn,
    isMainline: entry[3] === 1,
    nameNorm: normaliseCatalogQ(r.name),
    movesNorm: sans.join(" ").toLowerCase(),
    hasExplanation: r.hasExplanation,
  };
}

type OpeningsRead = { index: OpeningIndexEntry[]; byLetter: Record<Letter, OpeningVolumeRow[]> };

/**
 * fix-r4 (staging 2026-12-15 finding 5): the slug index and the five letter volumes are filled from ONE statement over
 * the openings table. Each used to run its own statement on a Data Cache miss, and every letter loader read the index
 * again inside its own miss: a cold member search ran the index up to six times plus five letter statements, six full
 * scans of `openings` (473 pages each) queued on the pool (Server-Timing dbn=18, db=18489 on dev). Concurrent misses
 * share the read while it runs and for OPENINGS_READ_SHARE_MS after it (a search reads the index, then the letters),
 * so a tag revalidation still re-reads Postgres on the next request.
 */
const OPENINGS_READ_SHARE_MS = 2_000;
type SharedRead = { read: Promise<OpeningsRead>; settledAt: number | null };
let openingsRead: SharedRead | null = null;

async function queryAllOpenings(): Promise<OpeningsRead> {
  const rows = await rawDb(prisma).$queryRaw<OpeningSqlRow[]>(Prisma.sql`
    SELECT "referenceId" AS ref, eco, name, "moveCount", slug, pgn, fen, "sideToMove", (explanation IS NOT NULL) AS "hasExplanation"
      FROM openings
     WHERE "isActive"
     ORDER BY id`);
  const index = slugIndexOf(rows);
  const byLetter = Object.fromEntries(LETTERS.map((l) => [l, [] as OpeningVolumeRow[]])) as Record<Letter, OpeningVolumeRow[]>;
  // The letter of a row is its index entry's (upper(left(eco, 1)), as the per-letter statement filtered).
  rows.forEach((r, i) => byLetter[index[i]![2]]?.push(openingVolumeRow(r, index[i]!)));
  return { index, byLetter };
}

function readAllOpenings(): Promise<OpeningsRead> {
  const live = openingsRead;
  if (live && (live.settledAt === null || performance.now() - live.settledAt < OPENINGS_READ_SHARE_MS)) return live.read;
  const current: SharedRead = { read: queryAllOpenings(), settledAt: null };
  current.read.then(
    () => (current.settledAt = performance.now()),
    () => {
      if (openingsRead === current) openingsRead = null;
    },
  );
  openingsRead = current;
  return current.read;
}

async function loadOpeningSlugIndex(): Promise<OpeningIndexEntry[]> {
  return (await readAllOpenings()).index;
}

async function loadOpeningsVolume(letter: Letter): Promise<OpeningVolumeRow[]> {
  return (await readAllOpenings()).byLetter[letter];
}

/**
 * Concurrent reads of the same cached entry share one promise (fix-r4): `getLegendCards()` and
 * `listPracticePositions()`, run side by side by every search, each missed the positions volume on a cold cache and each
 * ran its statement.
 */
const inflight = new Map<string, Promise<unknown>>();
function shared<T>(key: string, read: () => Promise<T>): Promise<T> {
  const hit = inflight.get(key) as Promise<T> | undefined;
  if (hit) return hit;
  const p = read().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

/** Test seam: forget the shared openings read (an int test that revalidates a tag within OPENINGS_READ_SHARE_MS). */
export function resetCatalogReadsForTests(): void {
  openingsRead = null;
  inflight.clear();
}

// ── Cached entries (P8 tags) ─────────────────────────────────────────────────────────────────────────────────────

function legendsVolume(): Promise<LegendVolumeRow[]> {
  return shared("legends", () => cachedData(loadLegendsVolume, [KEY, "legends-volume"], {
    tags: [CATALOG_TAGS.legends, CATALOG_TAGS.positions, CATALOG_TAGS.lessons],
    revalidate: CATALOG_REVALIDATE_SEC,
  })());
}

function positionsVolume(): Promise<PositionVolumeRow[]> {
  return shared("positions", () => cachedData(loadPositionsVolume, [KEY, "positions-volume"], {
    tags: [CATALOG_TAGS.positions],
    revalidate: CATALOG_REVALIDATE_SEC,
  })());
}

function openingSlugIndex(): Promise<OpeningIndexEntry[]> {
  return shared("opening-slug-index", () => cachedData(loadOpeningSlugIndex, [KEY, "opening-slug-index"], {
    tags: [CATALOG_TAGS.openings],
    revalidate: CATALOG_REVALIDATE_SEC,
  })());
}

function openingsVolume(letter: Letter): Promise<OpeningVolumeRow[]> {
  return shared(`openings-${letter}`, () => cachedData(() => loadOpeningsVolume(letter), [KEY, "openings-volume", letter], {
    tags: [CATALOG_TAGS.openings, CATALOG_TAGS.openingsLetter(letter)],
    revalidate: CATALOG_REVALIDATE_SEC,
  })());
}

// ── Loaders (P8 names) ───────────────────────────────────────────────────────────────────────────────────────────

function toPositionCard(p: PositionVolumeRow): PositionCard {
  return {
    slug: p.slug,
    ref: p.ref,
    white: p.white,
    black: p.black,
    event: p.event,
    year: p.year,
    fen: p.fen,
    sideToMove: p.sideToMove,
    heroSide: p.heroSide,
    themes: p.themes,
    blurb: p.blurb,
    label: p.label,
    availableFrom: p.availableFrom,
  };
}

function legendRefOf(l: LegendVolumeRow | undefined): LegendRef | null {
  return l && l.visible ? { slug: l.slug, name: l.name, living: isLiving(l.birthYear, l.deathYear) } : null;
}

function toLegendCard(l: LegendVolumeRow, positions: readonly PositionVolumeRow[]): LegendCard {
  const play = positions.find(
    (p) => (p.whiteLegendRef === l.ref && p.heroSide === "w") || (p.blackLegendRef === l.ref && p.heroSide === "b"),
  );
  return {
    slug: l.slug,
    ref: l.ref,
    name: l.name,
    initials: initialsOf(l.name),
    years: yearsOf(l.birthYear, l.deathYear),
    living: isLiving(l.birthYear, l.deathYear),
    eraKey: eraKeyOf(l.era),
    style: l.style ? l.style.slice(0, 16) : null,
    // No portrait licence on today's rows: initials only (P8 §8.2 "anything else → null").
    portrait: null,
    positionsCount: l.positionsCount,
    lessonsCount: 0,
    playSlug: play?.slug ?? null,
  };
}

const ERA_ORDER: Record<EraKey, number> = { romantic: 0, classical: 1, soviet: 2, modern: 3 };

/** Visible legends as cards, in P8's display order (era, then name). */
export async function getLegendCards(): Promise<LegendCard[]> {
  const [legends, positions] = await Promise.all([legendsVolume(), positionsVolume()]);
  return legends
    .filter((l) => l.visible)
    .map((l) => toLegendCard(l, positions))
    .sort((a, b) => (a.eraKey ? ERA_ORDER[a.eraKey] : 9) - (b.eraKey ? ERA_ORDER[b.eraKey] : 9) || a.name.localeCompare(b.name));
}

/** One visible legend (by slug or referenceId) with its active positions, or null. */
export async function getLegendDetail(slugOrRef: string): Promise<LegendDetail | null> {
  const [legends, positions] = await Promise.all([legendsVolume(), positionsVolume()]);
  const legend = legends.find((l) => l.visible && (l.slug === slugOrRef || l.ref === slugOrRef));
  if (!legend) return null;
  const own = positions.filter((p) => p.whiteLegendRef === legend.ref || p.blackLegendRef === legend.ref);
  return { ...toLegendCard(legend, positions), bio: legend.bio, positions: own.map(toPositionCard) };
}

/** The practice set: active, featured positions with a legend on either side (≤ 30, oldest first). */
export async function listPracticePositions(): Promise<PositionCard[]> {
  const positions = await positionsVolume();
  return positions
    .filter((p) => p.featured && (p.whiteLegendRef || p.blackLegendRef))
    .slice(0, PRACTICE_SET_MAX)
    .map(toPositionCard);
}

/**
 * The move that led to a position, "23…Qd6" / "24.Nxe5", from P8's PositionDetail fields (`prefixSans`, `startPly`), so
 * it survives the swap to P8's loaders; null when the stored game does not reach the position.
 */
export function lastMoveLabel(p: Pick<PositionDetail, "prefixSans" | "startPly">): string | null {
  const sans = p.prefixSans.trim() ? p.prefixSans.trim().split(" ") : [];
  if (!sans.length || sans.length !== p.startPly) return null;
  return moveLabel(p.startPly, sans[sans.length - 1]!);
}

/** One active position (by slug or referenceId) without spoilers, or null. */
export async function getPosition(slugOrRef: string): Promise<PositionDetail | null> {
  const [positions, legends] = await Promise.all([positionsVolume(), legendsVolume()]);
  const p = positions.find((row) => row.slug === slugOrRef || row.ref === slugOrRef);
  if (!p) return null;
  const byRef = new Map(legends.map((l) => [l.ref, l]));
  const { featured: _featured, whiteLegendRef, blackLegendRef, ...detail } = p;
  void _featured;
  return {
    ...detail,
    legendRefs: {
      white: whiteLegendRef ? legendRefOf(byRef.get(whiteLegendRef)) : null,
      black: blackLegendRef ? legendRefOf(byRef.get(blackLegendRef)) : null,
    },
  };
}

/** P8 §8.9 search over the opening volumes (all letters, or one family); ≤ 48 cards, best first. */
export async function searchOpenings(q: string, family?: Letter): Promise<OpeningCard[]> {
  const query = classifyOpeningQ(q);
  if ((query.kind === "name" && !query.name) || (query.kind === "moves" && !query.moves)) return [];
  // The index and the letter volumes come from one shared read on a miss (readAllOpenings), so they are read together.
  const [, ...volumes] = await Promise.all([openingSlugIndex(), ...(family ? [family] : LETTERS).map((letter) => openingsVolume(letter))]);
  const scored: { row: OpeningVolumeRow; score: number }[] = [];
  for (const rows of volumes) {
    for (const row of rows) {
      const score = scoreOpening(row, query);
      if (score) scored.push({ row, score });
    }
  }
  // No popularity column on today's rows: ties go to the shorter line, then the slug (P8: popularity, then slug).
  scored.sort(
    (a, b) => b.score - a.score || a.row.movesNorm.split(" ").length - b.row.movesNorm.split(" ").length || a.row.slug.localeCompare(b.row.slug),
  );
  return scored.slice(0, OPENING_SEARCH_MAX).map(({ row }) => ({
    slug: row.slug,
    ref: row.ref,
    eco: row.eco,
    name: row.name,
    line: row.line,
    placement: row.placement,
    sideToMove: row.sideToMove,
  }));
}

/** One active opening (by slug or referenceId) with its plies, or null. */
export async function getOpeningDetail(slugOrRef: string): Promise<OpeningDetail | null> {
  const index = await openingSlugIndex();
  const entry = index.find(([ref, slug]) => slug === slugOrRef || ref === slugOrRef);
  if (!entry) return null;
  const row = (await openingsVolume(entry[2])).find((r) => r.ref === entry[0]);
  if (!row) return null;
  const chess = new Chess();
  const san: string[] = [];
  const uci: string[] = [];
  const fens: string[] = [];
  for (const move of sansOf(row.pgn) ?? []) {
    const m = chess.move(move);
    san.push(m.san);
    uci.push(`${m.from}${m.to}${m.promotion ?? ""}`);
    fens.push(chess.fen());
  }
  return {
    slug: row.slug,
    ref: row.ref,
    eco: row.eco,
    name: row.name,
    family: entry[2],
    fen: row.fen,
    plies: { san, uci, fens },
    ideas: san.map(() => null),
    userColor: row.sideToMove,
    explanationUrl: null,
  };
}

/**
 * Serialised size of every cached volume in bytes (P8 §8.10 size guard: each must stay well under the Data Cache's
 * per-entry limit). Reads the volumes through the cache like the loaders do.
 */
export async function catalogVolumeSizes(): Promise<Record<string, number>> {
  const size = (v: unknown) => Buffer.byteLength(JSON.stringify(v), "utf8");
  const index = await openingSlugIndex();
  const [legends, positions, ...openings] = await Promise.all([
    legendsVolume(),
    positionsVolume(),
    ...LETTERS.map((letter) => openingsVolume(letter)),
  ]);
  const out: Record<string, number> = { legends: size(legends), positions: size(positions), openingSlugIndex: size(index) };
  LETTERS.forEach((letter, i) => (out[`openings:${letter}`] = size(openings[i])));
  return out;
}

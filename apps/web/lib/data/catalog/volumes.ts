// The catalogue volumes (phase-08 plan §8.10, D8-6, D8-17). Every public catalogue read — the static Learn pages,
// the CAT-* routes, the searches, the sitemaps — picks from these few cached entries in memory:
//
// | volume                  | statement (on a Data Cache miss only)                                    | budget   |
// | legendsVolume()         | visible-candidate legends + position/lesson counts + playSlug            | ≤ 80 KB  |
// | positionsVolume()       | active positions with a slug: card fields, prefixSans, legend refs       | ≤ 600 KB |
// | openingsVolume(letter)  | active openings of one ECO letter with a slug (+ derived search fields)  | ≤ 900 KB |
// | openingSlugIndex()      | slug → letter of every active opening                                    | ≤ 180 KB |
// | lessonsIndex()          | published lessons (meta, no steps) + checkpoint plies                    | ≤ 40 KB  |
//
// Each entry is `{v: sha1(JSON(data)).slice(0, 8), data}`; `getCatalogVersion()` hashes the entries' `v`s and costs no
// query once they are cached. No `revalidate` seconds anywhere: entries change only through their tags
// (`revalidateCatalog`, lib/catalog/tags.ts). Neon is read 9 times per content version, never per page view.
//
// Layers: Next's Data Cache (`cachedData` → unstable_cache, through route()'s test seam) · React `cache()` per request
// · a per-instance memo of the derived indexes keyed by `v` (LRU 8).
//
// SPOILER RULE (§11): no volume selects `legendMove*`, `legendMateMove` or `pgn` of a position. Those live only in
// `getPositionForPlay()` (positions-play.ts). An opening's `pgn` is its public book line, not a spoiler.
import "server-only";
import * as Sentry from "@sentry/nextjs";
import { cache } from "react";
import { Prisma } from "@repo/db";
import { formatLine, pgnSans } from "@repo/chess-training/opening/line";
import type { EraKey, Letter } from "@repo/contracts/http/catalog";
import { cachedData } from "@/lib/api/context";
import { LEGEND_ARTICLES, POSITION_ARTICLES } from "@/lib/blog-related";
import type { LegendVolumeRow } from "@/lib/catalog/legends";
import { foldText, movesNormOf, type OpeningVolumeRow } from "@/lib/catalog/openings";
import type { PositionVolumeRow } from "@/lib/catalog/positions";
import { CATALOG_VERSION_TAG, VOLUME_TAGS } from "@/lib/catalog/tags";
import { catalogVersionOf, volumeHash } from "@/lib/catalog/version";
import { rawDb, type GamesDb } from "@/lib/games/snapshot.server";
import { prisma } from "@/lib/prisma";

/** Bumped when a volume's row shape changes, so an old Data Cache entry is never read with the new code. */
// v2: the legends volume carries `playableCount` (staging pass 8-9-11 m5).
const VOLUME_SCHEMA = "v2";

/** Bumped when a public catalogue answer's shape changes (the DTOs, not the volumes): it is part of the version. */
// v2: card titles, article links, an opening's ref, line, legends and prose (native N5, N6, N8).
const ANSWER_SCHEMA = "v2";
const STATIC_HASH = volumeHash([ANSWER_SCHEMA, LEGEND_ARTICLES, POSITION_ARTICLES]);

export const LETTERS: readonly Letter[] = ["a", "b", "c", "d", "e"];

/** §8.10 size budgets (bytes of the serialised entry) and the hard ceiling below the Data Cache item limit. */
export const VOLUME_BUDGETS = {
  legends: 80_000,
  positions: 600_000,
  openings: 900_000,
  openingSlugIndex: 180_000,
  lessons: 40_000,
  ceiling: 1_500_000,
} as const;

export type Volume<T> = { v: string; data: T };

/** One published lesson (the lessons index: meta only, no steps). */
export type LessonIndexRow = {
  id: string;
  slug: string;
  legendSlug: string;
  legendName: string;
  /** "Morphy". */
  legendShort: string;
  title: string;
  idea: string;
  themes: string[];
  legendOrder: number;
  pathOrder: number | null;
  durationSec: number;
  contentVersion: number;
  startPly: number;
  endPly: number;
  checkpointPlies: number[];
  whiteName: string;
  blackName: string;
  year: number;
  /** The "Positions to play" row of the same game ("Play it out"). */
  positionSlug: string | null;
  playItOutPly: number | null;
};

// ── the statements ───────────────────────────────────────────────────────────────────────────────────────────────

type Db = Pick<GamesDb, "$queryRaw">;

/** Every statement goes through rawDb() (the Sql-class note in lib/games/snapshot.server.ts). */
const db0 = (): Db => rawDb(prisma);

type LegendSqlRow = Omit<LegendVolumeRow, "themes" | "eraKey"> & { themes: string[] | null; eraKey: string | null };

const ERA_KEYS: ReadonlySet<string> = new Set(["romantic", "classical", "soviet", "modern"]);

/** Q-V1 (one statement). Candidates = active, visible legends with a slug; D8-15's count rule is applied on read. */
export async function buildLegendsVolume(db: Db = db0()): Promise<LegendVolumeRow[]> {
  const rows = await db.$queryRaw<LegendSqlRow[]>(Prisma.sql`
    SELECT l."referenceId" AS ref, l.slug, l.name, l.era, l."eraKey", l."styleTag", l."birthPlace", l.bio, l.themes,
           l."birthYear", l."deathYear", l.nationality, l."peakRating", l."shortDescription", l."playingStyle",
           l."profilePhotoUrl", l."portraitLicence", l."portraitCredit",
           (SELECT count(*) FROM chess_positions p
             WHERE p."isActive" AND p."verifiedAt" IS NOT NULL AND (p."whitePlayerId" = l.id OR p."blackPlayerId" = l.id))::int
             AS "positionsCount",
           (SELECT count(*) FROM chess_positions p
             WHERE p."isActive" AND p."verifiedAt" IS NOT NULL AND p.slug IS NOT NULL
               AND ((p."whitePlayerId" = l.id AND COALESCE(p."heroSide", 'w') = 'w')
                 OR (p."blackPlayerId" = l.id AND COALESCE(p."heroSide", 'b') = 'b')))::int AS "playableCount",
           (SELECT count(*) FROM lessons s WHERE s."legendId" = l.id AND s."isPublished")::int AS "lessonsCount",
           (SELECT p.slug FROM chess_positions p
             WHERE p."isActive" AND p."verifiedAt" IS NOT NULL AND p.slug IS NOT NULL
               AND ((p."whitePlayerId" = l.id AND COALESCE(p."heroSide", 'w') = 'w')
                 OR (p."blackPlayerId" = l.id AND COALESCE(p."heroSide", 'b') = 'b'))
             ORDER BY p."practiceOrder" NULLS LAST, p."eventDate" NULLS LAST, p.id LIMIT 1) AS "playSlug"
      FROM legends l
     WHERE l."isActive" AND l."isVisible" AND l.slug IS NOT NULL
     ORDER BY l.name, l.id`);
  return rows.map((r) => ({
    ...r,
    eraKey: r.eraKey && ERA_KEYS.has(r.eraKey) ? (r.eraKey as EraKey) : null,
    themes: r.themes ?? [],
  }));
}

type PositionSqlRow = {
  id: bigint;
  ref: string;
  slug: string;
  white: string | null;
  black: string | null;
  event: string | null;
  year: number | null;
  eventDate: Date | null;
  fen: string;
  heroSide: string | null;
  themes: string[] | null;
  blurb: string | null;
  initialSec: number | null;
  incrementSec: number | null;
  availableFrom: Date | null;
  title: string | null;
  round: string | null;
  ecoCode: string | null;
  openingName: string | null;
  wSlug: string | null;
  wName: string | null;
  wBirth: number | null;
  wDeath: number | null;
  bSlug: string | null;
  bName: string | null;
  bBirth: number | null;
  bDeath: number | null;
  prefixSans: string | null;
  startPly: number | null;
  hasExplanation: boolean;
  practiceOrder: number | null;
  verified: boolean;
  featured: boolean;
  createdAt: Date;
};

/** The default clock of a position without one (the boards' 5+3). */
export const DEFAULT_POSITION_TC = { initialSeconds: 300, incrementSeconds: 3 } as const;

const livingOf = (birth: number | null, death: number | null) => death === null && birth !== null && birth > 1900;

/** Ply number of a FEN: (fullmove − 1) × 2 + (black to move ? 1 : 0). */
function plyOfFen(fen: string): number {
  const parts = fen.trim().split(/\s+/);
  const full = Number(parts[5] ?? "1");
  return (Number.isInteger(full) && full >= 1 ? full - 1 : 0) * 2 + (parts[1] === "b" ? 1 : 0);
}

/** Q-V2 (one statement): active positions with a slug. No `pgn`, no `legendMove*`, no `legendMateMove`. */
export async function buildPositionsVolume(db: Db = db0()): Promise<PositionVolumeRow[]> {
  const rows = await db.$queryRaw<PositionSqlRow[]>(Prisma.sql`
    SELECT p.id, p."referenceId" AS ref, p.slug,
           COALESCE(NULLIF(p."whitePlayerName", ''), wl.name) AS white, COALESCE(NULLIF(p."blackPlayerName", ''), bl.name) AS black,
           p."tournamentName" AS event, COALESCE(p.year::int, EXTRACT(YEAR FROM p."eventDate")::int) AS year, p."eventDate",
           p.fen, p."heroSide", p.themes, p.blurb, p."defaultInitialSec" AS "initialSec", p."defaultIncrementSec" AS "incrementSec",
           p."availableFrom", p.title, p."eventRound" AS round, p."ecoCode", p."openingName",
           wl.slug AS "wSlug", wl.name AS "wName", wl."birthYear" AS "wBirth", wl."deathYear" AS "wDeath",
           bl.slug AS "bSlug", bl.name AS "bName", bl."birthYear" AS "bBirth", bl."deathYear" AS "bDeath",
           p."prefixSans", p."startPly", (p."hasExplanation" OR p.explanation IS NOT NULL) AS "hasExplanation",
           p."practiceOrder", (p."verifiedAt" IS NOT NULL) AS verified, p.featured, p."createdAt"
      FROM chess_positions p
      LEFT JOIN legends wl ON wl.id = p."whitePlayerId" AND wl."isActive" AND wl."isVisible" AND wl.slug IS NOT NULL
      LEFT JOIN legends bl ON bl.id = p."blackPlayerId" AND bl."isActive" AND bl."isVisible" AND bl.slug IS NOT NULL
     WHERE p."isActive" AND p.slug IS NOT NULL
     ORDER BY p."practiceOrder" NULLS LAST, p.id`);
  return rows.map((r) => {
    const sideToMove: "w" | "b" = r.fen.trim().split(/\s+/)[1] === "b" ? "b" : "w";
    const whiteLegend = r.wSlug && r.wName ? { slug: r.wSlug, name: r.wName, living: livingOf(r.wBirth, r.wDeath) } : null;
    const blackLegend = r.bSlug && r.bName ? { slug: r.bSlug, name: r.bName, living: livingOf(r.bBirth, r.bDeath) } : null;
    const heroSide: "w" | "b" =
      r.heroSide === "w" || r.heroSide === "b" ? r.heroSide : whiteLegend ? "w" : blackLegend ? "b" : sideToMove;
    return {
      id: r.id.toString(),
      ref: r.ref,
      slug: r.slug,
      white: r.white?.trim() || "White",
      black: r.black?.trim() || "Black",
      event: r.event?.trim() || null,
      year: r.year,
      eventDate: r.eventDate ? r.eventDate.toISOString() : null,
      fen: r.fen,
      sideToMove,
      heroSide,
      themes: r.themes ?? [],
      blurb: r.blurb,
      tc: {
        initialSeconds: r.initialSec ?? DEFAULT_POSITION_TC.initialSeconds,
        incrementSeconds: r.incrementSec ?? DEFAULT_POSITION_TC.incrementSeconds,
      },
      availableFrom: r.availableFrom ? r.availableFrom.toISOString() : null,
      title: r.title,
      round: r.round,
      ecoCode: r.ecoCode && /^[A-E]\d{2}$/.test(r.ecoCode) ? r.ecoCode : null,
      openingName: r.openingName,
      whiteLegend,
      blackLegend,
      prefixSans: r.prefixSans ?? "",
      startPly: r.startPly ?? plyOfFen(r.fen),
      hasExplanation: r.hasExplanation,
      practiceOrder: r.practiceOrder,
      verified: r.verified,
      featured: r.featured,
      createdAt: r.createdAt.toISOString(),
    };
  });
}

type OpeningSqlRow = {
  ref: string;
  slug: string;
  eco: string;
  name: string;
  pgn: string;
  fen: string;
  isMainline: boolean;
  popularity: number;
  moveNotes: unknown;
  drillLine: string | null;
  hasExplanation: boolean;
  explanationUrl: string | null;
};

/** The derived search/card fields of an opening row (§8.9), computed once per volume build. */
export function deriveOpeningRow(r: OpeningSqlRow): OpeningVolumeRow {
  const sans = pgnSans(r.pgn);
  const fields = r.fen.trim().split(/\s+/);
  return {
    ...r,
    plies: sans.length,
    nameNorm: foldText(r.name),
    movesNorm: movesNormOf(sans),
    line: formatLine(sans, 8),
    placement: fields[0] ?? "",
    sideToMove: fields[1] === "b" ? "b" : "w",
  };
}

/** Q-V3 (one statement per letter): active openings of that ECO letter with a slug. */
export async function buildOpeningsVolume(letter: Letter, db: Db = db0()): Promise<OpeningVolumeRow[]> {
  const L = letter.toUpperCase();
  const rows = await db.$queryRaw<OpeningSqlRow[]>(Prisma.sql`
    SELECT o."referenceId" AS ref, o.slug, o.eco, o.name, o.pgn, o.fen, o."isMainline", o.popularity, o."moveNotes",
           o."drillLine", (o."hasExplanation" OR o.explanation IS NOT NULL) AS "hasExplanation", o."explanationUrl"
      FROM openings o
     WHERE o."isActive" AND o.slug IS NOT NULL AND o.eco >= ${L} AND o.eco < ${String.fromCharCode(L.charCodeAt(0) + 1)}
     ORDER BY o.eco, o.name, o.id`);
  return rows.map(deriveOpeningRow);
}

/** The slug index as stored: the slugs of each letter (≈ 175 KB for 3,641 openings; `[slug, letter]` pairs were 197 KB). */
export type OpeningSlugIndexData = Record<Letter, string[]>;

/** Q-V4 (one statement): the slugs of every active opening, grouped by ECO letter. */
export async function buildOpeningSlugIndex(db: Db = db0()): Promise<OpeningSlugIndexData> {
  const rows = await db.$queryRaw<{ slug: string; letter: string }[]>(Prisma.sql`
    SELECT o.slug, lower(substr(o.eco, 1, 1)) AS letter FROM openings o
     WHERE o."isActive" AND o.slug IS NOT NULL ORDER BY o.slug`);
  const out: OpeningSlugIndexData = { a: [], b: [], c: [], d: [], e: [] };
  for (const r of rows) if (/^[a-e]$/.test(r.letter)) out[r.letter as Letter].push(r.slug);
  return out;
}

type LessonSqlRow = Omit<LessonIndexRow, "id" | "checkpointPlies" | "legendShort" | "themes"> & {
  id: bigint;
  checkpointPlies: number[] | null;
  themes: string[] | null;
};

/** Q-V5 (one statement): published lessons (no steps) with their checkpoint plies. */
export async function buildLessonsIndex(db: Db = db0()): Promise<LessonIndexRow[]> {
  const rows = await db.$queryRaw<LessonSqlRow[]>(Prisma.sql`
    SELECT s.id, s.slug, l.slug AS "legendSlug", l.name AS "legendName", s.title, s.idea, s.themes,
           s."legendOrder", s."pathOrder", s."durationSec", s."contentVersion", s."startPly", s."endPly",
           (SELECT array_agg(st.ply ORDER BY st.ply) FROM lesson_steps st WHERE st."lessonId" = s.id AND st.checkpoint)
             AS "checkpointPlies",
           s."whiteName", s."blackName", s.year, cp.slug AS "positionSlug", s."playItOutPly"
      FROM lessons s
      JOIN legends l ON l.id = s."legendId"
      LEFT JOIN chess_positions cp ON cp.id = s."chessPositionId" AND cp."isActive"
     WHERE s."isPublished" AND l.slug IS NOT NULL
     ORDER BY s."pathOrder" NULLS LAST, l.slug, s."legendOrder"`);
  return rows.map((r) => {
    const tokens = r.legendName.trim().split(/\s+/);
    return {
      ...r,
      id: r.id.toString(),
      themes: r.themes ?? [],
      legendShort: (tokens[tokens.length - 1] ?? r.legendName).slice(0, 20),
      checkpointPlies: r.checkpointPlies ?? [],
    };
  });
}

// ── caching ──────────────────────────────────────────────────────────────────────────────────────────────────────

/** Bytes of a volume entry as the Data Cache stores it. */
export function volumeBytes(entry: Volume<unknown>): number {
  return Buffer.byteLength(JSON.stringify(entry), "utf8");
}

/**
 * Data Cache reads and misses per volume in this instance (§10.2 "miss rate": a read whose builder ran is a miss). The
 * `catalog.volume` span of each read carries `cache: hit|miss`, so the dashboard has both the misses and the reads.
 */
const volumeStats = new Map<string, { reads: number; misses: number; lastBytes: number | null }>();

/** Reads and misses per volume since the instance started (tests and diagnostics). */
export function volumeCacheStats(name: string): { reads: number; misses: number } {
  const s = volumeStats.get(name);
  return { reads: s?.reads ?? 0, misses: s?.misses ?? 0 };
}

function statsOf(name: string) {
  let s = volumeStats.get(name);
  if (!s) volumeStats.set(name, (s = { reads: 0, misses: 0, lastBytes: null }));
  return s;
}

async function buildEntry<T>(name: string, build: () => Promise<T>): Promise<Volume<T>> {
  return Sentry.startSpan({ name: "catalog.volume.build", op: "function", attributes: { volume: name } }, async (span) => {
    const data = await build();
    const entry = { v: volumeHash(data), data };
    const bytes = volumeBytes(entry);
    span.setAttribute("bytes", bytes);
    const s = statsOf(name);
    s.misses += 1;
    s.lastBytes = bytes;
    if (bytes > VOLUME_BUDGETS.ceiling) {
      Sentry.captureMessage("catalog.volume_oversize", { level: "warning", extra: { volume: name, bytes } });
    }
    return entry;
  });
}

/**
 * Reads in flight, per volume: concurrent readers in one instance (a route handler's `Promise.all`, two requests at
 * once on a cold cache) share one Data Cache read, so a cold rebuild costs one statement per volume, not one per
 * caller. React `cache()` does not dedupe inside route handlers.
 */
const inflight = new Map<string, Promise<unknown>>();

function cachedVolume<T>(name: string, tags: readonly string[], build: () => Promise<T>): () => Promise<Volume<T>> {
  const read = cachedData(() => buildEntry(name, build), ["catalog-volume", VOLUME_SCHEMA, name], { tags: [...tags], revalidate: false });
  return () => {
    const pending = inflight.get(name) as Promise<Volume<T>> | undefined;
    if (pending) return pending;
    const p = Sentry.startSpan({ name: "catalog.volume", op: "cache.get", attributes: { volume: name } }, async (span) => {
      const s = statsOf(name);
      const missesBefore = s.misses;
      s.reads += 1;
      const entry = await read();
      const miss = s.misses > missesBefore;
      span.setAttribute("cache", miss ? "miss" : "hit");
      if (miss && s.lastBytes !== null) span.setAttribute("bytes", s.lastBytes);
      return entry;
    }).finally(() => inflight.delete(name));
    inflight.set(name, p);
    return p;
  };
}

/** Visible-candidate legends (D8-15's count rule is applied by `legendCards()`). Tags: legends, positions, lessons. */
export const legendsVolume = cache(
  (): Promise<Volume<LegendVolumeRow[]>> => cachedVolume("legends", VOLUME_TAGS.legends, () => buildLegendsVolume())(),
);

/** Active positions with a slug (card + detail fields; no spoilers). Tag: positions. */
export const positionsVolume = cache(
  (): Promise<Volume<PositionVolumeRow[]>> => cachedVolume("positions", VOLUME_TAGS.positions, () => buildPositionsVolume())(),
);

/** One ECO letter's active openings with a slug. Tags: openings, openings:<letter>. */
export const openingsVolume = cache(
  (letter: Letter): Promise<Volume<OpeningVolumeRow[]>> =>
    cachedVolume(`openings:${letter}`, VOLUME_TAGS.openings(letter), () => buildOpeningsVolume(letter))(),
);

/** The cached slug index entry (sizes, tests); read through `openingSlugIndex()`. */
export const openingSlugIndexVolume = cache(
  (): Promise<Volume<OpeningSlugIndexData>> =>
    cachedVolume("openingSlugIndex", VOLUME_TAGS.openingSlugIndex, () => buildOpeningSlugIndex())(),
);

/** Published lessons, meta only. Tag: lessons. */
export const lessonsIndexVolume = cache(
  (): Promise<Volume<LessonIndexRow[]>> => cachedVolume("lessons", VOLUME_TAGS.lessons, () => buildLessonsIndex())(),
);

// ── per-instance memo of derived indexes (LRU 8, keyed by the entry's v) ──────────────────────────────────────────

const MEMO_MAX = 8;
const memo = new Map<string, unknown>();

/** The derived value for `key` + `v`, built once per instance while that version is current. */
export function memoByVersion<T>(key: string, v: string, build: () => T): T {
  const k = `${key}@${v}`;
  if (memo.has(k)) {
    const hit = memo.get(k) as T;
    memo.delete(k);
    memo.set(k, hit);
    return hit;
  }
  const value = build();
  memo.set(k, value);
  while (memo.size > MEMO_MAX) memo.delete(memo.keys().next().value as string);
  return value;
}

/** `slug → letter` of every active opening. */
export const openingSlugIndex = cache(async (): Promise<ReadonlyMap<string, Letter>> => {
  const entry = await openingSlugIndexVolume();
  return memoByVersion("openingSlugIndex", entry.v, () => {
    const map = new Map<string, Letter>();
    for (const letter of LETTERS) for (const slug of entry.data[letter]) map.set(slug, letter);
    return map;
  });
});

/** Published lessons by slug (meta only), in path order. */
export const lessonsIndex = cache(async (): Promise<ReadonlyMap<string, LessonIndexRow>> => {
  const entry = await lessonsIndexVolume();
  return memoByVersion("lessonsIndex", entry.v, () => new Map(entry.data.map((l) => [l.slug, l])));
});

/** The catalogue version (§8.10): 0 statements once the volumes are cached. */
export const getCatalogVersion = cache(async (): Promise<string> => {
  const [legends, positions, a, b, c, d, e, lessons] = await Promise.all([
    legendsVolume(),
    positionsVolume(),
    ...LETTERS.map((l) => openingsVolume(l)),
    lessonsIndexVolume(),
  ]);
  return catalogVersionOf({
    legends: legends.v,
    positions: positions.v,
    openings: { a: a!.v, b: b!.v, c: c!.v, d: d!.v, e: e!.v },
    lessons: lessons!.v,
    static: STATIC_HASH,
  });
});

/**
 * The same version from one small entry of its own, for a caller that needs nothing else of the catalogue (GET /api/me):
 * a hit reads one Data Cache item instead of the eight volumes. Every catalogue change purges it with them.
 */
export function cachedCatalogVersion(): Promise<string> {
  return cachedData(() => getCatalogVersion(), ["catalog-version", VOLUME_SCHEMA, STATIC_HASH], {
    tags: ["legends", "positions", "openings", "lessons", CATALOG_VERSION_TAG],
    revalidate: false,
  })();
}

/** Positions by slug (memoised per version). */
export async function positionsBySlug(): Promise<ReadonlyMap<string, PositionVolumeRow>> {
  const entry = await positionsVolume();
  return memoByVersion("positionsBySlug", entry.v, () => new Map(entry.data.map((p) => [p.slug, p])));
}

/** One opening-volume row by slug (through the slug index), or null. */
export async function openingRow(slug: string): Promise<OpeningVolumeRow | null> {
  const letter = (await openingSlugIndex()).get(slug);
  if (!letter) return null;
  const entry = await openingsVolume(letter);
  const bySlug = memoByVersion(`openingsBySlug:${letter}`, entry.v, () => new Map(entry.data.map((o) => [o.slug, o])));
  return bySlug.get(slug) ?? null;
}

/** Every active opening row of the given letters (all five when none). */
export async function openingRows(letters: readonly Letter[] = LETTERS): Promise<OpeningVolumeRow[]> {
  const entries = await Promise.all(letters.map((l) => openingsVolume(l)));
  return entries.flatMap((e) => e.data);
}

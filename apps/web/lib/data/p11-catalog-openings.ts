// The opening volumes' build (p11-catalog-source.server.ts readAllOpenings): the slug index and the five letter volumes
// from ONE read of the openings table. Pure (no Prisma, no `server-only`), so a unit test can pin the cold path's work.
//
// fix-r5 F5 (staging 2026-12-16 finding 2: the first palette search on a cold instance took 5.4 s, Server-Timing
// app=4523 db=218): on a Data Cache miss this build replayed every opening's PGN with chess.js (`loadPgn`, ~0.5 ms each:
// 1.9 s for the 3,641 openings on a fast laptop, several seconds on a cold function). The catalogue's PGNs are plain
// movetext ("1. e4 e5 2. Nf3 Nc6"), so the moves are now read by `movetextSans` (a token scan, ~5 ms for all of them);
// chess.js stays the fallback for anything that is not plain SAN movetext.
import type { Color } from "./p11-catalog-rules";
import { assignSlugs, colorOf, formatLine, movetextSans, normaliseCatalogQ, slugify } from "./p11-catalog-rules";

export type Letter = "a" | "b" | "c" | "d" | "e";
export const OPENING_LETTERS: readonly Letter[] = ["a", "b", "c", "d", "e"];

export type OpeningIndexEntry = [ref: string, slug: string, letter: Letter, mainline: 0 | 1];

export type OpeningSqlRow = {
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

/** One row of an opening volume (precomputed once per volume build, P8 §8.9). The OpeningCard fields plus the scoring ones. */
export type OpeningVolumeRow = {
  slug: string;
  ref: string;
  eco: string;
  name: string;
  /** "1.e4 e5 2.Nf3 Nc6 3.Bc4" (first 8 plies) */
  line: string;
  /** FEN field 1, for a MiniBoard */
  placement: string;
  sideToMove: Color;
  fen: string;
  pgn: string;
  isMainline: boolean;
  nameNorm: string;
  movesNorm: string;
  hasExplanation: boolean;
};

export type OpeningsRead = { index: OpeningIndexEntry[]; byLetter: Record<Letter, OpeningVolumeRow[]> };

/** P8 §8.1 opening slugs over every active opening (needs the whole table: the shortest line of a name owns its slug). */
export function slugIndexOf(rows: readonly Pick<OpeningSqlRow, "ref" | "eco" | "name" | "moveCount" | "slug">[]): OpeningIndexEntry[] {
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

export function openingVolumeRow(r: OpeningSqlRow, entry: OpeningIndexEntry): OpeningVolumeRow {
  const sans = movetextSans(r.pgn) ?? [];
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

/** The slug index and the five letter volumes of one read of the active openings (in id order). */
export function openingsReadOf(rows: readonly OpeningSqlRow[]): OpeningsRead {
  const index = slugIndexOf(rows);
  const byLetter = Object.fromEntries(OPENING_LETTERS.map((l) => [l, [] as OpeningVolumeRow[]])) as Record<Letter, OpeningVolumeRow[]>;
  // The letter of a row is its index entry's (upper(left(eco, 1)), as the per-letter statement filtered).
  rows.forEach((r, i) => byLetter[index[i]![2]]?.push(openingVolumeRow(r, index[i]!)));
  return { index, byLetter };
}

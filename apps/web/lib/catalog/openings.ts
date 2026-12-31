// Opening search and browse (phase-08 plan §8.9, D8-6). Pure and client-safe (no chess.js, no zod): the CAT-3 handler
// runs it over the cached opening volumes, and the S9 island normalises and classifies the query the same way.
//
//   normalise  trim, lower-case, strip diacritics, collapse whitespace, drop move numbers ("1. e4 e5 2.Nf3" → "e4 e5 nf3")
//   classify   /^[a-e]\d\d$/ → eco · ≥ 2 SAN-like tokens → moves · otherwise name
//   browse     the family's mainline rows by popularity DESC, slug ASC; 48 a page; offset cursor bound to the version
//   search     score = eco 1000 + move prefix 500 + name (100 + prefix 50) + mainline 10; > 10 kept; best 48, no cursor
//
// There is no SQL search and no pg_trgm: `%` and `_` are ordinary characters here.
import type { Letter, OpeningCard } from "@repo/contracts/http/catalog";

/** One opening-volume row (built once per content version by `openingsVolume(letter)`). */
export type OpeningVolumeRow = {
  ref: string;
  slug: string;
  eco: string;
  name: string;
  /** The opening's own movetext ("1. e4 e5 2. Nf3 Nc6 3. Bc4"). */
  pgn: string;
  isMainline: boolean;
  popularity: number;
  moveNotes: unknown;
  drillLine: string | null;
  hasExplanation: boolean;
  explanationUrl: string | null;
  /** `openings.fen`: the final position of `pgn`. */
  fen: string;
  /** Plies of `pgn`. */
  plies: number;
  // Precomputed at build (§8.9):
  nameNorm: string;
  movesNorm: string;
  /** "1.e4 e5 2.Nf3 Nc6 3.Bc4" (the first 8 plies). */
  line: string;
  /** FEN field 1 of `fen`. */
  placement: string;
  sideToMove: "w" | "b";
};

export const OPENINGS_PAGE = 48;
export const SEARCH_LIMIT = 48;

export type QueryKind = "eco" | "moves" | "name";
export type ClassifiedQuery = { kind: QueryKind; text: string };

const MOVE_NUMBER = /\b\d+\.(?:\.\.)?/g;
const SAN_LIKE = /^(?:[kqrbn]?[a-h]?[1-8]?x?[a-h][1-8](?:=?[qrbn])?|o-o(?:-o)?)[+#]?$/;

/** NFD, strip diacritics, lower-case, collapse whitespace, trim. */
export function foldText(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
}

/** The normalised query (§8.9): folded, with move numbers and their dots removed. */
export function normaliseQuery(q: string): string {
  return foldText(foldText(q).replace(MOVE_NUMBER, " "));
}

/** The normalised SAN line of a movetext ("1. e4 e5 2. Nf3" → "e4 e5 nf3"), annotations dropped. */
export function movesNormOf(sans: readonly string[]): string {
  return sans.map((s) => s.toLowerCase().replace(/[!?]+$/, "")).join(" ");
}

export function classifyQuery(q: string): ClassifiedQuery {
  const text = normaliseQuery(q);
  if (/^[a-e]\d\d$/.test(text)) return { kind: "eco", text };
  const tokens = text.split(" ").filter(Boolean);
  if (tokens.length >= 2 && tokens.every((t) => SAN_LIKE.test(t))) return { kind: "moves", text };
  return { kind: "name", text };
}

/** §8.9 score. */
export function scoreOpening(row: Pick<OpeningVolumeRow, "eco" | "nameNorm" | "movesNorm" | "isMainline">, q: ClassifiedQuery): number {
  let score = 0;
  if (q.kind === "eco" && row.eco.toLowerCase() === q.text) score += 1000;
  if (q.kind === "moves" && row.movesNorm.startsWith(q.text)) score += 500;
  if (q.kind === "name" && row.nameNorm.includes(q.text)) score += 100 + (row.nameNorm.startsWith(q.text) ? 50 : 0);
  if (row.isMainline) score += 10;
  return score;
}

const bySlug = (a: { slug: string }, b: { slug: string }) => (a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0);

/** Search (with `q`): rows scoring > 10, by score, popularity, slug; at most 48. */
export function searchOpenings<T extends OpeningVolumeRow>(rows: readonly T[], q: string, opts: { family?: Letter } = {}): T[] {
  const query = classifyQuery(q);
  if (!query.text) return [];
  const family = opts.family?.toUpperCase();
  const scored: { row: T; score: number }[] = [];
  for (const row of rows) {
    if (family && !row.eco.startsWith(family)) continue;
    const score = scoreOpening(row, query);
    if (score > 10) scored.push({ row, score });
  }
  scored.sort((a, b) => b.score - a.score || b.row.popularity - a.row.popularity || bySlug(a.row, b.row));
  return scored.slice(0, SEARCH_LIMIT).map((s) => s.row);
}

/** Browse (no `q`): the family's mainline rows by popularity DESC, slug ASC. */
export function browseOrder<T extends OpeningVolumeRow>(rows: readonly T[], family?: Letter): T[] {
  const f = family?.toUpperCase();
  return rows
    .filter((r) => r.isMainline && (!f || r.eco.startsWith(f)))
    .sort((a, b) => b.popularity - a.popularity || bySlug(a, b));
}

export type OpeningsPage<T> = { items: T[]; nextCursor: string | null; total: number };

/**
 * One browse page. `cursor` is the previous page's `nextCursor` (or absent for page 1); a cursor minted for another
 * catalogue version, or not one of ours, is `{stale: true}` (CAT-3 answers 400 `cursor_stale`, the island restarts).
 */
export function browseOpenings<T extends OpeningVolumeRow>(
  rows: readonly T[],
  opts: { family?: Letter; cursor?: string; limit?: number; version: string },
): OpeningsPage<T> | { stale: true } {
  const limit = Math.max(1, Math.min(OPENINGS_PAGE, opts.limit ?? OPENINGS_PAGE));
  let offset = 0;
  if (opts.cursor) {
    const decoded = decodeCursor(opts.cursor);
    if (!decoded || decoded.version !== opts.version) return { stale: true };
    offset = decoded.offset;
  }
  const ordered = browseOrder(rows, opts.family);
  const items = ordered.slice(offset, offset + limit);
  const next = offset + items.length;
  return { items, nextCursor: next < ordered.length ? encodeCursor(next, opts.version) : null, total: ordered.length };
}

export function toOpeningCard(row: OpeningVolumeRow): OpeningCard {
  return {
    slug: row.slug,
    eco: row.eco,
    name: row.name.slice(0, 120),
    line: row.line.slice(0, 80),
    placement: row.placement,
    sideToMove: row.sideToMove,
  };
}

// ── cursors: base64url("v1." + offset + "." + catalogVersion) ─────────────────────────────────────────────────────

function toBase64Url(text: string): string {
  return btoa(text).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(s: string): string | null {
  if (!/^[A-Za-z0-9_-]+$/.test(s) || s.length % 4 === 1) return null;
  try {
    return atob(s.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((s.length + 3) % 4));
  } catch {
    return null;
  }
}

export function encodeCursor(offset: number, version: string): string {
  return toBase64Url(`v1.${offset}.${version}`);
}

/** `{offset, version}`, or null for anything that is not a v1 catalogue cursor. */
export function decodeCursor(cursor: string): { offset: number; version: string } | null {
  if (cursor.length > 64) return null;
  const text = fromBase64Url(cursor);
  const m = text ? /^v1\.(\d{1,6})\.([0-9a-f]{8})$/.exec(text) : null;
  if (!m) return null;
  return { offset: Number(m[1]), version: m[2]! };
}

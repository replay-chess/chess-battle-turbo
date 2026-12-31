// Pure rules of the P11 catalogue adapter (./p11-catalog-source.server.ts): P8's slug, legend-card, opening-search
// and position-prefix rules (phase-08 plan §8.1, §8.2, §8.9) applied to today's rows. No I/O; unit-tested in
// p11-catalog-rules.test.ts. Deleted with the adapter when P8's loaders replace it.
import { Chess } from "chess.js";

export type Color = "w" | "b";
export type EraKey = "romantic" | "classical" | "soviet" | "modern";

/** P8 §8.1: NFD, strip diacritics, lower-case, & → and, non-[a-z0-9] runs → "-", trim, ≤ 80 chars on a "-" boundary. */
export function slugify(s: string): string {
  const base = s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (base.length <= 80) return base;
  const cut = base.slice(0, 81);
  const at = cut.lastIndexOf("-");
  return (at > 0 ? cut.slice(0, at) : base.slice(0, 80)).replace(/-+$/g, "");
}

/** Assigns `base` or `base-2`, `base-3`, … in the order called. */
export function slugAllocator(): (base: string) => string {
  const used = new Set<string>();
  return (raw) => {
    const base = raw || "item";
    let slug = base;
    for (let n = 2; used.has(slug); n += 1) slug = `${base}-${n}`;
    used.add(slug);
    return slug;
  };
}

/**
 * Slugs for rows in id order: a row's stored `slug` (P8's M8 column, written by the B3 catalog-keys backfill) wins;
 * the derived base is only the fallback for rows that have none yet. The stored slugs are claimed first, so a derived
 * one can never take a slug that a real page already answers to. Before this, the adapter derived every position slug
 * ("garry-kasparov-veselin-topalov-1999") while P8's pages use the stored ones ("kasparov-topalov-1999"), so
 * /api/return-target answered 204 for every legend position and the pricing banner said "come back to Play" (staging
 * pass 8-9-11 m3).
 */
export function assignSlugs<T>(rows: readonly T[], stored: (row: T) => string | null, derived: (row: T) => string): string[] {
  const next = slugAllocator();
  for (const r of rows) {
    const s = stored(r);
    if (s) next(s);
  }
  return rows.map((r) => stored(r) || next(derived(r)));
}

/** P8 §8.2: Romantic → romantic; Classical, Hypermodern → classical; Soviet → soviet; Modern, Contemporary → modern. */
export function eraKeyOf(era: string): EraKey | null {
  const e = era.toLowerCase();
  if (e.includes("romantic")) return "romantic";
  if (e.includes("classical") || e.includes("hypermodern")) return "classical";
  if (e.includes("soviet")) return "soviet";
  if (e.includes("modern") || e.includes("contemporary")) return "modern";
  return null;
}

/** "Paul Morphy" → "PM"; "Judit Polgár" → "JP". */
export function initialsOf(name: string): string {
  const tokens = name.normalize("NFC").trim().split(/\s+/).filter(Boolean);
  if (!tokens.length) return "";
  const first = tokens[0]!.charAt(0);
  const last = tokens.length > 1 ? tokens[tokens.length - 1]!.charAt(0) : "";
  return (first + last).toUpperCase();
}

export function yearsOf(birthYear: number | null, deathYear: number | null): string {
  if (birthYear && deathYear) return `${birthYear}–${deathYear}`;
  if (birthYear && !deathYear) return `born ${birthYear}`;
  return "";
}

/** D8-18. */
export function isLiving(birthYear: number | null, deathYear: number | null): boolean {
  return deathYear === null && birthYear !== null && birthYear > 1900;
}

const SIDE: Record<string, Color> = { white: "w", black: "b", w: "w", b: "b" };
export function colorOf(sideToMove: string): Color {
  return SIDE[sideToMove.trim().toLowerCase()] ?? "w";
}

/** "1.e4 e5 2.Nf3 Nc6 3.Bc4" from SAN moves (first `max` plies). */
export function formatLine(sans: readonly string[], max = 8): string {
  const out: string[] = [];
  sans.slice(0, max).forEach((san, i) => out.push(i % 2 === 0 ? `${i / 2 + 1}.${san}` : san));
  return out.join(" ");
}

/** "23…Qd6" for black's 23rd move (ply 46), "24.Nxe5" for white's (ply 47). */
export function moveLabel(ply: number, san: string): string {
  const moveNo = Math.ceil(ply / 2);
  return ply % 2 === 1 ? `${moveNo}.${san}` : `${moveNo}…${san}`;
}

/** P8 §8.9 normalisation: trim, lower, collapse whitespace, strip diacritics. */
export function normaliseCatalogQ(q: string): string {
  return q.normalize("NFD").replace(/[̀-ͯ]/g, "").trim().toLowerCase().replace(/\s+/g, " ");
}

/** The move form: move numbers and dots stripped ("1. e4 e5 2.Nf3" → "e4 e5 nf3"). */
export function movesForm(q: string): string {
  return normaliseCatalogQ(q)
    .replace(/\d+\s*\.(\.\.)?/g, " ")
    .replace(/…/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

const SAN_LIKE = /^([kqrbn]?[a-h]?[1-8]?x?[a-h][1-8](=[qrbn])?|o-o(-o)?)[+#]?$/;

export type OpeningQuery = { kind: "eco"; eco: string } | { kind: "moves"; moves: string } | { kind: "name"; name: string };

/** P8 §8.9 classify: exact ECO, a move prefix (≥ 2 SAN-like tokens), else a name. */
export function classifyOpeningQ(q: string): OpeningQuery {
  const n = normaliseCatalogQ(q);
  if (/^[a-e]\d\d$/.test(n)) return { kind: "eco", eco: n.toUpperCase() };
  const moves = movesForm(q);
  const tokens = moves.split(" ").filter(Boolean);
  if (tokens.length >= 2 && tokens.every((t) => SAN_LIKE.test(t))) return { kind: "moves", moves };
  return { kind: "name", name: n };
}

/** What the P8 §8.9 score reads of an opening row (precomputed once per volume build). */
export type OpeningScoreInput = { eco: string; nameNorm: string; movesNorm: string; isMainline: boolean };

/**
 * The query begins the variation's name, the part after "Family: " ("dragon" → "Sicilian Defense: Dragon Variation", not
 * "…: Accelerated Dragon"). fix-r6 (staging 6065f6db m7: "dragon" did not bring the Sicilian Dragon into the palette's
 * top 10; every Dragon line scored alike and the shorter English / Pirc lines came first).
 */
function variationStarts(nameNorm: string, q: string): boolean {
  const i = nameNorm.indexOf(": ");
  return i >= 0 && nameNorm.slice(i + 2).startsWith(q);
}

/**
 * fix-r7 (staging run 9: "dragon" still put "Sicilian Defense: Dragon Variation, Accelerated Dragon" above the plain
 * "Sicilian Defense: Dragon Variation"): both begin their variation with the word, so the catalogue order decided. The
 * variation itself (no ", <sub-variation>") now ranks above its sub-variations.
 */
function variationBonus(nameNorm: string, q: string): number {
  if (!variationStarts(nameNorm, q)) return 0;
  return nameNorm.slice(nameNorm.indexOf(": ") + 2).includes(", ") ? 40 : 45;
}

/** P8 §8.9 score; 0 means no match (mainline alone is not a match). */
export function scoreOpening(row: OpeningScoreInput, q: OpeningQuery): number {
  let score = 0;
  if (q.kind === "eco" && row.eco === q.eco) score += 1000;
  if (q.kind === "moves" && row.movesNorm.startsWith(q.moves)) score += 500;
  if (q.kind === "name" && row.nameNorm.includes(q.name)) score += 100 + (row.nameNorm.startsWith(q.name) ? 50 : variationBonus(row.nameNorm, q.name));
  if (row.isMainline) score += 10;
  return score > 10 ? score : 0;
}

/**
 * Work counters of the catalogue builds (fix-r5 F5): how many PGNs went through chess.js. A unit test pins the opening
 * volumes' cold build to zero (p11-catalog-openings.test.ts).
 */
export const catalogWork = { chessPgnParses: 0 };

/** SAN moves of a PGN (headers and comments allowed), or null when chess.js cannot read it. */
export function sansOf(pgn: string): string[] | null {
  catalogWork.chessPgnParses += 1;
  const chess = new Chess();
  try {
    chess.loadPgn(pgn);
  } catch {
    return null;
  }
  return chess.history();
}

/** One SAN move as plain movetext writes it: piece moves, pawn moves and captures, promotions, castling, + and #. */
const SAN_TOKEN = /^(?:[KQRBN][a-h]?[1-8]?x?[a-h][1-8]|[a-h](?:x[a-h])?[1-8](?:=[QRBN])?|O-O(?:-O)?)[+#]?$/;
const RESULT_TOKEN = /^(?:1-0|0-1|1\/2-1\/2|\*)$/;

/**
 * SAN moves of plain movetext ("1. e4 e5 2.Nf3 Nc6 3... a6", a result allowed) by a token scan, without chess.js
 * (fix-r5 F5: chess.js `loadPgn` for the 3,641 catalogue openings was the cold search's 4.5 s). The tokens are taken as
 * written (the catalogue's PGNs are canonical SAN: p11-catalog-source.int.test.ts compares every active opening with
 * chess.js). Anything else (tags, comments, variations, NAGs, a token that is not SAN) goes to chess.js (`sansOf`).
 */
export function movetextSans(pgn: string): string[] | null {
  if (/[[{(;$]/.test(pgn)) return sansOf(pgn);
  const out: string[] = [];
  for (const raw of pgn.split(/\s+/)) {
    const token = raw.replace(/^\d+\.(?:\.\.)?/, "");
    if (!token || RESULT_TOKEN.test(token)) continue;
    if (!SAN_TOKEN.test(token)) return sansOf(pgn);
    out.push(token);
  }
  return out;
}

const boardKey = (fen: string) => fen.split(" ").slice(0, 2).join(" ");

/**
 * The moves that led to `fen` within `pgn`: the shortest prefix whose board and side to move equal the position's.
 * Never returns a move played after the position (no spoilers).
 */
export function prefixToPosition(pgn: string | null, fen: string): { sans: string[]; reached: boolean } {
  if (!pgn?.trim()) return { sans: [], reached: false };
  const sans = sansOf(pgn);
  if (!sans) return { sans: [], reached: false };
  const target = boardKey(fen);
  const chess = new Chess();
  if (boardKey(chess.fen()) === target) return { sans: [], reached: true };
  for (let i = 0; i < sans.length; i += 1) {
    try {
      chess.move(sans[i]!);
    } catch {
      return { sans: [], reached: false };
    }
    if (boardKey(chess.fen()) === target) return { sans: sans.slice(0, i + 1), reached: true };
  }
  return { sans: [], reached: false };
}

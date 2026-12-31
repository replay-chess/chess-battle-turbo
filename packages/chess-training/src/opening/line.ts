// Opening lines for the stepper and the drill (phase-08 plan §8.8, S10, S11). Browser-safe (`/opening/line`): chess.js
// (the drill board loads it anyway), no ts-fsrs, no zod. The server's cached loaders (`getDrill`, the opening detail)
// call the same functions, so the page never needs chess.js where it only shows the precomputed FENs.
//
//   line   = drillLine ?? pgn, as UCI from the standard start; drillLine must extend pgn (J8 checks it on write)
//   ideas  = moveNotes[i] ?? (i < pgnPlies ? "Book move." : null)
//   user   = the side of pgn's last ply (`user-color.ts`)
//   drill  = available for a line of at least 4 plies
import { Chess } from "chess.js";
import { userColorOf, type DrillColor } from "./user-color";

export const STANDARD_START_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
/** A line needs this many plies to be drilled (S11 "any opening with ≥ 4 plies"). */
export const DRILL_MIN_PLIES = 4;
/** The idea shown for a ply of the opening's own moves when no note was written. */
export const BOOK_MOVE_IDEA = "Book move.";

export type LineErrorCode = "empty_line" | "illegal_move" | "bad_uci" | "drill_line_not_extending";

export class OpeningLineError extends Error {
  constructor(
    readonly code: LineErrorCode,
    message: string,
    readonly ply: number | null = null,
  ) {
    super(message);
    this.name = "OpeningLineError";
  }
}

/** One ply of a line. */
export interface LinePly {
  san: string;
  uci: string;
  from: string;
  to: string;
  /** The position after this ply. */
  fen: string;
}

/** What the drill (and the runner's OPENING_LINE item) needs: computed once on the server, shipped whole. */
export interface OpeningDrill {
  startFen: string;
  plies: LinePly[];
  ideas: (string | null)[];
  userColor: DrillColor;
  /** Plies of the opening's own `pgn` (the drill line may be longer). */
  pgnPlies: number;
  drillable: boolean;
}

const MOVE_NUMBER = /^\d+\.(\.\.)?$/;
const RESULT = /^(1-0|0-1|1\/2-1\/2|\*)$/;

/**
 * The SAN tokens of a PGN movetext ("1. e4 e5 2. Nf3" or "1.e4 e5 2.Nf3"): headers, comments, variations, NAGs,
 * annotation glyphs, move numbers and the result are dropped.
 */
export function pgnSans(pgn: string): string[] {
  let text = pgn.replace(/^\s*\[[^\]]*\]\s*$/gm, " ").replace(/\{[^}]*\}/g, " ").replace(/;[^\n]*/g, " ");
  // Variations nest: strip innermost first.
  for (let prev = ""; prev !== text; ) {
    prev = text;
    text = text.replace(/\([^()]*\)/g, " ");
  }
  return text
    .replace(/\$\d+/g, " ")
    .replace(/(\d+)\.(\.\.)?/g, "$1.$2 ")
    .split(/\s+/)
    .filter((t) => t && !MOVE_NUMBER.test(t) && !RESULT.test(t))
    .map((t) => t.replace(/[!?]+$/, ""));
}

function plyOf(chess: Chess, move: string | { from: string; to: string; promotion?: string }, i: number): LinePly {
  try {
    const m = chess.move(move);
    return { san: m.san, uci: `${m.from}${m.to}${m.promotion ?? ""}`, from: m.from, to: m.to, fen: chess.fen() };
  } catch {
    throw new OpeningLineError("illegal_move", `ply ${i + 1} (${typeof move === "string" ? move : `${move.from}${move.to}${move.promotion ?? ""}`}) is not legal`, i + 1);
  }
}

/** Replays SAN moves from `startFen` (default the standard start). */
export function replaySans(sans: readonly string[], startFen: string = STANDARD_START_FEN): LinePly[] {
  const chess = new Chess(startFen);
  return sans.map((san, i) => plyOf(chess, san, i));
}

/** Replays UCI moves from `startFen` (default the standard start). */
export function replayUcis(ucis: readonly string[], startFen: string = STANDARD_START_FEN): LinePly[] {
  const chess = new Chess(startFen);
  return ucis.map((raw, i) => {
    const uci = raw.toLowerCase();
    if (!/^[a-h][1-8][a-h][1-8][qrbn]?$/.test(uci)) throw new OpeningLineError("bad_uci", `ply ${i + 1} (${raw}) is not a UCI move`, i + 1);
    return plyOf(chess, { from: uci.slice(0, 2), to: uci.slice(2, 4), ...(uci.length === 5 ? { promotion: uci[4] } : {}) }, i);
  });
}

/** The UCI tokens of a stored `drillLine` ("e2e4 e7e5 …"); null/blank → null. */
export function drillLineUcis(drillLine: string | null | undefined): string[] | null {
  const t = drillLine?.trim();
  return t ? t.split(/\s+/) : null;
}

/** True when `drillUcis` starts with every ply of `pgnUcis` (and is at least as long). */
export function extendsLine(pgnUcis: readonly string[], drillUcis: readonly string[]): boolean {
  return drillUcis.length >= pgnUcis.length && pgnUcis.every((u, i) => drillUcis[i]?.toLowerCase() === u.toLowerCase());
}

/**
 * `moveNotes` as an array of notes; anything else → []. The column holds MoveNotesV1 (`{v: 1, notes: string[]}`,
 * @repo/db/json move-notes.ts, written by J8's enrich step); a bare array is accepted too.
 */
export function notesOf(moveNotes: unknown): (string | null)[] {
  const list = Array.isArray(moveNotes)
    ? moveNotes
    : moveNotes !== null && typeof moveNotes === "object" && Array.isArray((moveNotes as { notes?: unknown }).notes)
      ? ((moveNotes as { notes: unknown[] }).notes)
      : null;
  if (!list) return [];
  return list.map((n) => (typeof n === "string" && n.trim() ? n : null));
}

/** The idea of ply index `i`: its note, else "Book move." inside the opening's own moves, else null. */
export function ideaAt(notes: readonly (string | null)[], i: number, pgnPlies: number): string | null {
  return notes[i] ?? (i < pgnPlies ? BOOK_MOVE_IDEA : null);
}

export function isDrillable(plies: number): boolean {
  return plies >= DRILL_MIN_PLIES;
}

/**
 * The drill of an opening row (`openings.pgn`, `.drillLine`, `.moveNotes`). Throws `OpeningLineError` when the pgn
 * does not replay, the drill line is not legal UCI, or it does not extend the pgn.
 */
export function buildDrill(opening: { pgn: string; drillLine?: string | null; moveNotes?: unknown }): OpeningDrill {
  const pgnPlies = replaySans(pgnSans(opening.pgn));
  if (pgnPlies.length === 0) throw new OpeningLineError("empty_line", "the opening has no moves");
  const drill = drillLineUcis(opening.drillLine);
  let plies = pgnPlies;
  if (drill) {
    if (!extendsLine(pgnPlies.map((p) => p.uci), drill)) {
      throw new OpeningLineError("drill_line_not_extending", "drillLine does not start with the opening's own moves");
    }
    plies = replayUcis(drill);
  }
  const notes = notesOf(opening.moveNotes);
  return {
    startFen: STANDARD_START_FEN,
    plies,
    ideas: plies.map((_, i) => ideaAt(notes, i, pgnPlies.length)),
    userColor: userColorOf(pgnPlies.length),
    pgnPlies: pgnPlies.length,
    drillable: isDrillable(plies.length),
  };
}

/** "1.e4 e5 2.Nf3 Nc6 3.Bc4" from SANs (the first `max` plies; from White's first move). */
export function formatLine(sans: readonly string[], max: number = sans.length): string {
  return sans
    .slice(0, max)
    .map((san, i) => (i % 2 === 0 ? `${i / 2 + 1}.${san}` : san))
    .join(" ");
}

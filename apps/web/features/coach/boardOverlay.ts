// What the coach's board shows (phase-07 plan §4.2.2, §4.2.4): the position before the move under discussion, the last
// move, the WhatIfMarker for a what-if question, the arrows and squares of an answer the member chose to "Show on
// board", the side that may play a what-if move, and the board's accessible name. Pure (chess.js only, which the board
// needs for legal targets anyway): `CoachScreen` passes the result straight into `Board`.
//
// Colours are the DS tokens the review already uses (features/review/moments.ts): the best-move green `mq-best` for the
// engine's line (`pv-1`), `pv-2` for a second line, the DS default arrow for a neutral move (the what-if marker), and
// `cb-bad` for a move that loses material. Annotation squares get the yellow highlight.
import { Chess, type Move, type Square as ChessSquare } from "chess.js";
import type { Annotation, PlyView } from "@repo/contracts/http/coach";
import type { BoardArrow, Sq } from "@/components/board/types";

export const ARROW_TONE_COLOURS: Record<Annotation["arrows"][number]["tone"], string> = {
  "pv-1": "mq-best",
  "pv-2": "pv-2",
  neutral: "arrow-default",
  bad: "cb-bad",
};

/** The highlight an annotation square gets. */
export const ANNOTATION_SQUARE = "yellow";

export interface CoachBoardView {
  fen: string;
  orientation: "w" | "b";
  /** The side that may play a what-if move, or null (busy, limited, paywall, offline, not ready). */
  mover: "w" | "b" | null;
  lastMove: readonly [Sq, Sq] | null;
  check: Sq | null;
  arrows: BoardArrow[];
  highlights: Partial<Record<Sq, string>>;
  /** The board's aria-label. */
  label: string;
}

const SQ = /^[a-h][1-8]$/;
const isSq = (s: string): s is Sq => SQ.test(s);

/** "Position after 18…Bg3, White to move. Play a move to ask what if." (the boards' aria-label). */
export function boardLabel(positionLabel: string, canMove: boolean): string {
  const [where = positionLabel, who] = positionLabel.split(" · ");
  const lead = /^(?:after|before)\b/i.test(where) ? `Position ${where.charAt(0).toLowerCase()}${where.slice(1)}` : where;
  const base = who ? `${lead}, ${who}.` : `${lead}.`;
  return canMove ? `${base} Play a move to ask what if.` : base;
}

/** The king in check in a position, if any (the board's check ring). */
export function checkSquare(fen: string): Sq | null {
  try {
    const chess = new Chess(fen);
    if (!chess.inCheck()) return null;
    const turn = chess.turn();
    for (const row of chess.board()) {
      for (const cell of row) if (cell && cell.type === "k" && cell.color === turn && isSq(cell.square)) return cell.square;
    }
  } catch {
    // A position the server sent is always legal; a bad one just gets no ring.
  }
  return null;
}

export function coachBoardView(input: {
  plyView: PlyView;
  mover: "w" | "b" | null;
  whatIf: { uci: string } | null;
  shown: { annotation: Annotation } | null;
}): CoachBoardView {
  const { position } = input.plyView;
  const arrows: BoardArrow[] = [];
  const highlights: Partial<Record<Sq, string>> = {};
  if (input.whatIf) {
    const from = input.whatIf.uci.slice(0, 2);
    const to = input.whatIf.uci.slice(2, 4);
    if (isSq(from) && isSq(to)) arrows.push({ from, to, color: ARROW_TONE_COLOURS.neutral });
  }
  if (input.shown) {
    for (const a of input.shown.annotation.arrows) {
      if (!isSq(a.from) || !isSq(a.to)) continue;
      if (arrows.some((x) => x.from === a.from && x.to === a.to)) continue;
      arrows.push({ from: a.from, to: a.to, color: ARROW_TONE_COLOURS[a.tone] });
    }
    for (const sq of input.shown.annotation.squares) if (isSq(sq)) highlights[sq] = ANNOTATION_SQUARE;
  }
  const last = position.lastMove;
  return {
    fen: position.fen,
    orientation: position.orient,
    mover: input.mover,
    lastMove: last && isSq(last.from) && isSq(last.to) ? [last.from, last.to] : null,
    check: checkSquare(position.fen),
    arrows,
    highlights,
    label: boardLabel(position.label, input.mover !== null),
  };
}

/** Legal targets per square for the side to move (the Board's `dests`), computed once per position. */
export function coachDests(fen: string): (from: Sq) => Sq[] {
  const map = new Map<string, Sq[]>();
  try {
    for (const m of new Chess(fen).moves({ verbose: true }) as Move[]) {
      const list = map.get(m.from) ?? [];
      if (isSq(m.to) && !list.includes(m.to)) list.push(m.to);
      map.set(m.from, list);
    }
  } catch {
    // No moves from an unreadable position.
  }
  return (from) => map.get(from) ?? [];
}

/**
 * A move played on the coach's board as a what-if question (§4.2.4): its UCI, its SAN (chess.js, never parsed out of
 * text) and the question "What if Nd5?". Null for an illegal move (the board shakes and says why).
 */
export function whatIfAsk(
  fen: string,
  move: { from: string; to: string; promotion?: string },
): { uci: string; san: string; question: string } | null {
  try {
    const chess = new Chess(fen);
    const m = chess.move({ from: move.from as ChessSquare, to: move.to as ChessSquare, promotion: move.promotion });
    const uci = `${m.from}${m.to}${m.promotion ?? ""}`;
    return { uci, san: m.san, question: `What if ${m.san}?` };
  } catch {
    return null;
  }
}

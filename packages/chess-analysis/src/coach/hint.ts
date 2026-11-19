// Hint templates (phase-07 plan §8.12, CO-6): two levels of help for a position with a known best move, written from
// chess.js facts only, so every hint is true by construction (and passes the verifier, see hint.test.ts).
//
//   level 1  "Look at your {piece} on {from}."                         highlight [from]
//   level 2  "{SAN} {motif phrase}."  e.g. "Rxf5 wins the loose bishop on f5."   highlight [from, to]
//            or, with no motif, "{SAN} is the engine’s move here."
//
// The motif phrase, in order: mate ("Qh7# is mate."), a fork ("forks the king and the rook"), taking a piece that has
// no defender ("wins the loose bishop on f5"), a quiet promotion, winning material by exchange ("wins a piece",
// "wins material"), a check, a pin. Invalid input is refused with the contract's codes: a
// FEN chess.js rejects → `illegal_position`; a best move that is not legal in it → `illegal_moves`.
//
// Pure: chess.js only.

import { Chess, type Square } from "chess.js";
import type { PieceType } from "../board";
import type { Color } from "../codec";
import { article, PIECE_NAME } from "../text/facts";
import { exchangeGainFast, forkTargets, isUndefended, pieceAt, pinsIn } from "../verify/positions";

export type HintLevel = 1 | 2;

/** The contract's `CoachHintResponse` minus `verified` (the route sets it). */
export interface HintView {
  text: string;
  highlight: string[];
}

export type HintResult = { ok: true; hint: HintView } | { ok: false; code: "illegal_position" | "illegal_moves" };

/** CoachHintResponse.text is ≤ 200 characters. */
export const HINT_TEXT_MAX = 200;

/** Exchange gains with a name; any other gain "wins material". */
const MATERIAL_WORDS: Readonly<Record<number, string>> = {
  1: "a pawn",
  3: "a piece",
  5: "a rook",
  9: "the queen",
};

function targetNames(fen: string, squares: readonly string[]): string {
  const names = squares
    .map((sq) => pieceAt(fen, sq))
    .filter((p): p is { type: PieceType; color: Color } => !!p)
    .sort((a, b) => (a.type === "k" ? -1 : b.type === "k" ? 1 : 0))
    .map((p) => `the ${PIECE_NAME[p.type]}`);
  return names.length <= 2 ? names.join(" and ") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/** The level-2 motif phrase of a legal move, or null when nothing stands out. */
export function motifPhrase(fen: string, uci: string): string | null {
  const chess = new Chess(fen);
  const move = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
  if (move.san.endsWith("#")) return "is mate";
  const targets = forkTargets(move.after, move.to);
  if (targets.length >= 2 && move.piece !== "k") return `forks ${targetNames(move.after, targets)}`;
  if (move.captured && !move.isEnPassant() && isUndefended(fen, move.to)) {
    return `wins the loose ${PIECE_NAME[move.captured as PieceType]} on ${move.to}`;
  }
  if (move.promotion && !move.captured) return `promotes to ${article(PIECE_NAME[move.promotion as PieceType])}`;
  const gain = exchangeGainFast(fen, uci) ?? 0;
  if (gain > 0) return `wins ${MATERIAL_WORDS[gain] ?? "material"}`;
  if (move.san.endsWith("+")) return "gives check";
  const pin = pinsIn(move.after).find((p) => p.pinner === move.to);
  if (pin) {
    const pinned = pieceAt(move.after, pin.pinned);
    if (pinned) return `pins the ${PIECE_NAME[pinned.type]} on ${pin.pinned}`;
  }
  return null;
}

/** The hint of one level for a position and its best move (§8.12). */
export function hintText(input: { fen: string; bestUci: string; level: HintLevel }): HintResult {
  let chess: Chess;
  try {
    chess = new Chess(input.fen);
  } catch {
    return { ok: false, code: "illegal_position" };
  }
  const from = input.bestUci.slice(0, 2);
  const to = input.bestUci.slice(2, 4);
  let san: string;
  try {
    san = chess.move({ from, to, promotion: input.bestUci[4] }).san;
  } catch {
    return { ok: false, code: "illegal_moves" };
  }
  chess.undo();
  if (input.level === 1) {
    const piece = chess.get(from as Square);
    if (!piece) return { ok: false, code: "illegal_moves" };
    return { ok: true, hint: { text: `Look at your ${PIECE_NAME[piece.type as PieceType]} on ${from}.`, highlight: [from] } };
  }
  const phrase = motifPhrase(input.fen, input.bestUci);
  const text = phrase ? `${san} ${phrase}.` : `${san} is the engine’s move here.`;
  return { ok: true, hint: { text: text.slice(0, HINT_TEXT_MAX), highlight: [from, to] } };
}

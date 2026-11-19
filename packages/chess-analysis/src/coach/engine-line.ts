// The engine-line fallback (phase-07 plan §8.11): when the coach can't give a verified answer it shows the engine's
// best line instead, rendered "19.Rxf5 Bh2+ 20.Kh1 (+2.7)". No LLM and no live engine for game positions: the line
// comes from `game_analyses.lines[ply]` (or the stored best move), or from the what-if tool line. It is part of the
// ply view, so the client can show it with no server call.
//
// The shape is the contract's `EngineLine` (`CT/http/coach.ts`): fen, moveNo, sideToMove, san (1–8), uci, evalText.
// Pure: chess.js only.

import { Chess } from "chess.js";
import type { Color } from "../codec";
import { formatEval } from "./words";

/** At most 3 full moves (§8.11). */
export const ENGINE_LINE_MAX_PLIES = 6;

export interface EngineLineView {
  fen: string;
  /** Full-move number of the first move. */
  moveNo: number;
  sideToMove: Color;
  san: string[];
  uci: string[];
  /** "+2.7", "−0.6", "M3", "−M2" (White's view). */
  evalText: string;
}

/**
 * The line from `fen` (the legal prefix of `pvUci`, at most ENGINE_LINE_MAX_PLIES), with the eval of the line
 * (stored encoding, White POV). Null when no move of the line is legal (or the FEN is not valid).
 */
export function engineLine(fen: string, pvUci: readonly string[], evalStored: number): EngineLineView | null {
  let chess: Chess;
  try {
    chess = new Chess(fen);
  } catch {
    return null;
  }
  const sideToMove = chess.turn() as Color;
  const moveNo = Number(fen.trim().split(/\s+/)[5] ?? "1") || 1;
  const san: string[] = [];
  const uci: string[] = [];
  for (const m of pvUci.slice(0, ENGINE_LINE_MAX_PLIES)) {
    try {
      const mv = chess.move({ from: m.slice(0, 2), to: m.slice(2, 4), promotion: m[4] });
      san.push(mv.san);
      uci.push(`${mv.from}${mv.to}${mv.promotion ?? ""}`);
    } catch {
      break;
    }
  }
  if (san.length === 0) return null;
  return { fen, moveNo, sideToMove, san, uci, evalText: formatEval(evalStored) };
}

/** The numbered move text: "19.Rxf5 Bh2+ 20.Kh1", "19…Bh7 20.Rf3 Qd6". */
export function engineLineMoves(line: Pick<EngineLineView, "moveNo" | "sideToMove" | "san">): string {
  const parts: string[] = [];
  let no = line.moveNo;
  let white = line.sideToMove === "w";
  line.san.forEach((s, k) => {
    if (white) parts.push(`${no}.${s}`);
    else parts.push(k === 0 ? `${no}…${s}` : s);
    if (!white) no++;
    white = !white;
  });
  return parts.join(" ");
}

/** "19.Rxf5 Bh2+ 20.Kh1 (+2.7)". */
export function engineLineText(line: EngineLineView): string {
  return `${engineLineMoves(line)} (${line.evalText})`;
}

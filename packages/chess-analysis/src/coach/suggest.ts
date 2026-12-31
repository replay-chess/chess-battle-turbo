// Suggested questions (phase-07 plan §8.7, §4.3): deterministic templates from the review, free and safe (no LLM).
//
// Game scope, in this order, at most 4:
//   why_marked    the member's move at `ply` is INACCURACY, MISTAKE, MISS or BLUNDER   "Why was 19.Qd2 a miss?"
//   why_good      the member's move at `ply` is BRILLIANT or GREAT                      "Why was 16.Qb8+ brilliant?"
//   plan          always                                                                "What’s the plan here?"
//   threat        a piece of the side to move hangs (the opponent threatens to take it) "What is Black threatening?"
//   legend_style  the caller passes a legend (flag `coach-legend-chip` on)              "What would Tal play?"
//   what_if       a tempting move that loses material by static exchange               "What if Nd5?"
//
// `what_if`: the plan's first source, "an alternative in lines[ply][1] that loses ≥ 10 Win%", needs a MultiPV-2
// eval per ply that `game_analyses.lines` does not store (it keeps only the alternatives within 2 Win% of the best),
// so the chip uses the plan's second source, a legal move that loses material by static exchange: captures first,
// then the move that attacks the most enemy material (the tempting one: the values of the pieces it hits, kings
// aside), ties to the smaller loss, then UCI order. For the design game at ply 36 this is Nd5 (it hits the queen on
// c7 and the knight on f6, and drops the knight to either capture), the board's chip.
//
// General scope (§4.3), at most 4: "Why did I lose my last game?" (last game lost), "What should I study this
// week?" (a P6 weakness snapshot exists), "Explain the {opening}" (last game's opening known), "What was my best move
// this week?" (a BRILLIANT or GREAT move this week).
//
// Pure: chess.js only.

import { Chess, type Square } from "chess.js";
import { PIECE_VALUE, type PieceType } from "../board";
import { J, moveLabel, type Color } from "../codec";
import { article, COLOR_NAME } from "../text/facts";
import { exchangeGainFast, isHanging } from "../verify/positions";
import { ERROR_CODES, judgementName, PRAISE_CODES } from "./words";

/** The contract's `PlyView.suggestions[]` / CO-8 item. */
export interface Suggestion {
  key: string;
  label: string;
}

export const MAX_SUGGESTIONS = 4;
export const SUGGESTION_LABEL_MAX = 80;

export const PLAN_LABEL = "What’s the plan here?";

export interface GameSuggestInput {
  /** The position before `ply`. */
  fen: string;
  ply: number;
  startPly: number;
  /** SAN of the move played at `ply`, or null at the final position. */
  san: string | null;
  /** JudgementCode of that move (0 = ungraded). */
  judgement: number;
  /** Whether the move at `ply` is the member's. */
  userMove: boolean;
  /** UCI of the played move and the best move (excluded from the what-if). */
  playedUci: string | null;
  bestUci: string | null;
  /** The legend to ask about, only when the `coach-legend-chip` flag is on and the game qualifies. */
  legendName?: string | null;
}

/** "Why was 19.Qd2 a miss?", "Why was 16.Qb8+ brilliant?", "Why was 26.Rd1 a great move?". */
export function whyLabel(moveText: string, code: number): string | null {
  const name = judgementName(code);
  if (!name) return null;
  if (code === J.BRILLIANT) return `Why was ${moveText} brilliant?`;
  if (code === J.GREAT) return `Why was ${moveText} a great move?`;
  if (!ERROR_CODES.has(code)) return null;
  return `Why was ${moveText} ${article(name.toLowerCase())}?`;
}

interface WhatIfCandidate {
  uci: string;
  san: string;
  capture: boolean;
  lure: number;
}

/** The what-if move of a position (see the header), or null. */
export function whatIfCandidate(fen: string, exclude: readonly (string | null)[]): { uci: string; san: string } | null {
  let chess: Chess;
  try {
    chess = new Chess(fen);
  } catch {
    return null;
  }
  const mover = chess.turn() as Color;
  const cands: WhatIfCandidate[] = [];
  for (const m of chess.moves({ verbose: true })) {
    const uci = `${m.from}${m.to}${m.promotion ?? ""}`;
    if (exclude.includes(uci) || m.piece === "k" || m.piece === "p" || m.promotion) continue;
    const after = new Chess(m.after);
    // Only a move onto a square the opponent attacks can lose material by exchange.
    if (after.attackers(m.to, mover === "w" ? "b" : "w").length === 0) continue;
    let lure = 0;
    for (const row of after.board()) {
      for (const cell of row) {
        if (!cell || cell.color === mover || cell.type === "k") continue;
        if (after.attackers(cell.square as Square, mover).includes(m.to)) lure += PIECE_VALUE[cell.type as PieceType];
      }
    }
    if (m.captured || lure >= 3) cands.push({ uci, san: m.san, capture: !!m.captured, lure });
  }
  // Rank by (capture, lure); the static exchange (the costly part) is computed only group by group, and the first
  // group with a losing move gives the pick (smallest loss, then UCI order): the same result as ranking all of them.
  cands.sort((a, b) => Number(b.capture) - Number(a.capture) || b.lure - a.lure);
  for (let i = 0; i < cands.length; ) {
    let j = i;
    while (j < cands.length && cands[j]!.capture === cands[i]!.capture && cands[j]!.lure === cands[i]!.lure) j++;
    const losing = cands
      .slice(i, j)
      .map((c) => ({ c, gain: exchangeGainFast(fen, c.uci) }))
      .filter((x): x is { c: WhatIfCandidate; gain: number } => x.gain !== null && x.gain < 0)
      .sort((a, b) => b.gain - a.gain || (a.c.uci < b.c.uci ? -1 : a.c.uci > b.c.uci ? 1 : 0));
    if (losing[0]) return { uci: losing[0].c.uci, san: losing[0].c.san };
    i = j;
  }
  return null;
}

/** Whether a piece of the side to move hangs (the `threat` chip). */
export function sideToMoveHangs(fen: string): boolean {
  const chess = new Chess(fen);
  const stm = chess.turn();
  for (const row of chess.board()) {
    for (const cell of row) if (cell && cell.color === stm && cell.type !== "k" && isHanging(fen, cell.square)) return true;
  }
  return false;
}

/** The game-scope chips (see the header). */
export function gameSuggestions(input: GameSuggestInput): Suggestion[] {
  const out: Suggestion[] = [];
  const moveText = input.san ? `${moveLabel(input.ply, input.startPly)}${input.san}` : null;
  if (moveText && input.userMove && ERROR_CODES.has(input.judgement)) {
    const label = whyLabel(moveText, input.judgement);
    if (label) out.push({ key: "why_marked", label });
  } else if (moveText && input.userMove && PRAISE_CODES.has(input.judgement)) {
    const label = whyLabel(moveText, input.judgement);
    if (label) out.push({ key: "why_good", label });
  }
  out.push({ key: "plan", label: PLAN_LABEL });
  let stm: Color = "w";
  try {
    stm = new Chess(input.fen).turn() as Color;
  } catch {
    return out.slice(0, MAX_SUGGESTIONS);
  }
  if (sideToMoveHangs(input.fen)) out.push({ key: "threat", label: `What is ${COLOR_NAME[stm === "w" ? "b" : "w"]} threatening?` });
  if (input.legendName) out.push({ key: "legend_style", label: `What would ${input.legendName} play?`.slice(0, SUGGESTION_LABEL_MAX) });
  if (out.length < MAX_SUGGESTIONS) {
    const w = whatIfCandidate(input.fen, [input.playedUci, input.bestUci]);
    if (w) out.push({ key: "what_if", label: `What if ${w.san}?` });
  }
  return out.slice(0, MAX_SUGGESTIONS);
}

export interface GeneralSuggestInput {
  /** The member's result in the last analysed game. */
  lastResult: "win" | "loss" | "draw" | null;
  /** A P6 weakness snapshot (READY with rows, or Preliminary) exists and the `weakness` flag is on (web lib/coach/weakness.server.ts). */
  hasWeakness: boolean;
  /** The last game's opening name (ECO table), or null. */
  lastOpening: string | null;
  /** A BRILLIANT or GREAT move by the member in the last 7 days. */
  bestMoveThisWeek: boolean;
}

/** "Explain the Italian Game" from "Italian Game: Two Knights Defense". */
export function openingFamily(name: string | null): string | null {
  const family = name?.split(/[:,]/)[0]?.trim();
  return family ? family : null;
}

/** The general-scope chips (§4.3). */
export function generalSuggestions(input: GeneralSuggestInput): Suggestion[] {
  const out: Suggestion[] = [];
  if (input.lastResult === "loss") out.push({ key: "lost_last", label: "Why did I lose my last game?" });
  if (input.hasWeakness) out.push({ key: "study_week", label: "What should I study this week?" });
  const family = openingFamily(input.lastOpening);
  if (family) out.push({ key: "explain_opening", label: `Explain the ${family}`.slice(0, SUGGESTION_LABEL_MAX) });
  if (input.bestMoveThisWeek) out.push({ key: "best_move_week", label: "What was my best move this week?" });
  return out.slice(0, MAX_SUGGESTIONS);
}

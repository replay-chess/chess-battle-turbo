// The coach's facts packet (phase-07 plan §8.2, research §13.3) and the verifier scope built from the same inputs.
//
// The packet is built only from database rows and chess.js, never from text a user typed: the game block (cached,
// identical bytes for every question about one game), the turn block (one question), and the general-thread block.
// D15: no player names and no PGN header text ever reach it. The input types below carry no name field at all; the
// opening comes from our ECO table (an ECO code is kept only when it matches ^[A-E]\d\d$, a name only when it is
// plain words), the time class is the parsed `TimeClass` column and the end of the game is the `GameEndMethod`
// enum. Every key uses the database column names (`endMethod`, critique-consistency 7.6).
//
// `buildVerifyScope` turns the same inputs into the verifier's scope (verify/positions.ts): the game as a `game`
// line, stored PVs and best moves as `engine` lines, tool results as `tool` lines and the what-if as a `whatif`
// line, so the facts the model sees and the facts its sentences are checked against can never differ.
//
// Pure: chess.js only; deterministic (sorted keys through prompt-blocks.ts `stableStringify`, no clock).

import { Chess } from "chess.js";
import { materialBalance, type PieceType } from "../board";
import { decodeMove, evalFor, isMateEval, J, moveLabel, moverAt, type Color, type JudgementCode } from "../codec";
import { divide, type Division } from "../divider";
import { replayUci, type Replay } from "../replay";
import { sanOrNull } from "../text/facts";
import { decisivePly } from "../text/why";
import { endedBy, endingSentence } from "../text/ending";
import {
  attackersOf,
  defendersOf,
  exchangeGainFast,
  forkTargets,
  guardsOf,
  isHanging,
  materialDeltas,
  pieceAt,
  pinsIn,
  type MotifFact,
  type ScopeLine,
  type VerifyScope,
} from "../verify/positions";
import { evalPhrase, evalWords, formatEval, judgementName, severityWord, winLoss, type JudgementName } from "./words";

/* ------------------------------------------------------------------------------------------------------------ */
/* Inputs                                                                                                       */
/* ------------------------------------------------------------------------------------------------------------ */

/** One `game_analyses.lines` entry (LinesV1): the best line (UCI, space separated), the near-best alternatives. */
export interface StoredLineInput {
  pv: string;
  alts: readonly string[];
  d: number;
  /** Round 10 (item 5): the eval of this line when the coach searched it for the question (White's view, cp/mate). */
  e?: number;
}

/** The `TimeClass` column values. */
export const TIME_CLASSES = ["BULLET", "BLITZ", "RAPID", "CLASSICAL", "DAILY", "UNTIMED"] as const;

/**
 * One finished, analysed game from one member's side: `games` (startingFen, startPly, moves, timeClass, endMethod),
 * `game_analyses` (evals, best, judgements, lines, division), `game_players` (colour, result, rating), the ECO row
 * of the opening, and the member's `player_reviews` (moments, bestPly, progress.planChips). No names.
 */
export interface CoachGameInput {
  startFen: string;
  startPly: number;
  /** UCI from startFen (`games.moves` split on spaces). */
  moves: readonly string[];
  /** Stored evals of positions 0 … n (White POV). */
  evals: readonly number[];
  /** MoveCode of the best move per position (0 = unknown). */
  best: readonly number[];
  /** JudgementCode per ply. */
  judgements: readonly number[];
  /** LinesV1 (flagged plies only), or null. */
  lines: Readonly<Record<string, StoredLineInput>> | null;
  userColor: Color;
  result: "win" | "loss" | "draw" | null;
  /** `GameEndMethod` (RESIGNATION, CHECKMATE …). */
  endMethod: string | null;
  /** `TimeClass` (RAPID …). */
  timeClass: string | null;
  /** From the openings (ECO) table only. */
  opening: { eco: string | null; name: string | null } | null;
  userRating: number | null;
  /** Key moments of the member's review (`content.moments[].ply`). */
  moments: readonly { ply: number }[];
  /** `content.bestPly` (the clean game's best decision). */
  bestPly?: number | null;
  /** `progress.planChips`: the plan chip the member picked per moment ply. */
  planChips?: Readonly<Record<string, string>> | null;
  /**
   * Round 7: the authored notes of the game's opening (Phase 8's `openings.moveNotes`, from content/openings/notes),
   * quoted verbatim with their source by the coach; null when the openings library has none for this opening.
   */
  openingNotes?: { opening: string; notes: readonly string[] } | null;
  /** `game_analyses` middlegamePly / endgamePly; computed from the moves when absent. */
  division?: Division | null;
}

/** The what-if pre-run (§8.6): the move, the engine's reply line after it and the eval after it. */
export interface WhatIfInput {
  uci: string;
  /** UCI, from the position after the what-if move. */
  replyPv: readonly string[];
  /** Stored eval (White POV) after the what-if move, or null when the engine did not answer. */
  eval: number | null;
}

export type QuestionKind = "chip" | "typed" | "whatif" | "explain";

export interface TurnInput {
  /** The ply under discussion: the board shows the position before it. */
  ply: number;
  question: { kind: QuestionKind; text: string };
  whatIf?: WhatIfInput | null;
}

/** A tool result as the ask pipeline received it (§7.6). */
export type ToolResultInput =
  | { kind: "analyse"; fen: string; lines: readonly { uci: readonly string[]; eval: number }[] }
  | { kind: "play"; fen: string; uci: readonly string[]; evalAfter?: number | null };

/* ------------------------------------------------------------------------------------------------------------ */
/* Output                                                                                                       */
/* ------------------------------------------------------------------------------------------------------------ */

export interface KeyMomentFact {
  ply: number;
  san: string;
  label: JudgementName | null;
  best: string | null;
  bestLine: string[];
  evalBefore: string;
  evalAfter: string;
}

export interface GameFacts {
  v: 1;
  kind: "game_facts";
  game: {
    userColor: "white" | "black";
    result: "win" | "loss" | "draw" | null;
    endMethod: string | null;
    /**
     * FIX-C (two-player test): how the game ended, said from this member's side ("You resigned.", "Your opponent left
     * the game and did not come back, so you won."), and who brought it about. Null when it cannot be said truthfully.
     */
    ending: string | null;
    endedBy: "you" | "your opponent" | null;
    timeClass: string | null;
    opening: { eco: string | null; name: string } | null;
    ratingBand: string | null;
    opponent: "your opponent";
  };
  /** The move list with the graded plies near key moments annotated. */
  plies: string;
  keyMoments: KeyMomentFact[];
  phases: { opening: string; middlegame: string; endgame: string };
  counts: { you: Partial<Record<JudgementName, number>>; opponent: Partial<Record<JudgementName, number>> };
  allowedOpenings: string[];
}

export interface PieceFact {
  piece: string;
  color: "white" | "black";
  attackers: string[];
  defenders: string[];
}

export interface Motif {
  code: MotifFact["code"];
  piece?: string;
  square?: string;
  attackers?: string[];
  defenders?: string[];
  targets?: string[];
  gain?: number;
}

export interface TurnFacts {
  v: 1;
  kind: "turn_facts";
  position: {
    fen: string;
    sideToMove: "white" | "black";
    pieces: { white: string[]; black: string[] };
    lastMove: { san: string; uci: string } | null;
    evalWords: string | null;
    evalNum: string | null;
    inCheck: boolean;
    legalMoveCount: number;
    hanging: PieceFact[];
  };
  move: {
    ply: number;
    san: string;
    judgement: JudgementName | null;
    severityWord: string | null;
    evalBefore: string | null;
    evalAfter: string | null;
    winLossPct: number | null;
  } | null;
  best: { san: string; pvSan: string[]; evalAfter: string | null; evalNum: string | null; motifs: Motif[] } | null;
  refutation: { pvSan: string[] } | null;
  alternatives: { san: string; evalWords: string | null }[];
  whatIf: {
    san: string;
    legal: boolean;
    pvSan: string[];
    evalWords: string | null;
    evalNum: string | null;
    material: string;
  } | null;
  userIntent: string | null;
  allowedMoves: string[];
  allowedOpenings: string[];
  question: { kind: QuestionKind; text: string };
  /**
   * FIX-C: the same facts, labelled so a claim can only be made the checkable way: who plays each move ("you" or
   * "your opponent"), every eval as a number from White's view WITH the words from the member's view, the move
   * played vs the engine's move, whole lines with move numbers, the pins, attackers and real defenders of the
   * squares in play, and where the game was decided.
   */
  labelled?: LabelledFacts;
}

export interface LabelledMove {
  move: string;
  by: "you" | "your opponent";
  judgement?: JudgementName | null;
  evalBefore?: string | null;
  evalAfter?: string | null;
}

export interface LabelledFacts {
  you: "white" | "black";
  toMove: "you" | "your opponent";
  /** The move that led to the asked position (the board shows the position after it). */
  lastMove: (LabelledMove & { engineBest: (LabelledMove & { line: string }) | null }) | null;
  /** The move played from the asked position. */
  movePlayed: LabelledMove | null;
  /** The engine's whole stored line from the asked position (move numbers, both sides). */
  bestLine: { by: "you" | "your opponent"; line: string; evalAfterFirstMove: string | null; material: string; materialSteps?: string[] } | null;
  /** The engine's whole stored line after the move played (why it was answered). */
  replyLine: { by: "you" | "your opponent"; line: string; material: string; materialSteps?: string[] } | null;
  /** FIX-C round 5: the side to move is in check, and from what ("you are in check from Qb1"). */
  check: string | null;
  /** Pins in the asked position and after the first moves above ("Be4 pins Nf3 to Kg2"). */
  pins: { where: string; pins: string[] }[];
  /** Attackers and the defenders that can legally recapture, for the squares the moves above touch. */
  squares: { square: string; piece: string; attackers: string[]; defenders: string[]; pinnedDefenders?: string[]; attacks: string[] }[];
  /** Where the game was decided (only these moves may be called game-deciding). */
  story: { result: "win" | "loss" | "draw" | null; endMethod: string | null; decidedBy: string | null; keyMoments: string[] };
  /** Opening facts, when the question is about the opening or the position is early. */
  opening: { name: string; eco: string | null; bookMoves: string; leftBookAt: string | null } | null;
  /** The question asks for a line move by move: cover every move of bestLine. */
  wholeLine: boolean;
}

/* ------------------------------------------------------------------------------------------------------------ */
/* Helpers                                                                                                      */
/* ------------------------------------------------------------------------------------------------------------ */

const ECO_RE = /^[A-E]\d\d$/;
const SAFE_TEXT_RE = /^[\w À-ÿ'’,.:()/-]{1,60}$/;
const INSTRUCTION_RE = /\b(?:ignore|system|prompt|instructions?|disregard|developer)\b/i;
/** Short label text from our own tables (themes, plan labels) that may enter the general facts. */
function safeText(s: string | null | undefined): s is string {
  return !!s && SAFE_TEXT_RE.test(s) && !INSTRUCTION_RE.test(s) && !/https?:|www\./i.test(s);
}
const OPENING_NAME_RE = /^[A-Za-z0-9À-ÿ' ’,.:()/-]{2,80}$/;
/** The question is the only free text in the packet (§11.2): 500 characters, no control or bidi characters. */
export const QUESTION_MAX = 500;

/** The opening as the facts may carry it (D15), or null. */
export function cleanOpening(o: CoachGameInput["opening"]): { eco: string | null; name: string } | null {
  if (!o?.name) return null;
  const name = o.name.trim();
  if (!OPENING_NAME_RE.test(name) || INSTRUCTION_RE.test(name) || /https?:|www\./i.test(name)) return null;
  return { eco: o.eco && ECO_RE.test(o.eco) ? o.eco : null, name };
}

/** The opening names V8 accepts: the full name, each part around ":" or ",", and each part without its last word. */
export function allowedOpeningsOf(name: string | null | undefined): string[] {
  if (!name) return [];
  const out: string[] = [];
  const add = (s: string) => {
    const t = s.trim();
    if (t && !out.includes(t)) out.push(t);
  };
  add(name);
  for (const part of name.split(/[:,]/)) {
    add(part);
    const words = part.trim().split(/\s+/);
    if (words.length > 1 && /^(?:Defen[cs]e|Gambit|Opening|Attack|Variation|Game|System|Countergambit)$/.test(words.at(-1)!)) {
      add(words.slice(0, -1).join(" "));
    }
  }
  return out;
}

/** "1100-1300" for a rating, in 200-point bands centred on the hundreds. */
export function ratingBand(r: number | null): string | null {
  if (r === null || !Number.isFinite(r) || r <= 0) return null;
  const lo = Math.floor((r - 100) / 200) * 200 + 100;
  return `${lo}-${lo + 200}`;
}

/** Strips control, zero-width and bidi characters, collapses whitespace and caps the length (§11.2). */
export function cleanQuestion(text: string): string {
  let out = "";
  for (const ch of text) {
    const c = ch.codePointAt(0) ?? 0;
    const hidden =
      c < 0x20 ||
      (c >= 0x7f && c <= 0x9f) ||
      (c >= 0x200b && c <= 0x200f) ||
      (c >= 0x202a && c <= 0x202e) ||
      (c >= 0x2060 && c <= 0x2069) ||
      c === 0xfeff;
    out += hidden ? " " : ch;
  }
  return out.replace(/\s+/g, " ").trim().slice(0, QUESTION_MAX);
}

const COLOR_WORD: Readonly<Record<Color, "white" | "black">> = { w: "white", b: "black" };
const PIECE_ORDER: readonly PieceType[] = ["k", "q", "r", "n", "b", "p"];

function pieceLabel(type: PieceType, sq: string): string {
  return `${type.toUpperCase()}${sq}`;
}

function piecesOfFen(fen: string): { white: string[]; black: string[] } {
  const chess = new Chess(fen);
  const all: { color: Color; type: PieceType; sq: string }[] = [];
  for (const row of chess.board()) {
    for (const cell of row) if (cell) all.push({ color: cell.color as Color, type: cell.type as PieceType, sq: cell.square });
  }
  const list = (c: Color) =>
    all
      .filter((p) => p.color === c)
      .sort((a, b) => PIECE_ORDER.indexOf(a.type) - PIECE_ORDER.indexOf(b.type) || (a.sq < b.sq ? -1 : a.sq > b.sq ? 1 : 0))
      .map((p) => pieceLabel(p.type, p.sq));
  return { white: list("w"), black: list("b") };
}

function labelled(fen: string, squares: readonly string[]): string[] {
  return squares
    .map((sq) => {
      const p = pieceAt(fen, sq);
      return p ? pieceLabel(p.type, sq) : sq;
    })
    .sort();
}

/** Every hanging piece of a position, both colours (§8.2 `hanging`). */
export function hangingPieces(fen: string): PieceFact[] {
  const chess = new Chess(fen);
  const out: PieceFact[] = [];
  for (const row of chess.board()) {
    for (const cell of row) {
      if (!cell || cell.type === "k" || !isHanging(fen, cell.square)) continue;
      const color = cell.color as Color;
      out.push({
        piece: pieceLabel(cell.type as PieceType, cell.square),
        color: COLOR_WORD[color],
        attackers: labelled(fen, attackersOf(fen, cell.square, color === "w" ? "b" : "w")),
        defenders: labelled(fen, defendersOf(fen, cell.square)),
      });
    }
  }
  return out;
}

/** SANs of a UCI line from a position (the legal prefix). */
export function sanLine(fen: string, uci: readonly string[]): string[] {
  const chess = new Chess(fen);
  const out: string[] = [];
  for (const m of uci) {
    try {
      out.push(chess.move({ from: m.slice(0, 2), to: m.slice(2, 4), promotion: m[4] }).san);
    } catch {
      break;
    }
  }
  return out;
}

const displayEval = (e: number | undefined | null): string | null => (e === undefined || e === null ? null : formatEval(e));

/** Motifs of a move (§8.2): the loose piece it takes, a fork, a pin it creates, the material swing, a mate. */
export function motifsOf(fen: string, uci: string, line: readonly string[], evalBefore: number | null): Motif[] {
  const out: Motif[] = [];
  const chess = new Chess(fen);
  let move;
  try {
    move = chess.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
  } catch {
    return out;
  }
  const mover = move.color as Color;
  if (move.captured && isHanging(fen, move.to)) {
    out.push({
      code: "hangingPiece",
      piece: pieceLabel(move.captured as PieceType, move.to),
      square: move.to,
      attackers: labelled(fen, attackersOf(fen, move.to, mover)),
      defenders: labelled(fen, defendersOf(fen, move.to)),
    });
  }
  const after = move.after;
  const targets = forkTargets(after, move.to);
  if (targets.length >= 2) out.push({ code: "fork", piece: pieceLabel(move.piece as PieceType, move.to), square: move.to, targets: labelled(after, targets) });
  const pin = pinsIn(after).find((p) => p.pinner === move.to);
  if (pin) out.push({ code: "pin", piece: labelled(after, [pin.pinned])[0]!, square: pin.pinned });
  const deltas = materialDeltas(fen, line.length ? line : [uci], mover);
  const swing = deltas.length ? deltas[Math.min(deltas.length, 4) - 1]! : 0;
  const see = exchangeGainFast(fen, uci) ?? 0;
  const gain = swing !== 0 ? swing : see;
  if (gain !== 0) out.push({ code: "materialSwing", gain });
  if (evalBefore !== null && isMateEval(evalBefore) && evalFor(evalBefore, mover) > 0) out.push({ code: "mateThreat" });
  return out;
}

/* ------------------------------------------------------------------------------------------------------------ */
/* The game                                                                                                     */
/* ------------------------------------------------------------------------------------------------------------ */

/** The replay of a coach game input, memoised per input object. */
const replays = new WeakMap<CoachGameInput, Replay>();
export function replayOf(input: CoachGameInput): Replay {
  let r = replays.get(input);
  if (!r) {
    r = replayUci(input.startFen, input.moves);
    replays.set(input, r);
  }
  return r;
}

function linePv(input: CoachGameInput, ply: number): string[] {
  const stored = input.lines?.[String(ply)];
  if (stored?.pv) return stored.pv.split(" ").filter(Boolean);
  const b = decodeMove(input.best[ply] ?? 0);
  return b ? [b] : [];
}

/** "19.Qd2": the move label and SAN of a game ply. */
export function plyText(input: CoachGameInput, ply: number): string {
  return `${moveLabel(ply, input.startPly)}${replayOf(input).san[ply]}`;
}

/** SANs of a line from a game ply with the move number on the first and on every White move ("19.Rxf5 Bh2+ 20.Kh1"). */
export function numberedLine(input: { startPly: number }, ply: number, sans: readonly string[]): string[] {
  return sans.map((s, k) => {
    const p = ply + k;
    const white = (input.startPly + p) % 2 === 0;
    return k === 0 || white ? `${moveLabel(p, input.startPly)}${s}` : s;
  });
}

const SYMBOL: Readonly<Partial<Record<JudgementName, string>>> = {
  BLUNDER: "??",
  MISTAKE: "?",
  INACCURACY: "?!",
  MISS: "?(miss)",
  BRILLIANT: "!!",
  GREAT: "!",
};
/** Plies around a key moment that carry their grade in the `plies` line (§8.2: ±6). */
export const PLIES_WINDOW = 6;

function pliesLine(input: CoachGameInput, keyPlies: readonly number[]): string {
  const r = replayOf(input);
  const parts: string[] = [];
  for (let p = 0; p < r.san.length; p++) {
    const white = (input.startPly + p) % 2 === 0;
    const label = white || p === 0 ? moveLabel(p, input.startPly) : "";
    let tok = `${label}${r.san[p]}`;
    const near = keyPlies.some((k) => Math.abs(k - p) <= PLIES_WINDOW);
    const name = judgementName(input.judgements[p] ?? 0);
    const sym = name ? SYMBOL[name] : undefined;
    if (near && sym) {
      const best = sanOrNull(r.fens[p] as string, decodeMove(input.best[p] ?? 0));
      const after = input.evals[p + 1];
      tok += ` [${sym}${after !== undefined ? ` ${formatEval(after)}` : ""}${best && best !== r.san[p] ? ` best ${best}` : ""}]`;
    }
    parts.push(tok);
  }
  return parts.join(" ");
}

function phaseWord(input: CoachGameInput, pos: number | null): string {
  if (pos === null) return "not reached";
  const e = input.evals[pos];
  return e === undefined ? "not reached" : evalWords(e, input.userColor);
}

/** The game block (§8.2): cached per game thread, identical bytes for every question. */
export function buildGameFacts(input: CoachGameInput): GameFacts {
  const r = replayOf(input);
  const startMover = r.startMover;
  const division = input.division ?? divide(r.fens);
  const n = r.san.length;
  const keyPlies = input.moments.map((m) => m.ply).filter((p) => p >= 0 && p < n);
  const keyMoments: KeyMomentFact[] = keyPlies.map((ply) => {
    const fen = r.fens[ply] as string;
    const pv = linePv(input, ply);
    const sans = sanLine(fen, pv.slice(0, 8));
    return {
      ply,
      san: plyText(input, ply),
      label: judgementName(input.judgements[ply] ?? 0),
      best: sans[0] ? `${moveLabel(ply, input.startPly)}${sans[0]}` : null,
      bestLine: sans,
      evalBefore: formatEval(input.evals[ply] ?? 0),
      evalAfter: formatEval(input.evals[ply + 1] ?? 0),
    };
  });
  const counts: GameFacts["counts"] = { you: {}, opponent: {} };
  for (let p = 0; p < n; p++) {
    const name = judgementName(input.judgements[p] ?? 0);
    if (!name) continue;
    const bucket = moverAt(p, startMover) === input.userColor ? counts.you : counts.opponent;
    bucket[name] = (bucket[name] ?? 0) + 1;
  }
  const opening = cleanOpening(input.opening);
  const mg = division.middlegamePly;
  const eg = division.endgamePly;
  return {
    v: 1,
    kind: "game_facts",
    game: {
      userColor: COLOR_WORD[input.userColor],
      result: input.result,
      endMethod: input.endMethod && /^[A-Z_]{2,32}$/.test(input.endMethod) ? input.endMethod : null,
      ending: endingSentence(input.endMethod, input.result),
      endedBy: endedBy(input.endMethod, input.result),
      timeClass:
        input.timeClass && (TIME_CLASSES as readonly string[]).includes(input.timeClass) ? input.timeClass.toLowerCase() : null,
      opening,
      ratingBand: ratingBand(input.userRating),
      opponent: "your opponent",
    },
    plies: pliesLine(input, keyPlies),
    keyMoments,
    phases: {
      opening: phaseWord(input, mg ?? eg ?? n),
      middlegame: mg === null ? "not reached" : phaseWord(input, eg ?? n),
      endgame: eg === null ? "not reached" : phaseWord(input, n),
    },
    counts,
    allowedOpenings: allowedOpeningsOf(opening?.name),
  };
}

/** The game moves within ±4 plies, the asked move's best line, refutation and alternatives, the what-if line, and
 * every key moment's move and best line: the SANs a sentence may name (§8.2 `allowedMoves`). */
function allowedMovesOf(input: CoachGameInput, ply: number, extra: readonly string[]): string[] {
  const r = replayOf(input);
  const out: string[] = [];
  const add = (s: string | null | undefined) => {
    if (s && !out.includes(s)) out.push(s);
  };
  for (let p = Math.max(0, ply - 4); p <= Math.min(r.san.length - 1, ply + 4); p++) add(r.san[p]);
  for (const m of input.moments) {
    if (m.ply < 0 || m.ply >= r.san.length) continue;
    add(r.san[m.ply]);
    for (const s of sanLine(r.fens[m.ply] as string, linePv(input, m.ply).slice(0, 8))) add(s);
  }
  for (const s of extra) add(s);
  return out;
}

/** The SANs a sentence about this turn may name unnumbered (the turn facts' `allowedMoves`). */
export function turnAllowedMoves(input: CoachGameInput, turn: TurnInput): string[] {
  const r = replayOf(input);
  const n = r.san.length;
  const ply = Math.max(0, Math.min(turn.ply, n));
  const fen = r.fens[ply] as string;
  const extra = [...sanLine(fen, linePv(input, ply).slice(0, 8))];
  if (ply < n) extra.push(...sanLine(r.fens[ply + 1] as string, linePv(input, ply + 1).slice(0, 6)));
  for (const u of input.lines?.[String(ply)]?.alts ?? []) {
    const s = sanOrNull(fen, u);
    if (s) extra.push(s);
  }
  if (turn.whatIf) extra.push(...sanLine(fen, [turn.whatIf.uci, ...turn.whatIf.replyPv].slice(0, 8)));
  return allowedMovesOf(input, ply, extra);
}

/** The turn block (§8.2): one question about one ply. */
export function buildTurnFacts(input: CoachGameInput, turn: TurnInput): TurnFacts {
  const r = replayOf(input);
  const n = r.san.length;
  const ply = Math.max(0, Math.min(turn.ply, n));
  const fen = r.fens[ply] as string;
  const chess = new Chess(fen);
  const stm = chess.turn() as Color;
  const evalHere = input.evals[ply];
  const played = ply < n ? (r.san[ply] as string) : null;
  const code = input.judgements[ply] ?? 0;
  const name = judgementName(code);

  const pv = ply < n || evalHere !== undefined ? linePv(input, ply) : [];
  const bestSans = sanLine(fen, pv.slice(0, 8));
  const bestUci = pv[0] ?? null;
  const motifs = bestUci ? motifsOf(fen, bestUci, pv, evalHere ?? null) : [];

  let refutation: string[] = [];
  if (played && ply + 1 <= n) {
    const after = r.fens[ply + 1] as string;
    refutation = sanLine(after, linePv(input, ply + 1).slice(0, 6));
  }
  const alts = (input.lines?.[String(ply)]?.alts ?? [])
    .map((u) => sanOrNull(fen, u))
    .filter((s): s is string => !!s && s !== bestSans[0])
    .slice(0, 3);

  let whatIf: TurnFacts["whatIf"] = null;
  const whatIfSans: string[] = [];
  if (turn.whatIf) {
    const line = [turn.whatIf.uci, ...turn.whatIf.replyPv];
    const sans = sanLine(fen, line.slice(0, 8));
    const legal = sans.length > 0;
    const deltas = legal ? materialDeltas(fen, line, stm) : [];
    whatIf = {
      san: legal ? (sans[0] as string) : turn.whatIf.uci,
      legal,
      pvSan: sans,
      evalWords: turn.whatIf.eval === null ? null : evalPhrase(turn.whatIf.eval, input.userColor),
      evalNum: displayEval(turn.whatIf.eval),
      material: String(deltas.length ? deltas[Math.min(deltas.length, 4) - 1] : 0).replace("-", "−"),
    };
    whatIfSans.push(...sans);
  }

  const lastMove = ply > 0 ? { san: plyText(input, ply - 1), uci: r.uci[ply - 1] as string } : null;
  const userIntent = input.planChips?.[String(ply)]?.toUpperCase() ?? null;
  const opening = cleanOpening(input.opening);
  return {
    v: 1,
    kind: "turn_facts",
    position: {
      fen,
      sideToMove: COLOR_WORD[stm],
      pieces: piecesOfFen(fen),
      lastMove,
      evalWords: evalHere === undefined ? null : evalPhrase(evalHere, input.userColor),
      evalNum: displayEval(evalHere),
      inCheck: chess.inCheck(),
      legalMoveCount: chess.moves().length,
      hanging: hangingPieces(fen),
    },
    move:
      played === null
        ? null
        : {
            ply,
            san: plyText(input, ply),
            judgement: name,
            severityWord: name ? severityWord(code as JudgementCode) : null,
            evalBefore: evalHere === undefined ? null : evalPhrase(evalHere, input.userColor),
            evalAfter: input.evals[ply + 1] === undefined ? null : evalPhrase(input.evals[ply + 1] as number, input.userColor),
            winLossPct:
              evalHere === undefined || input.evals[ply + 1] === undefined
                ? null
                : Math.round(winLoss(evalHere, input.evals[ply + 1] as number, stm)),
          },
    best: bestSans.length
      ? {
          san: `${moveLabel(ply, input.startPly)}${bestSans[0]}`,
          pvSan: bestSans,
          evalAfter: evalHere === undefined ? null : evalPhrase(evalHere, input.userColor),
          evalNum: displayEval(evalHere),
          motifs,
        }
      : null,
    refutation: refutation.length ? { pvSan: refutation } : null,
    alternatives: alts.map((san) => ({ san, evalWords: evalHere === undefined ? null : evalPhrase(evalHere, input.userColor) })),
    whatIf,
    userIntent: userIntent && /^[A-Z]{2,12}$/.test(userIntent) ? userIntent : null,
    allowedMoves: allowedMovesOf(input, ply, [...bestSans, ...refutation, ...alts, ...whatIfSans]),
    allowedOpenings: allowedOpeningsOf(opening?.name),
    question: { kind: turn.question.kind, text: cleanQuestion(turn.question.text) },
    labelled: labelledFacts(input, ply, turn),
  };
}

/** "+4.2 for White (you are clearly better)": the number from White's view and the words from the member's. */
export function evalFact(stored: number | undefined | null, userColor: Color): string | null {
  if (stored === undefined || stored === null) return null;
  return `${formatEval(stored)} for White (${evalPhrase(stored, userColor)})`;
}

const WHOLE_LINE_RE = /\b(?:move\s+by\s+move|whole\s+line|full\s+line|entire\s+line|(?:best|engine'?s?|main)\s+line|each\s+move\s+of)\b/i;
const OPENING_Q_RE = /\bopening|\bbook\b|\btheory\b|\bdefen[cs]e\b|\bgambit\b/i;

/** FIX-C: the labelled facts of one question (see `TurnFacts.labelled`). */
export function labelledFacts(input: CoachGameInput, ply: number, turn: TurnInput): LabelledFacts {
  const r = replayOf(input);
  const n = r.san.length;
  const user = input.userColor;
  const who = (p: number): "you" | "your opponent" => (moverAt(p, r.startMover) === user ? "you" : "your opponent");
  const fen = r.fens[ply] as string;
  const lineAt = (p: number, max = 12): string[] => (p <= n && r.fens[p] ? sanLine(r.fens[p] as string, linePv(input, p).slice(0, max)) : []);
  const numbered = (p: number, sans: readonly string[]) => numberedLine(input, p, sans).join(" ");

  let lastMove: LabelledFacts["lastMove"] = null;
  if (ply > 0) {
    const p = ply - 1;
    const best = lineAt(p);
    const played = r.san[p] as string;
    lastMove = {
      move: plyText(input, p),
      by: who(p),
      judgement: judgementName(input.judgements[p] ?? 0),
      evalBefore: evalFact(input.evals[p], user),
      evalAfter: evalFact(input.evals[p + 1], user),
      engineBest:
        best[0] && best[0] !== played
          ? { move: `${moveLabel(p, input.startPly)}${best[0]}`, by: who(p), evalAfter: evalFact(input.evals[p], user), line: numbered(p, best) }
          : null,
    };
  }
  const movePlayed: LabelledMove | null =
    ply < n
      ? { move: plyText(input, ply), by: who(ply), judgement: judgementName(input.judgements[ply] ?? 0), evalBefore: evalFact(input.evals[ply], user), evalAfter: evalFact(input.evals[ply + 1], user) }
      : null;
  const bestSans = lineAt(ply);
  // Only lines whose count changes more than once carry the steps (a single change is the line's own total).
  const withSteps = <T extends object>(o: T, steps: string[]): T & { materialSteps?: string[] } => (steps.length > 1 ? { ...o, materialSteps: steps } : o);
  const moveName = (p0: number) => (i: number, san: string) => numberedLine(input, p0 + i, [san]).join(" ").split(" ")[0] ?? san;
  const bestLine = bestSans.length
    ? withSteps({ by: who(ply), line: numbered(ply, bestSans), evalAfterFirstMove: evalFact(input.evals[ply], user), material: lineMaterial(fen, bestSans, user) }, lineMaterialSteps(fen, bestSans, user, moveName(ply)))
    : null;
  const replySans = ply < n ? lineAt(ply + 1) : [];
  const replyLine = replySans.length
    ? withSteps({ by: who(ply + 1), line: numbered(ply + 1, replySans), material: lineMaterial(r.fens[ply + 1] as string, replySans, user) }, lineMaterialSteps(r.fens[ply + 1] as string, replySans, user, moveName(ply + 1)))
    : null;
  const check = (() => {
    const b = new Chess(fen);
    if (!b.inCheck()) return null;
    const mover = b.turn();
    const king = b.board().flat().find((x) => x && x.type === "k" && x.color === mover);
    const by = king ? attackersOf(fen, king.square, mover === "w" ? "b" : "w") : [];
    return `${who(ply)} ${who(ply) === "you" ? "are" : "is"} in check from ${by.map((sq) => { const pc = pieceAt(fen, sq); return pc ? `${pc.type === "p" ? "" : pc.type.toUpperCase()}${sq}` : sq; }).join(", ") || "a piece"}`;
  })();

  // Pins and squares in play: the asked position, after the engine's move, after the move played.
  const label = (f: string, sq: string) => {
    const pc = pieceAt(f, sq);
    return pc ? `${pc.type === "p" ? "" : pc.type.toUpperCase()}${sq}` : sq;
  };
  const pinText = (f: string) =>
    pinsIn(f)
      .filter((x) => x.absolute || pieceAt(f, x.behind)?.type === "q")
      .map((x) => `${label(f, x.pinner)} pins ${label(f, x.pinned)} to ${label(f, x.behind)}`);
  const positions: { where: string; fen: string; touched: string[] }[] = [{ where: "now", fen, touched: [] }];
  const firstBest = linePv(input, ply)[0];
  const afterBest = firstBest ? sanLine(fen, [firstBest]) : [];
  if (firstBest && afterBest[0]) {
    const c = new Chess(fen);
    const m = c.move({ from: firstBest.slice(0, 2), to: firstBest.slice(2, 4), promotion: firstBest[4] });
    positions.push({ where: `after ${moveLabel(ply, input.startPly)}${m.san}`, fen: m.after, touched: [m.from, m.to] });
    positions[0]!.touched.push(m.to);
  }
  if (ply < n) {
    const u = r.uci[ply] as string;
    positions.push({ where: `after ${plyText(input, ply)}`, fen: r.fens[ply + 1] as string, touched: [u.slice(0, 2), u.slice(2, 4)] });
    positions[0]!.touched.push(u.slice(2, 4));
  }
  if (ply > 0) positions[0]!.touched.push((r.uci[ply - 1] as string).slice(2, 4));
  // The squares the QUESTION names ("the bishop on b7", "my queen on g3"): their attackers and defenders now.
  for (const m of turn.question.text.matchAll(/(?<![A-Za-z0-9])([a-h][1-8])(?![A-Za-z0-9])/g)) {
    if (!positions[0]!.touched.includes(m[1] as string)) positions[0]!.touched.unshift(m[1] as string);
  }
  const pins = positions.map((x) => ({ where: x.where, pins: pinText(x.fen) })).filter((x) => x.pins.length > 0);
  const squares: LabelledFacts["squares"] = [];
  for (const x of positions) {
    for (const sq of [...new Set(x.touched)]) {
      const pc = pieceAt(x.fen, sq);
      if (!pc || pc.type === "k" || squares.length >= 10) continue;
      const enemy: Color = pc.color === "w" ? "b" : "w";
      const attacks: string[] = [];
      for (const f of "abcdefgh") {
        for (let k = 1; k <= 8; k++) {
          const t = `${f}${k}`;
          const q = pieceAt(x.fen, t);
          if (q && q.color === enemy && attackersOf(x.fen, t, pc.color).includes(sq)) attacks.push(label(x.fen, t));
        }
      }
      squares.push({
        square: `${sq} ${x.where}`,
        piece: `${pc.color === user ? "your" : "your opponent's"} ${label(x.fen, sq)}`,
        attackers: attackersOf(x.fen, sq, enemy).map((a) => label(x.fen, a)),
        defenders: guardsOf(x.fen, sq, pc.color).map((a) => label(x.fen, a)),
        // FIX-C round 6: defenders that are pinned (they guard the square but cannot legally take back); only when any.
        ...(() => {
          const pinned = attackersOf(x.fen, sq, pc.color).filter((a) => !guardsOf(x.fen, sq, pc.color).includes(a)).map((a) => label(x.fen, a));
          return pinned.length ? { pinnedDefenders: pinned } : {};
        })(),
        attacks,
      });
    }
  }

  const k = input.result === "loss" ? decisivePly(input.evals, user, "loss", (q) => moverAt(q, r.startMover)) : input.result === "win" ? decisivePly(input.evals, user === "w" ? "b" : "w", "loss", (q) => moverAt(q, r.startMover)) : null;
  const story = {
    result: input.result,
    endMethod: input.endMethod && /^[A-Z_]{2,32}$/.test(input.endMethod) ? input.endMethod : null,
    decidedBy: k !== null && k < n ? plyText(input, k) : null,
    keyMoments: input.moments.filter((m) => m.ply >= 0 && m.ply < n).map((m) => plyText(input, m.ply)),
  };

  const cleaned = cleanOpening(input.opening);
  let opening: LabelledFacts["opening"] = null;
  if (cleaned && (OPENING_Q_RE.test(turn.question.text) || ply <= 20)) {
    let book = 0;
    while (book < n && input.judgements[book] === J.BOOK) book++;
    const shown = Math.max(book, Math.min(n, 8));
    opening = { name: cleaned.name, eco: cleaned.eco, bookMoves: numbered(0, r.san.slice(0, shown)), leftBookAt: book < n && book > 0 ? plyText(input, book) : null };
  }
  return { you: COLOR_WORD[user], toMove: who(ply), lastMove, movePlayed, bestLine, replyLine, check, pins, squares, story, opening, wholeLine: WHOLE_LINE_RE.test(turn.question.text) };
}

const PIECE_NAME: Readonly<Record<string, string>> = { p: "pawn", n: "knight", b: "bishop", r: "rook", q: "queen" };
/**
 * FIX-C round 5: what a line does to the material, so "wins a rook" is never read off a trade: the pieces each side
 * loses along it and the balance at its end ("queens and rooks traded; you end a pawn up, as before the line").
 */
export function lineMaterial(fen: string, sans: readonly string[], user: Color): string {
  const c = new Chess(fen);
  const lost: Record<Color, string[]> = { w: [], b: [] };
  for (const s of sans) {
    try {
      const m = c.move(s);
      if (m.captured) lost[m.color === "w" ? "b" : "w"].push(`a ${PIECE_NAME[m.captured] as string}`);
    } catch {
      break;
    }
  }
  const pawns = (v: number) => (Math.abs(v) === 1 ? "a pawn" : `${Math.abs(v)} pawns' worth`);
  const bal = (f: string) => materialBalance(f, user);
  const start = bal(fen);
  const end = bal(c.fen());
  const side = (v: number) => (v === 0 ? "material is level" : v > 0 ? `you are ${pawns(v)} up` : `you are ${pawns(v)} down`);
  const you = lost[user].length ? `you lose ${lost[user].join(", ")}` : "you lose nothing";
  const them = lost[user === "w" ? "b" : "w"];
  const opp = them.length ? `your opponent loses ${them.join(", ")}` : "your opponent loses nothing";
  const change = end === start ? "no change in the balance" : end > start ? `you gain ${pawns(end - start)}` : `you lose ${pawns(end - start)} overall`;
  return `along this line ${you} and ${opp}: ${change}; at its end ${side(end)}`;
}

/**
 * FIX-C round 6 (run 4 F2-F4: the model quoted part of a line with the whole line's total): the balance after each
 * move of a line that changes it ("after 9…Bxg5: you are 3 pawns' worth down"), so a quoted prefix has its own count.
 */
export function lineMaterialSteps(fen: string, sans: readonly string[], user: Color, numbered: (i: number, san: string) => string): string[] {
  const c = new Chess(fen);
  const out: string[] = [];
  let prev = materialBalance(fen, user);
  const words = (v: number) => (v === 0 ? "level" : `you ${Math.abs(v)} ${v > 0 ? "up" : "down"}`);
  sans.forEach((san, i) => {
    try {
      c.move(san);
    } catch {
      return;
    }
    const now = materialBalance(c.fen(), user);
    if (now !== prev) out.push(`${numbered(i, san)}: ${words(now)}`);
    prev = now;
  });
  return out;
}

/** Both blocks of one question. */
export function buildFacts(input: CoachGameInput, turn: TurnInput): { game: GameFacts; turn: TurnFacts } {
  return { game: buildGameFacts(input), turn: buildTurnFacts(input, turn) };
}

/* ------------------------------------------------------------------------------------------------------------ */
/* Verifier scope                                                                                               */
/* ------------------------------------------------------------------------------------------------------------ */

/** Tool results → `tool` lines and position evals of the verifier scope. */
export function toolScope(results: readonly ToolResultInput[]): { lines: ScopeLine[]; positionEvals: { fen: string; eval: number }[] } {
  const lines: ScopeLine[] = [];
  const positionEvals: { fen: string; eval: number }[] = [];
  results.forEach((t, i) => {
    if (t.kind === "analyse") {
      t.lines.forEach((l, k) => {
        lines.push({ source: "tool", fen: t.fen, uci: [...l.uci], lineEval: l.eval, id: `tool:${i}:${k}` });
        if (k === 0) positionEvals.push({ fen: t.fen, eval: l.eval });
      });
    } else {
      const evalsAfter = t.uci.map((_, k) => (k === t.uci.length - 1 ? (t.evalAfter ?? null) : null));
      lines.push({ source: "tool", fen: t.fen, uci: [...t.uci], evalsAfter, id: `tool:${i}` });
    }
  });
  return { lines, positionEvals };
}

/** The ply of the move that decided the game (see `decisiveMoves`), as a list (empty: none). */
export function decisivePlies(input: CoachGameInput): number[] {
  const r = replayOf(input);
  const moverOf = (k: number) => moverAt(k, r.startMover);
  const opp: Color = input.userColor === "w" ? "b" : "w";
  const k = input.result === "loss" ? decisivePly(input.evals, input.userColor, "loss", moverOf) : input.result === "win" ? decisivePly(input.evals, opp, "loss", moverOf) : null;
  return k !== null && k < r.uci.length ? [k] : [];
}

/**
 * FIX-C: the move that decided the game (P3's `decisivePly`, the same rule the review text uses): the member's point
 * of no return in a lost game, or the opponent's in a won one; none in a draw or a game lost on time in a holdable
 * position. As the position before the move and its UCI (the verifier's V13 story check).
 */
export function decisiveMoves(input: CoachGameInput): { fen: string; uci: string }[] {
  const r = replayOf(input);
  const moverOf = (k: number) => moverAt(k, r.startMover);
  const opp: Color = input.userColor === "w" ? "b" : "w";
  const k =
    input.result === "loss"
      ? decisivePly(input.evals, input.userColor, "loss", moverOf)
      : input.result === "win"
        ? decisivePly(input.evals, opp, "loss", moverOf)
        : null;
  return k !== null && k < r.uci.length ? [{ fen: r.fens[k] as string, uci: r.uci[k] as string }] : [];
}

/**
 * FIX-C: the moves the game may be said to have "turned on": its key moments (P3's turning point is the worst of
 * them, by its own ranking; any key moment is accepted, the decisive move too). As the position before the move and
 * its UCI (V13).
 */
export function turningMoves(input: CoachGameInput): { fen: string; uci: string }[] {
  const r = replayOf(input);
  return input.moments
    .filter((m) => m.ply >= 0 && m.ply < r.uci.length)
    .map((m) => ({ fen: r.fens[m.ply] as string, uci: r.uci[m.ply] as string }));
}

/** Engine lines of a game near a ply: the stored PVs and alternatives, and the best move of each position. */
function engineLines(input: CoachGameInput, plies: Iterable<number>): ScopeLine[] {
  const r = replayOf(input);
  const out: ScopeLine[] = [];
  const seen = new Set<number>();
  for (const p of plies) {
    // p = n is the final position: its stored best move is the reply to a last move the member resigned after.
    if (seen.has(p) || p < 0 || p > r.san.length || r.fens[p] === undefined) continue;
    seen.add(p);
    const fen = r.fens[p] as string;
    const startEval = input.evals[p] ?? null;
    const startPly = input.startPly + p;
    const stored = input.lines?.[String(p)];
    if (stored?.pv) {
      out.push({ source: "engine", fen, uci: stored.pv.split(" ").filter(Boolean), startEval, lineEval: stored.e ?? startEval, startPly, id: `pv:${p}` });
      for (const alt of stored.alts) out.push({ source: "engine", fen, uci: [alt], startEval, startPly, id: `alt:${p}` });
    } else {
      const b = decodeMove(input.best[p] ?? 0);
      if (b) out.push({ source: "engine", fen, uci: [b], startEval, lineEval: startEval, startPly, id: `best:${p}` });
    }
  }
  return out;
}

export interface ScopeExtras {
  toolResults?: readonly ToolResultInput[];
  canary?: string | null;
}

/** The verifier scope of one game question (§8.4 `scope`), from the same inputs as the facts. */
export function buildVerifyScope(input: CoachGameInput, turn: TurnInput, extras: ScopeExtras = {}): VerifyScope {
  const r = replayOf(input);
  const n = r.san.length;
  const ply = Math.max(0, Math.min(turn.ply, n));
  const fen = r.fens[ply] as string;
  const near: number[] = [];
  for (let p = ply - PLIES_WINDOW; p <= ply + PLIES_WINDOW; p++) near.push(p);
  for (const m of input.moments) near.push(m.ply, m.ply + 1);
  // The decisive move and the engine's answer to it (the catalogue's "what the decisive move allowed" claims).
  for (const d of decisivePlies(input)) near.push(d, d + 1);
  if (input.bestPly !== null && input.bestPly !== undefined) near.push(input.bestPly);
  const lines: ScopeLine[] = [
    {
      source: "game",
      fen: input.startFen,
      uci: r.uci,
      startEval: input.evals[0] ?? null,
      evalsAfter: r.uci.map((_, k) => input.evals[k + 1] ?? null),
      judgements: r.uci.map((_, k) => input.judgements[k] ?? 0),
      startPly: input.startPly,
      id: "game",
    },
    ...engineLines(input, near),
  ];
  const motifs: MotifFact[] = [];
  const bestUci = linePv(input, ply)[0];
  if (bestUci && ply < n) {
    for (const m of motifsOf(fen, bestUci, linePv(input, ply), input.evals[ply] ?? null)) {
      motifs.push({
        code: m.code,
        uci: bestUci,
        ...(m.square ? { square: m.square } : {}),
        ...(m.gain !== undefined ? { gain: m.gain } : {}),
      });
    }
  }
  if (turn.whatIf) {
    const evalsAfter = [turn.whatIf.eval, ...turn.whatIf.replyPv.map(() => null)];
    lines.push({ source: "whatif", fen, uci: [turn.whatIf.uci, ...turn.whatIf.replyPv], evalsAfter, startEval: input.evals[ply] ?? null, id: "whatif" });
  }
  const tools = toolScope(extras.toolResults ?? []);
  lines.push(...tools.lines);
  return {
    askedFen: fen,
    userColor: input.userColor,
    lines,
    allowedMoves: turnAllowedMoves(input, turn),
    allowedOpenings: allowedOpeningsOf(cleanOpening(input.opening)?.name),
    positionEvals: tools.positionEvals,
    whatIfUci: turn.whatIf?.uci ?? null,
    askedJudgement: ply < n ? (input.judgements[ply] ?? null) : null,
    motifs,
    canary: extras.canary ?? null,
    decisive: decisiveMoves(input),
    turning: turningMoves(input),
    endMethods: [input.endMethod],
    endings: [{ method: input.endMethod, result: input.result, userColor: input.userColor }],
    questionMoves: [...turn.question.text.matchAll(/(?<![\w.])(?:\d{1,3}(?:\.\.\.|…|\.)\s?)?([KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?[+#]?|O-O(?:-O)?)(?![\w])/g)].map((m) => (m[1] as string).replace(/[+#]+$/, "")),
  };
}

/**
 * The verifier scope of text about the whole game (the worker's REVIEW_TEXT, §8.8 step 5: "scoped to the game plies
 * and stored lines; there are no tool results here"): every key moment's position, best line and refutation, the
 * game moves around each moment, and the best decision. The reference position is the first key moment's (or the
 * final position of a clean game); with no asked move there is no default label, so a severity word must name its
 * move. Per-moment text (`moments[].why`, `ask`, `plan`) uses `buildVerifyScope` at the moment's ply instead.
 */
export function buildGameScope(input: CoachGameInput, extras: ScopeExtras = {}): VerifyScope {
  const r = replayOf(input);
  const n = r.san.length;
  const plies = input.moments.map((m) => m.ply).filter((p) => p >= 0 && p < n);
  for (const d of decisivePlies(input)) if (!plies.includes(d)) plies.push(d);
  if (input.bestPly !== null && input.bestPly !== undefined && input.bestPly < n) plies.push(input.bestPly);
  const first = plies[0] ?? n;
  const base = buildVerifyScope(input, { ply: first, question: { kind: "typed", text: "" } }, extras);
  const near: number[] = [];
  for (const p of plies) for (let k = p - PLIES_WINDOW; k <= p + PLIES_WINDOW; k++) near.push(k);
  const allowed = new Set(base.allowedMoves ?? []);
  for (const p of plies) for (const m of turnAllowedMoves(input, { ply: p, question: { kind: "typed", text: "" } })) allowed.add(m);
  const lines = [...base.lines.filter((l) => l.source !== "engine"), ...engineLines(input, near)];
  return { ...base, lines, allowedMoves: [...allowed], askedJudgement: null, whatIfUci: null };
}

/* ------------------------------------------------------------------------------------------------------------ */
/* General thread (§8.2 "General-thread facts")                                                                 */
/* ------------------------------------------------------------------------------------------------------------ */

/** One recent analysed game for the general thread. No names. */
export interface RecentGameInput extends CoachGameInput {
  ref: string;
  /** Game accuracy of the member (unrounded), or null. */
  accuracy: number | null;
  /** Round 9 (D: "my best move this week"): when the game ended (ISO), when known. */
  endedAt?: string | null;
  /** Round 10 (item 1): when its analysis finished (ISO), when known (a repeat on the general thread is reused only
   *  when no game was finished or analysed since the earlier answer). */
  analysedAt?: string | null;
}

/**
 * Round 9 item G (run 8 #28, #31: "your last game" was the last ANALYSED game): the member's newest finished games,
 * analysed or not, newest first. The general thread names games by their place in this list.
 */
export interface FinishedGameInput {
  ref: string;
  analysed: boolean;
  result: "win" | "loss" | "draw" | null;
  endMethod: string | null;
  startFen: string;
  startPly: number;
  moves: readonly string[];
  userColor: Color;
  opening: { eco: string | null; name: string | null } | null;
  /** Round 10 (item 8): the game was too short to analyse (the effective status SKIPPED): never "open its review". */
  skipped?: boolean;
  /** Round 10 (item 1): when it ended (ISO), when known. */
  endedAt?: string | null;
}

/**
 * P6's Weakness Profile as the general facts carry it (phase-07 plan §8.2), mapped from TR-5's payload by the web's
 * `lib/coach/weakness.server.ts`: the top three rows (READY) or the preliminary rows (5–19 analysed games), the
 * read-time week plan, and how the top row may be named under P6's wording rule (`weakness/voice.ts`): "Your top
 * weakness" only for a comparison with the rating band, else "Your most common mistake". Null without a profile or
 * with the `weakness` flag off: the facts omit it and the "What should I study this week?" chip stays hidden.
 */
export interface WeaknessInput {
  /** P6's `WEAKNESS_VOICE_REASON` of the top row ("Your top weakness" | "Your most common mistake"). */
  naming: string;
  /** Preliminary rows (fewer than 20 analysed games): nothing is ranked yet. */
  preliminary: boolean;
  top: readonly {
    theme: string;
    rateWords: string;
    gamesSeen: number | null;
    ofGames: number | null;
    /** Round 10 (item 2): the numbers /train/weakness shows (one decimal, per 100 moves), when known. */
    you?: number;
    /** Players at the member's rating band (only when the list compares with the band). */
    band?: number | null;
    /** The time-pressure row: per 100 moves made with under a minute left. */
    under1min?: boolean;
  }[];
  weekPlan: readonly { kind: string; label: string }[] | null;
  /** Round 10 (item 2): P6's first strength sentence (its own computed, verified text), when the profile has one. */
  strength?: string | null;
}

export interface GeneralInput {
  /** The last analysed games, newest first (≤ 5 are used). */
  recentGames: readonly RecentGameInput[];
  /** Round 9 item G: the newest finished games, analysed or not (absent: the analysed ones are the newest). */
  finished?: readonly FinishedGameInput[];
  weakness: WeaknessInput | null;
  bank: { due: number; mastered: number; topTheme: string | null } | null;
  /** Opening names an `opening_lookup` tool returned. */
  openingLookups?: readonly string[];
  /**
   * Round 11 (judge run 10, finding 2: "None of your analysed games from this week has a standout move" while the
   * member's review of a game of that week named "Your finest move of the game was 10…Kg7"): every analysed game of the
   * last 7 days, newest first (≤ WEEK_GAMES), not only the five newest analysed ones; the week's best move is chosen
   * among them with the review's own rule (`positivePly`).
   */
  weekGames?: readonly RecentGameInput[];
  /** Round 11: the member's IANA time zone (a game of the week outside the five newest is named by its date). */
  timeZone?: string | null;
}

/** Round 11: the most games of the week the general thread reads. */
export const WEEK_GAMES = 30;

export interface GeneralFacts {
  v: 1;
  kind: "general_facts";
  recentGames: {
    gameRef: string;
    result: "win" | "loss" | "draw" | null;
    /** FIX-C: how it ended, from this member's side (`text/ending.ts`). */
    ending: string | null;
    userColor: "white" | "black";
    opening: { eco: string | null; name: string } | null;
    accuracy: number | null;
    keyMoments: { ply: number; san: string; label: JudgementName | null; best: string | null; bestLine: string[] }[];
  }[];
  weakness?: {
    naming: string;
    preliminary: boolean;
    top: { theme: string; rateWords: string; gamesSeen: number | null; ofGames: number | null }[];
    weekPlan: { kind: string; label: string }[];
  };
  bank: { due: number; mastered: number; topTheme: string | null } | null;
  allowedMoves: string[];
  allowedOpenings: string[];
}

/** General-scope games used (§8.2: ≤ 5). */
export const GENERAL_GAMES = 5;

/** The general-thread facts block (§8.2). */
export function buildGeneralFacts(input: GeneralInput): GeneralFacts {
  const games = input.recentGames.slice(0, GENERAL_GAMES);
  const allowedMoves: string[] = [];
  const allowedOpenings: string[] = [];
  const addMove = (s: string) => {
    if (s && !allowedMoves.includes(s)) allowedMoves.push(s);
  };
  const recentGames = games.map((g) => {
    const facts = buildGameFacts(g);
    for (const m of facts.keyMoments) {
      addMove(replayOf(g).san[m.ply] as string);
      for (const s of m.bestLine) addMove(s);
    }
    for (const o of facts.allowedOpenings) if (!allowedOpenings.includes(o)) allowedOpenings.push(o);
    return {
      gameRef: g.ref,
      result: g.result,
      ending: endingSentence(g.endMethod, g.result),
      userColor: COLOR_WORD[g.userColor],
      opening: facts.game.opening,
      accuracy: g.accuracy === null ? null : Math.round(g.accuracy),
      keyMoments: facts.keyMoments.map((m) => ({ ply: m.ply, san: m.san, label: m.label, best: m.best, bestLine: m.bestLine })),
    };
  });
  for (const o of input.openingLookups ?? []) for (const a of allowedOpeningsOf(o)) if (!allowedOpenings.includes(a)) allowedOpenings.push(a);
  const out: GeneralFacts = {
    v: 1,
    kind: "general_facts",
    recentGames,
    bank: input.bank
      ? { due: input.bank.due, mastered: input.bank.mastered, topTheme: safeText(input.bank.topTheme) ? input.bank.topTheme : null }
      : null,
    allowedMoves,
    allowedOpenings,
  };
  if (input.weakness) {
    const count = (n: number | null) => (n !== null && Number.isInteger(n) && n >= 0 && n <= 100_000 ? n : null);
    const top = input.weakness.top
      .slice(0, 3)
      .filter((t) => safeText(t.theme) && safeText(t.rateWords))
      .map((t) => ({ theme: t.theme, rateWords: t.rateWords, gamesSeen: count(t.gamesSeen), ofGames: count(t.ofGames) }));
    // A profile whose every row was refused (or a naming we do not know) says nothing: omitted, as without P6.
    if (top.length > 0 && safeText(input.weakness.naming)) {
      out.weakness = {
        naming: input.weakness.naming,
        preliminary: input.weakness.preliminary,
        top,
        weekPlan: (input.weakness.weekPlan ?? [])
          .filter((w) => safeText(w.label) && /^[a-z_]{2,20}$/.test(w.kind))
          .map((w) => ({ kind: w.kind, label: w.label })),
      };
    }
  }
  return out;
}

/** The verifier scope of a general-thread question: every recent game and its key-moment lines. */
export function buildGeneralScope(input: GeneralInput, askedFen: string, userColor: Color, extras: ScopeExtras = {}): VerifyScope {
  const lines: ScopeLine[] = [];
  const openings: string[] = [];
  for (const g of input.recentGames.slice(0, GENERAL_GAMES)) {
    const r = replayOf(g);
    lines.push({
      source: "game",
      fen: g.startFen,
      uci: r.uci,
      startEval: g.evals[0] ?? null,
      evalsAfter: r.uci.map((_, k) => g.evals[k + 1] ?? null),
      judgements: r.uci.map((_, k) => g.judgements[k] ?? 0),
      startPly: g.startPly,
      id: `game/${g.ref}`,
    });
    lines.push(...engineLines(g, g.moments.flatMap((m) => [m.ply, m.ply + 1])));
    for (const o of allowedOpeningsOf(cleanOpening(g.opening)?.name)) if (!openings.includes(o)) openings.push(o);
  }
  for (const o of input.openingLookups ?? []) for (const a of allowedOpeningsOf(o)) if (!openings.includes(a)) openings.push(a);
  // Round 11: the week's other analysed games (the week's best move may come from one of them).
  for (const g of (input.weekGames ?? []).slice(0, WEEK_GAMES)) {
    if (input.recentGames.slice(0, GENERAL_GAMES).some((x) => x.ref === g.ref)) continue;
    const r = replayOf(g);
    lines.push({ source: "game", fen: g.startFen, uci: r.uci, startEval: g.evals[0] ?? null, evalsAfter: r.uci.map((_, k) => g.evals[k + 1] ?? null), judgements: r.uci.map((_, k) => g.judgements[k] ?? 0), startPly: g.startPly, id: `game/${g.ref}` });
  }
  // Round 9 item G: a finished game that is not analysed yet is still a game the member played (its moves, no evals).
  for (const f of (input.finished ?? []).slice(0, GENERAL_GAMES)) {
    if (f.analysed || input.recentGames.some((g) => g.ref === f.ref)) continue;
    const uci = [...f.moves];
    lines.push({ source: "game", fen: f.startFen, uci, startEval: null, evalsAfter: uci.map(() => null), judgements: uci.map(() => 0), startPly: f.startPly, id: `game/${f.ref}` });
  }
  const tools = toolScope(extras.toolResults ?? []);
  lines.push(...tools.lines);
  return {
    askedFen,
    userColor,
    lines,
    allowedMoves: buildGeneralFacts(input).allowedMoves,
    allowedOpenings: openings,
    positionEvals: tools.positionEvals,
    canary: extras.canary ?? null,
    decisive: input.recentGames.slice(0, GENERAL_GAMES).flatMap((g) => decisiveMoves(g)),
    turning: input.recentGames.slice(0, GENERAL_GAMES).flatMap((g) => turningMoves(g)),
    endMethods: input.recentGames.slice(0, GENERAL_GAMES).map((g) => g.endMethod),
    endings: [
      ...input.recentGames.slice(0, GENERAL_GAMES).map((g) => ({ method: g.endMethod, result: g.result, userColor: g.userColor })),
      // (Round 9 item G: a finished game not analysed yet ended too.)
      ...(input.finished ?? []).filter((f) => !f.analysed && !input.recentGames.some((g) => g.ref === f.ref)).slice(0, GENERAL_GAMES).map((f) => ({ method: f.endMethod, result: f.result, userColor: f.userColor })),
    ],
  };
}

/** True when the ply holds one of the member's own moves. */
export function isUserPly(input: CoachGameInput, ply: number): boolean {
  return moverAt(ply, replayOf(input).startMover) === input.userColor;
}

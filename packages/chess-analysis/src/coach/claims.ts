// The claim catalogue (coach-catalogue; docs/decisions.md "FIX-C: design note — a claim catalogue instead of checking
// free text"). For one turn of the coach the server computes every chess fact an answer may state, each as a claim
// `{id, key, kind, params, text}`: `text` is a canonical member-facing sentence in the second person ("you" is the
// member, "your opponent" the other side), built only from the game's stored rows and chess.js. The model never
// writes chess prose any more: it picks claims by id and joins them with connective words that carry no chess token
// (`answer.ts`), so every chess assertion the member reads is one of these sentences by construction. The verifier
// stays as a backstop on the rendered text, and `claims.test.ts` asserts that every claim of every fixture passes it.
//
// Two groups:
//   game  (ids g1 …)  facts of the whole game: opening, book moves, how it ended, the decisive move, key moments, the
//                     grade counts. They depend on the game alone, so the prompt block that lists them is byte-stable
//                     for a thread (prompt caching) and the ids mean the same claim in every turn of the thread.
//   turn  (ids t1 …)  facts of the asked position and the moves around it: evals, grades, the engine's lines and every
//                     prefix of them that changes the material, attackers and real defenders, pins, forks, checks,
//                     threats, safe squares, and the what-if.
// The general thread (`buildGeneralCatalogue`) has its own: recent games, the Weakness Profile, the week plan, the
// Mistake Bank, and a typed what-if.
//
// `key` is a stable semantic name ("move.16.grade", "line.best.16.4"): stored answers keep keys, so a replay can rebuild
// the catalogue and re-render, and the thread history fed back to the model is the keys of what was shown, never prose.
// Renderings vary a little by kind (a few phrasings, chosen by a hash of the key: deterministic).
//
// Pure: chess.js only; deterministic.

import { Chess, type Move, type Square } from "chess.js";
import { materialBalance, PIECE_VALUE, type PieceType } from "../board";
import { decodeMove, encodeMove, isMateEval, J, mateMoves, moveLabel, moverAt, type Color } from "../codec";
import { decisivePly } from "../text/why";
import { decidingMoment } from "../text/decided";
import { endingKindOf, endingSentence } from "../text/ending";
import {
  attackersOf,
  exchangeGainFast,
  forkTargets,
  guardsOf,
  isHanging,
  pieceAt,
  pinsIn,
  recaptureGain,
  type ScopeLine,
  type VerifyScope,
} from "../verify/positions";
import { extractClaims } from "../verify/extract";
import { verifySentence } from "../verify/index";
import {
  buildGameScope,
  buildGeneralScope,
  buildVerifyScope,
  cleanOpening,
  numberedLine,
  replayOf,
  sanLine,
  type CoachGameInput,
  type GeneralInput,
  type QuestionKind,
  type RecentGameInput,
  type ToolResultInput,
} from "./facts";
import type { TypedWhatIf } from "./whatif";
import { bandWordSafe, evalBand, evalPhrase, formatEval, judgementName, winLoss, type EvalBand, type JudgementName } from "./words";

/* ------------------------------------------------------------------------------------------------------------ */
/* Types                                                                                                        */
/* ------------------------------------------------------------------------------------------------------------ */

export const CLAIM_KINDS = [
  // the asked position
  "side_to_move",
  "position_eval",
  "check",
  "check_replies",
  "position_end",
  "material",
  "plan",
  "question_move",
  // a move (the one that led here, the one played from here, a key moment)
  "move_played",
  "move_grade",
  "eval_before",
  "eval_after",
  "engine_choice",
  "best_eval",
  "capture",
  "gives_check",
  "fork",
  "pin_made",
  "discovered",
  "move_attacks",
  "left_hanging",
  // lines
  "line",
  "line_material",
  "line_trade",
  "line_mate",
  "move_note",
  "line_point",
  // squares
  "attack_defence",
  "hanging",
  "pin",
  "safe_move",
  "threat",
  "pressure",
  "castling",
  // the game
  "ending",
  "decisive",
  "key_moments",
  "moment",
  "grade_counts",
  "time_class",
  "opening",
  "opening_notes",
  "book",
  "left_book",
  // the general thread
  "recent_game",
  "recent_opening",
  "recent_moment",
  "recent_accuracy",
  "weakness",
  "week_plan",
  "study",
  "bank",
  // what-if
  "whatif_illegal",
  "whatif_reply",
  "whatif_eval",
  "whatif_board",
  "whatif_no_engine",
  // what the coach can say about itself
  "meta",
] as const;
export type ClaimKind = (typeof CLAIM_KINDS)[number];

export type ClaimParam = string | number | boolean | null | readonly string[];

export interface Claim {
  /** Short id the model cites ("g3", "t17"): unique within one catalogue. */
  id: string;
  /** Stable semantic name ("move.16.grade"): what stored answers and the thread history keep. */
  key: string;
  kind: ClaimKind;
  group: "game" | "turn";
  params: Readonly<Record<string, ClaimParam>>;
  /** The canonical member-facing sentence (capitalised, ending with a full stop). */
  text: string;
  /** Moves the claim names (SAN as written, without move numbers), for the board arrows. */
  moves: readonly string[];
  /**
   * Round 7, the composer: what the claim asserts, as atoms ("grade:16", "seq:<epd>:<ucis>", "attack:e4@now"). A claim
   * whose every atom an earlier sentence of the answer already asserted is not shown again.
   */
  facts?: string[];
  /**
   * A shorter rendering for when `anchor` was already said: a quoted line (text the last line-quoting sentence
   * holds), `fact:<atom>` (an assertion made), or `last:<key>|<key>` (the previous sentence's claim, for "it").
   */
  short?: string;
  anchor?: string;
  /** More short forms, each with its own anchor (the first whose anchor holds is tried first). */
  shorts?: { anchor: string; text: string }[];
  /** "played:16" | "engine:16" | "before:16" | "after:16": what "but"/"instead" may contrast. */
  facet?: string;
  /** The ply the claim is about (sequence for "then"). */
  ply?: number;
  /** Authored text quoted verbatim with its source (opening notes): not re-verified, never joined. */
  quoted?: boolean;
  /**
   * Round 11: the member's colour in the game this claim is about, when it differs from the thread's (a general-thread
   * claim about a game where the member had the other colour): the backstop reads "your" moves with it.
   */
  userColor?: Color;
  /** About how the game ended: never joined to a claim about an earlier move. */
  end?: boolean;
}

export interface Catalogue {
  scope: "game" | "general";
  claims: readonly Claim[];
  /** The verifier scope the renderings were built for (the pipeline's backstop uses the same one). */
  verifyScope: VerifyScope;
}

/** A what-if of the turn, read by code (`whatif.ts` for a typed one; the chip's `whatIfUci`). */
export type CatalogueWhatIf =
  | { kind: "illegal"; san: string; text: string }
  | {
      kind: "legal";
      /** The position the move is played in (the asked one, or after the move it answers). */
      fen: string;
      uci: string;
      /** The move it answers ("12.Qg5+"), when the question names one. */
      anchor: string | null;
      /** The engine's line after the move (UCI), or null when the engine did not answer. */
      replyPv: readonly string[] | null;
      /** Stored eval (White POV) after the move, or null. */
      eval: number | null;
      /**
       * Round 9 clean-up (item 6): the same request's search of the position the move is played in (White POV), with
       * the same node budget as the one after the move, and its line; null or absent when it did not answer. The
       * "Here …; after …" comparison is said only with it.
       */
      baseEval?: number | null;
      basePv?: readonly string[] | null;
    };

export interface CatalogueTurn {
  /** The ply under discussion: the board shows the position before it. */
  ply: number;
  question: { kind: QuestionKind; text: string };
  whatIf?: CatalogueWhatIf | null;
  /** Round 8: the board's ply when the question named a move elsewhere and the answer is about that move's position. */
  boardPly?: number;
  /** Round 9 item E: the engine's search of the asked position with the side to move passing (a null move). */
  nullThreat?: NullMoveThreat | null;
  /** Round 10 (item 7): "how do I deal with it": the engine's search of the obvious capture (not its first choice). */
  defendCapture?: { uci: string; pv: readonly string[]; eval: number } | null;
}

/** Round 9 item E: the engine's answer for the position with the side to move passing (`nullMoveFen`). */
export interface NullMoveThreat {
  /** The position with the other side to move (`nullMoveFen` of the asked one). */
  fen: string;
  /** The engine's line from it (UCI), the threat first. */
  pv: readonly string[];
  /** Its eval (White POV, stored form). */
  eval: number;
}

/**
 * The asked position with the side to move passing: the other side to move, no en-passant square, the move number of
 * that side's next move. Null when the side to move is in check or the game is over (a pass is not a position then).
 */
export function nullMoveFen(fen: string): string | null {
  let c: Chess;
  try {
    c = new Chess(fen);
  } catch {
    return null;
  }
  if (c.inCheck() || c.isGameOver()) return null;
  const parts = fen.split(" ");
  const black = parts[1] === "b";
  parts[1] = black ? "w" : "b";
  parts[3] = "-";
  if (black) parts[5] = String(Number(parts[5] ?? "1") + 1);
  try {
    const f = new Chess(parts.join(" "));
    return f.isGameOver() ? null : f.fen();
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------------------------------------------------ */
/* Wording helpers                                                                                              */
/* ------------------------------------------------------------------------------------------------------------ */

const PIECE: Readonly<Record<PieceType, string>> = { k: "king", q: "queen", r: "rook", b: "bishop", n: "knight", p: "pawn" };
const PLURAL: Readonly<Record<PieceType, string>> = { k: "kings", q: "queens", r: "rooks", b: "bishops", n: "knights", p: "pawns" };
const NUMBER_WORDS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"];
const numberWord = (n: number): string => NUMBER_WORDS[n] ?? String(n);

/** FNV-1a of a string: the deterministic phrasing choice. */
function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

/** One of a few phrasings, chosen by the claim's key. */
export function pick<T>(key: string, variants: readonly T[]): T {
  return variants[hash(key) % variants.length] as T;
}

/** "a, b and c". */
export function listWords(items: readonly string[], joiner = "and"): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} ${joiner} ${items[items.length - 1]}`;
}

/** Capitalises the first letter and ends the sentence with a full stop. */
export function sentence(text: string): string {
  const t = text.trim();
  const s = t.charAt(0).toUpperCase() + t.slice(1);
  return /[.!?]["”]?$/.test(s) ? s : `${s}.`;
}

/** First words that keep their capital after a connective: the pronoun "I", the sides. */
const KEEP_CAPITAL = new Set(["I", "I'm", "I've", "White", "Black", "White's", "Black's"]);

/** The claim as a clause to embed after a connective: no final full stop, an ordinary first word in lower case. */
export function claimBody(text: string): string {
  const t = text.replace(/[.]\s*$/, "");
  const first = /^[A-Z][a-z']*\b/.exec(t)?.[0];
  return first && !KEEP_CAPITAL.has(first) && !/^I\b/.test(t) ? t.charAt(0).toLowerCase() + t.slice(1) : t;
}

type Who = "you" | "your opponent";

/** "your knight on f3", "your opponent's bishop on b7". */
function pieceRef(fen: string, sq: string, user: Color, own = true): string {
  const p = pieceAt(fen, sq);
  if (!p) return sq;
  const whose = p.color === user ? "your" : own ? "your opponent's" : "the";
  return `${whose} ${PIECE[p.type]} on ${sq}`;
}

/** "the bishop on b7" (an attacker or defender named after the piece it acts on). */
function theRef(fen: string, sq: string, user: Color): string {
  const p = pieceAt(fen, sq);
  if (!p) return sq;
  return `${p.color === user ? "your" : "the"} ${PIECE[p.type]} on ${sq}`;
}

/** Number words for an amount of material in pawns. */
function pawnsWorth(v: number, fen?: string, user?: Color): string {
  const a = Math.abs(v);
  if (a === 1) return "a pawn";
  // Round 8 (run 6: "three pawns' worth of material up" for a knight): exactly one piece apart says the piece.
  if (fen && user) {
    const count = (c: Color, t: PieceType) => new Chess(fen).findPiece({ type: t, color: c }).length;
    const opp: Color = user === "w" ? "b" : "w";
    const up: Color = v > 0 ? user : opp;
    const down: Color = up === user ? opp : user;
    const diffs = (["p", "n", "b", "r", "q"] as const).map((t) => [t, count(up, t) - count(down, t)] as const);
    const nonZero = diffs.filter(([, d]) => d !== 0);
    if (nonZero.length === 1 && nonZero[0]![1] === 1 && nonZero[0]![0] !== "p" && PIECE_VALUE[nonZero[0]![0]] === a) return `a ${PIECE[nonZero[0]![0]]}`;
  }
  return `${numberWord(a)} pawns' worth of material`;
}

/** A pawn of `side` one or two steps from promoting (the reason a count and the engine disagree), else null. */
function promotionNear(fen: string, side: Color, user: Color): string | null {
  const board = new Chess(fen).board();
  for (const row of board) {
    for (const cell of row) {
      if (!cell || cell.type !== "p" || cell.color !== side) continue;
      const rank = Number(cell.square[1]);
      const steps = side === "w" ? 8 - rank : rank - 1;
      if (steps <= 2) return `${pieceRef(fen, cell.square, user)} is ${steps === 1 ? "one step" : "two steps"} from promoting`;
    }
  }
  return null;
}

/**
 * Round 8 (run 6 #18: "you come out a pawn up" at −4.3): when the count and the engine's verdict differ by more than two
 * pawns, the verdict comes with the count, with the reason when it is a pawn about to promote.
 */
function verdictTail(balance: number, stored: number | null, fen: string, user: Color): string {
  if (stored === null || isMateEval(stored)) return "";
  const forUser = user === "w" ? stored : -stored;
  if (Math.abs(forUser - balance * 100) <= 200) return "";
  const favored: Color = (stored > 0) === true ? "w" : "b";
  const why = promotionNear(fen, favored, user);
  return `, though the engine rates it ${evalNumber(stored)}${why ? `: ${why}` : ""}`;
}

/** The balance at the end of a line, from the member's side: "you come out a pawn up", "material is level". */
function balanceWords(v: number, key: string, fen?: string, user?: Color): string {
  if (v === 0) return "material is level";
  const dir = v > 0 ? "up" : "down";
  return pick(key, [`you come out ${pawnsWorth(v, fen, user)} ${dir}`, `you end ${pawnsWorth(v, fen, user)} ${dir}`]);
}

/** The eval in the coach's two forms: the number from White's view and the words from the member's. */
function evalNumber(stored: number): string {
  return `${formatEval(stored)} for White`;
}

/** "(+4.2 for White)": the number after the words. */
function evalParen(stored: number): string {
  return `(${evalNumber(stored)})`;
}

/**
 * Round 11 (judge run 10: "−1.5" called "slightly worse" exactly on a band boundary): an eval with its band words, or,
 * within BAND_WORD_MARGIN_PAWNS of a band boundary, the number alone after a neutral phrase. `you` and `pos` replace
 * evalPhrase's "you are" and "the position is"; `neutral` leads the bare number ("it was" → "it was about +1.5 for
 * White"). A mate keeps its words (mateWords says those).
 */
function bandSafe(stored: number): boolean {
  return isMateEval(stored) || bandWordSafe([stored], "w");
}
function evalSay(stored: number, user: Color, you: string, pos: string, neutral: string): string {
  if (!bandSafe(stored)) return `${neutral} about ${evalNumber(stored)}`;
  return `${evalPhrase(stored, user).replace(/^you are\b/, you).replace(/^the position is\b/, pos).replace(/^you have\b/, you === "you were" ? "you had" : "you have")} ${evalParen(stored)}`;
}

/** The words of a mate eval from the member's view: "you had a forced mate in 2" / "your opponent had …". */
function mateWords(stored: number, user: Color, past: boolean): string | null {
  if (!isMateEval(stored)) return null;
  const band = evalBand(stored, user);
  const n = mateMoves(stored);
  if (n === 0) return past ? "it was checkmate" : "it is checkmate";
  const verb = past ? "had" : "have";
  const verbOpp = past ? "had" : "has";
  return band === "mating" ? `you ${verb} a forced mate in ${n}` : `your opponent ${verbOpp} a forced mate in ${n}`;
}

const BAD: ReadonlySet<JudgementName> = new Set(["BLUNDER", "MISTAKE", "INACCURACY", "MISS"]);
const GRADE_WORD: Readonly<Record<JudgementName, string>> = {
  BLUNDER: "a blunder",
  MISTAKE: "a mistake",
  INACCURACY: "an inaccuracy",
  MISS: "a miss",
  BRILLIANT: "brilliant",
  GREAT: "a great move",
  BEST: "the best move",
  EXCELLENT: "excellent",
  GOOD: "a good move",
  BOOK: "a book move",
  FORCED: "the only move",
  INTERESTING: "an interesting move",
};

/* ------------------------------------------------------------------------------------------------------------ */
/* The builder                                                                                                  */
/* ------------------------------------------------------------------------------------------------------------ */

class Builder {
  readonly claims: Claim[] = [];
  /** Moves the server computed from the board that no stored line holds (safe squares, replies to a check): the
   *  backstop's scope gets them as tool lines, as the facts once got a tool's result. */
  readonly lines: { fen: string; uci: string[]; evalAfter?: number | null }[] = [];
  private readonly keys = new Set<string>();
  private counters = { game: 0, turn: 0 };
  constructor(private readonly group: "game" | "turn") {}

  private readonly texts = new Set<string>();
  add(kind: ClaimKind, key: string, text: string, params: Record<string, ClaimParam> = {}, moves: readonly string[] = [], group = this.group): Claim | null {
    // (A what-if claim may repeat a text another claim has: the engine-down code answer selects its claims by key.)
    if (!text || this.keys.has(key) || (this.texts.has(sentence(text)) && !key.startsWith("whatif."))) return null;
    this.keys.add(key);
    this.texts.add(sentence(text));
    this.counters[group] += 1;
    const id = `${group === "game" ? "g" : "t"}${this.counters[group]}`;
    const claim: Claim = { id, key, kind, group, params, text: sentence(text), moves: moves.map((m) => m.replace(/^\d+(?:\.\.\.|…|\.)\s?/, "")) };
    deriveComposition(claim);
    this.claims.push(claim);
    return claim;
  }
}

/**
 * The composer's metadata from a claim's key (atoms, facet, ply); builders that know more (line quotes, squares) set
 * or extend it after `add`.
 */
function deriveComposition(c: Claim): void {
  const m = /^move\.(\d+)\.([a-z_]+)/.exec(c.key);
  if (m) {
    const p = Number(m[1]);
    const what = m[2] as string;
    c.ply = p;
    const atoms: Record<string, string[]> = {
      // (A grade of the member's move says who played it: live r8d "Your 30…Rh1+ was a miss. … You played 30…Rh1+.")
      grade: [`grade:${p}`, ...(c.params.grade === "BEST" ? [`engine:${p}`] : []), ...(c.params.by === "you" ? [`played:${p}`] : [])],
      swing: [`grade:${p}`, `before:${p}`, `after:${p}`],
      before: [`before:${p}`],
      after: [`after:${p}`],
      played: [`played:${p}`],
      engine: [`engine:${p}`],
      // (What the engine's move kept is the eval before the move: live r8l said the compare, then "In short, your 15…Na7
      // was a blunder: before it the position was about equal, and after it …".)
      engine_kept: [`engine:${p}`, `best_eval:${p}`, `before:${p}`],
      best_eval: [`best_eval:${p}`],
      compare: [`engine:${p}`, `best_eval:${p}`, `before:${p}`, `after:${p}`],
      allowed: [`allowed:${p}`],
    };
    c.facts = atoms[what] ?? [c.key];
    c.facet = what === "before" ? `before:${p}` : ["engine", "engine_kept", "best_eval", "bestfx", "compare"].includes(what) ? `engine:${p}` : what === "after" ? `after:${p}` : `played:${p}`;
    return;
  }
  const mm = /^moment\.(\d+)$/.exec(c.key);
  if (mm) {
    c.ply = Number(mm[1]);
    c.facts = c.params.best ? [`grade:${c.ply}`, `engine:${c.ply}`] : [`grade:${c.ply}`];
    c.facet = `played:${c.ply}`;
    return;
  }
  const ln = /^line\.(best|reply)\.(\d+)\./.exec(c.key);
  if (ln) {
    const p = Number(ln[2]);
    c.ply = ln[1] === "reply" ? p - 1 : p;
    c.facet = ln[1] === "reply" ? `played:${p - 1}` : `engine:${p}`;
  }
  if (c.kind === "ending" || c.kind === "grade_counts" || c.key === "game.ending_eval") c.end = c.kind === "ending" || c.key === "game.ending_eval";
  c.facts ??= [c.key];
}

/** The material of a line step by step, from the member's side. */
export interface LineStep {
  san: string;
  /** "29…Qxf1+" or "30.Kxf1" (the label as the line is quoted). */
  label: string;
  color: Color;
  captured: PieceType | null;
  promotion: PieceType | null;
  balance: number;
  check: boolean;
  mate: boolean;
  stalemate: boolean;
  to: string;
}

export function lineSteps(fen: string, sans: readonly string[], user: Color, startAbsPly: number): LineStep[] {
  const c = new Chess(fen);
  const out: LineStep[] = [];
  for (let i = 0; i < sans.length; i++) {
    let m: Move;
    try {
      m = c.move(sans[i] as string);
    } catch {
      break;
    }
    const abs = startAbsPly + i;
    const no = Math.floor(abs / 2) + 1;
    out.push({
      san: m.san,
      label: `${no}${abs % 2 === 0 ? "." : "…"}${m.san}`,
      color: m.color as Color,
      captured: (m.captured as PieceType | undefined) ?? null,
      promotion: (m.promotion as PieceType | undefined) ?? null,
      balance: materialBalance(c.fen(), user),
      check: c.inCheck(),
      mate: c.isCheckmate(),
      stalemate: c.isStalemate(),
      to: m.to,
    });
  }
  return out;
}

/** A quoted line with move numbers: the first move numbered, then every White move ("29…Qxf1+ 30.Kxf1 Rxe5 31.fxe5"). */
function quote(steps: readonly LineStep[]): string {
  return steps.map((s, i) => (i === 0 || s.color === "w" ? s.label : s.san)).join(" ");
}

function absPlyOf(fen: string): number {
  const parts = fen.split(" ");
  return 2 * (Number(parts[5]) - 1) + (parts[1] === "b" ? 1 : 0);
}

/**
 * The prefixes of a line worth a material claim: each that ends right after the balance changed and is not cut before
 * a recapture (the next move does not take on the same square), plus the whole line. At most `max`, the whole line
 * always among them.
 */
function materialCuts(steps: readonly LineStep[], startBalance: number, max = 4): number[] {
  const cuts: number[] = [];
  let prev = startBalance;
  for (let i = 0; i < steps.length; i++) {
    const s = steps[i]!;
    const changed = s.balance !== prev;
    prev = s.balance;
    if (!changed) continue;
    // Never cut right before a capture (the verifier's V14: a quote stops at a quiet move, never before a take-back).
    const next = steps[i + 1];
    // (Round 11, judge run 10: "After 72.h8=Q you end eight pawns' worth up" with 72…c1=Q next: a count is never cut
    // before the other side's promotion either.)
    if (next && (next.captured || next.promotion)) continue;
    cuts.push(i + 1);
  }
  if (!cuts.includes(steps.length) && steps.length > 0) cuts.push(steps.length);
  // Keep the last cuts (they are the longer quotes) within the budget, the whole line included.
  return cuts.slice(-max);
}

/** The position after `part` from `fen`. */
function endFenOf(fen: string, part: readonly LineStep[]): string {
  const c = new Chess(fen);
  for (const st of part) c.move(st.san);
  return c.fen();
}

/** Round 11: the side to move has a legal promotion (a count there is not settled: the race is still on). */
function canPromote(fen: string): boolean {
  try {
    return new Chess(fen).moves({ verbose: true }).some((m) => !!m.promotion);
  } catch {
    return false;
  }
}

/** True when the piece that made the last capture of `part` can be taken back. */
function endAttacked(fen: string, part: readonly LineStep[]): boolean {
  const c = new Chess(fen);
  for (const st of part) c.move(st.san);
  const last = part[part.length - 1]!;
  return attackersOf(c.fen(), last.to, last.color === "w" ? "b" : "w").length > 0;
}

/** Pieces each side gives up along a line (captured pieces), member first. */
function losses(steps: readonly LineStep[], user: Color): { you: PieceType[]; them: PieceType[] } {
  const you: PieceType[] = [];
  const them: PieceType[] = [];
  for (const s of steps) {
    if (!s.captured) continue;
    if (s.color === user) them.push(s.captured);
    else you.push(s.captured);
  }
  return { you, them };
}

/**
 * Round 9 (items D, F): what a line does to material, as the change it causes from the first mover's side ("gives up a
 * bishop for a pawn", "wins a knight"), never the balance that was already there. Null for an even trade or a line
 * that takes nothing (the trade claim says that), or more than two pieces on a side.
 */
function netWords(steps: readonly LineStep[], user: Color): string | null {
  if (steps.length === 0) return null;
  const l = losses(steps, user);
  const moverIsUser = steps[0]!.color === user;
  const gave = moverIsUser ? l.you : l.them;
  const got = moverIsUser ? l.them : l.you;
  const value = (xs: readonly PieceType[]) => xs.reduce((a, t) => a + PIECE_VALUE[t], 0);
  const amount = (xs: readonly PieceType[]): string | null => (xs.length === 1 ? `a ${PIECE[xs[0]!]}` : xs.length === 2 ? `a ${PIECE[xs[0]!]} and a ${PIECE[xs[1]!]}` : null);
  const net = value(got) - value(gave);
  if (net === 0 || (gave.length === 0 && got.length === 0)) return null;
  if (net < 0) {
    const g = amount(gave);
    if (!g || got.length > 1) return null;
    return `gives up ${g} for ${got.length ? amount(got) : "nothing"}`;
  }
  const w = amount(got);
  if (!w || gave.length > 1) return null;
  return gave.length ? `wins ${w} for ${amount(gave)}` : `wins ${w}`;
}

/**
 * Round 11 (judge run 10: "8…Ra7 9.Bxa6 bxa6 wins a bishop for a pawn" never said who wins it): the material change
 * of a line with its subject, the line's first mover ("In 15…Bxb3 16.cxb3, you give up a bishop for a pawn.").
 */
function netSentence(q: string, nw: string, steps: readonly LineStep[], user: Color, tail = ""): string {
  const who = steps[0]?.color === user ? "you" : "your opponent";
  // ("<line> wins you …" / "<line> costs your opponent …": the verifier's V6 reads the line's change in that form.)
  const words = nw.replace(/^wins\b/, `wins ${who}`).replace(/^gives up\b/, `costs ${who}`);
  return `${q} ${words}${tail}.`;
}

/**
 * Round 10 (item 7): what a line wins for its first mover, net, in plain terms, with even trades cancelled: "wins the
 * exchange" (a rook for a minor piece), "wins a bishop for a pawn", or a single piece (`single`: the caller names it
 * and its square). Null when it wins nothing or is too tangled to say plainly.
 */
export function netWin(steps: readonly LineStep[], user: Color): { words: string; single: boolean } | null {
  if (steps.length === 0) return null;
  const l = losses(steps, user);
  const moverIsUser = steps[0]!.color === user;
  const gave = [...(moverIsUser ? l.you : l.them)];
  const got = [...(moverIsUser ? l.them : l.you)];
  for (const t of [...got]) {
    const i = gave.indexOf(t);
    if (i >= 0) {
      gave.splice(i, 1);
      got.splice(got.indexOf(t), 1);
    }
  }
  const value = (xs: readonly PieceType[]) => xs.reduce((a, t) => a + PIECE_VALUE[t], 0);
  if (value(got) - value(gave) <= 0 || got.length === 0) return null;
  if (got.length === 1 && got[0] === "r" && gave.length === 1 && (gave[0] === "b" || gave[0] === "n")) return { words: "wins the exchange", single: false };
  if (got.length === 1 && gave.length === 0) return { words: `wins a ${PIECE[got[0]!]}`, single: true };
  const amount = (xs: readonly PieceType[]) => (xs.length === 1 ? `a ${PIECE[xs[0]!]}` : xs.length === 2 ? `a ${PIECE[xs[0]!]} and a ${PIECE[xs[1]!]}` : null);
  const w = amount(got);
  const g = gave.length ? amount(gave) : "";
  if (!w || g === null) return null;
  return { words: gave.length ? `wins ${w} for ${g}` : `wins ${w}`, single: false };
}

/** Pieces traded along a line: a piece type both sides lost (pawns aside). */
function tradedTypes(steps: readonly LineStep[], user: Color): PieceType[] {
  const l = losses(steps, user);
  const out: PieceType[] = [];
  for (const t of ["q", "r", "b", "n"] as const) {
    if (l.you.includes(t) && l.them.includes(t)) out.push(t);
  }
  return out;
}

/* ------------------------------------------------------------------------------------------------------------ */
/* Game claims                                                                                                  */
/* ------------------------------------------------------------------------------------------------------------ */

const TIME_WORD: Readonly<Record<string, string>> = {
  BULLET: "a bullet game",
  BLITZ: "a blitz game",
  RAPID: "a rapid game",
  CLASSICAL: "a classical game",
  DAILY: "a daily game",
};

function gameClaims(input: CoachGameInput, b: Builder): void {
  const r = replayOf(input);
  const n = r.san.length;
  const user = input.userColor;
  const who = (p: number): Who => (moverAt(p, r.startMover) === user ? "you" : "your opponent");
  const plyText = (p: number) => `${moveLabel(p, input.startPly)}${r.san[p]}`;

  // How the game ended (text/ending.ts, the member's side).
  const ending = endingSentence(input.endMethod, input.result);
  if (ending) b.add("ending", "game.ending", ending, { endMethod: input.endMethod, result: input.result });
  else if (input.result) {
    const word = input.result === "win" ? "You won this game." : input.result === "loss" ? "You lost this game." : "This game was a draw.";
    b.add("ending", "game.result", word, { result: input.result });
  }
  if (input.timeClass && TIME_WORD[input.timeClass]) b.add("time_class", "game.time", `This was ${TIME_WORD[input.timeClass]}.`, { timeClass: input.timeClass });
  // Run 5: "You resigned" while winning by +9.8 is part of how the game ended.
  const final = input.evals[n];
  if (final !== undefined && input.result === "loss" && (input.endMethod === "RESIGNATION" || input.endMethod === "TIMEOUT")) {
    const band = evalBand(final, user);
    if (band === "winning" || band === "clearly_better" || band === "mating") {
      const how = input.endMethod === "RESIGNATION" ? "You resigned" : "You ran out of time";
      const words = band === "clearly_better" ? "a clearly better position" : "a winning position";
      const c = b.add("ending", "game.ending_eval", `${how} after ${plyText(n - 1)}, in ${words} (${evalNumber(final)}).`, { eval: formatEval(final) });
      if (c) Object.assign(c, { end: true, facts: ["game.ending", "game.ending_eval"] });
      // (Round 8, r8a: "You resigned, and you resigned after 24…Kg7, …": the plain ending is not offered beside it.)
      const plain = b.claims.findIndex((x) => x.key === "game.ending");
      if (plain >= 0) b.claims.splice(plain, 1);
    }
  }

  // The opening (our ECO table only), the book moves of this game and where it left book.
  const opening = cleanOpening(input.opening);
  if (opening) {
    const name = opening.eco ? `${opening.name} (${opening.eco})` : opening.name;
    b.add("opening", "game.opening", pick("game.opening", [`This game was a ${name}.`, `The opening of this game was the ${name}.`]), { name: opening.name, eco: opening.eco });
    // The openings library's authored notes for this opening, quoted verbatim with their source (not re-verified:
    // owner-curated text; the claim is what the notes say). None → said honestly.
    const notes = input.openingNotes;
    // Round 9 item L (run 8 #36: the C54 game went 5.d3 and the coach quoted "5.d4 strikes the centre"): only the notes
    // of the moves this game actually played, in order, up to the first move it did not play; that move is named.
    const r0 = replayOf(input);
    const played: string[] = [];
    let divergedAt: string | null = null;
    let gameMove: string | null = null;
    for (const x of notes?.notes.map((y) => y.trim()).filter(Boolean) ?? []) {
      const m = /^(\d+)(\.\.\.|…|\.)\s?(O-O(?:-O)?|[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?[+#]?)/.exec(x);
      if (!m) {
        if (played.length > 0) played.push(x);
        continue;
      }
      const p = (Number(m[1]) - 1) * 2 + (m[2] === "." ? 0 : 1) - input.startPly;
      const strip = (z: string) => z.replace(/[+#]$/, "");
      if (p < 0 || p >= r0.san.length || strip(r0.san[p] as string) !== strip(m[3] as string)) {
        divergedAt = `${m[1]}${m[2] === "." ? "." : "…"}${m[3]}`;
        gameMove = p >= 0 && p < r0.san.length ? `${moveLabel(p, input.startPly)}${r0.san[p]}` : null;
        break;
      }
      played.push(x);
    }
    if (notes && played.length > 0) {
      // As many whole notes as fit one sentence of the coach (400 characters with the lead-in).
      let quoted = "";
      for (const x of played) {
        const next = quoted ? `${quoted} ${x}` : x;
        if (next.length > 300) break;
        quoted = next;
      }
      const c = b.add("opening_notes", "game.opening_notes", `From the openings library's notes on the ${notes.opening}: "${quoted}"`, { opening: notes.opening, source: "openings.moveNotes" });
      if (c) c.quoted = true;
      if (divergedAt && gameMove) {
        const d = b.add("opening_notes", "game.opening_notes_end", `The library's notes go on with ${divergedAt}; this game went ${gameMove}, and the library has no notes for that line yet.`, { opening: notes.opening });
        if (d) d.quoted = true;
      }
    } else if (notes && notes.notes.length > 0) {
      b.add("opening_notes", "game.opening_no_notes", `The openings library has no notes for the line this game played yet.`, { opening: opening.name });
    } else {
      b.add("opening_notes", "game.opening_no_notes", `The openings library has no notes on the ${opening.name} yet.`, { opening: opening.name });
    }
    let book = 0;
    while (book < n && input.judgements[book] === J.BOOK) book++;
    // The quote stops before a quiet move, never right before a capture (V14).
    let shown = Math.min(book, 12);
    while (shown > 2 && shown < n && /x/.test(r.san[shown] as string)) shown--;
    if (book >= 2 && shown >= 2) {
      const sans = numberedLine(input, 0, r.san.slice(0, shown));
      const all = shown === book;
      b.add("book", "game.book", all ? `The book moves of this game were ${sans.join(" ")}.` : `This game followed the book with ${sans.join(" ")}.`, { plies: shown }, r.san.slice(0, shown));
    }
    if (book > 0 && book < n) b.add("left_book", "game.left_book", `The game left the book with ${plyText(book)}.`, { ply: book }, [r.san[book] as string]);
  }

  // The decisive move (P3's decisivePly, the same rule the review uses); none in a draw or a holdable loss on time.
  // Round 8 (run 6: the summary's "decisive" slot named 7.Nc3, the headline 10.Bh6): when no move decided the game
  // (a loss resigned while winning, a draw), the move that turned it: the member's largest win-chance drop (≥ 20 points).
  // Round 11 (judge run 10, finding 9): literally the review headline's function (text/decided.ts `decidingMoment`).
  const dm = decidingMoment(input.evals, user, input.result, (q) => moverAt(q, r.startMover));
  const decided = dm && !dm.turned ? dm.ply : null;
  const turned = dm && dm.turned ? dm.ply : null;
  const k = decided ?? turned;
  if (k !== null && k < n) {
    const t = plyText(k);
    const dText = turned !== null ? `The game turned on ${t}.` : pick(`game.decisive.${k}`, [`${t} decided the game.`, `The game was decided by ${t}.`]);
    b.add("decisive", `game.decisive.${k}`, dText, { ply: k, by: who(k), turned: turned !== null }, [r.san[k] as string]);
    // What the decisive move allowed (the engine's line after it, with the material along it) and what the game did
    // next: "it hung a knight" is said by the move that allowed it and the move that took it, never folded into one.
    const scope = buildGameScope(input);
    const lt = {
      b,
      user,
      quotable: (text: string) => {
        const v = verifySentence(text, scope);
        return v.ok || !v.failures.some((f) => f.rule === "V14");
      },
      passes: (text: string) => verifySentence(text, scope).ok,
    } as unknown as TurnCtx;
    const reply = linePv(input, k + 1);
    if (k + 1 <= n && reply.length > 0) {
      lineClaims(lt, r.fens[k + 1] as string, reply, { key: `game.decisive.${k}.reply`, kind: "reply", eval: input.evals[k + 1] ?? null, by: who(k + 1), intro: (q) => `After ${t} the engine's line was ${q}` });
    }
    // Round 10 (item 12, run 9: the win's summary said "12…Qa4 decided the game" and never that it allowed bxa4, which
    // wins the queen): with only the engine's reply stored (no line to quote), what that one move does.
    if (k + 1 <= n && reply.length > 0 && !b.claims.some((c) => c.key === `game.decisive.${k}.reply.point` || c.key === `game.decisive.${k}.reply.note.0`)) {
      try {
        const afterFen = r.fens[k + 1] as string;
        const u = reply[0] as string;
        const rm = new Chess(afterFen).move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
        const rLabel = `${moveLabel(k + 1, input.startPly)}${rm.san}`;
        const cl = moveClauses(afterFen, rm, user);
        let kept = [...cl];
        let text: string | null = null;
        while (kept.length > 0) {
          const x = `${t} allowed ${describeMove(rLabel, kept, rm, user, true)}.`;
          if (verifySentence(x, scope).ok) {
            text = x;
            break;
          }
          kept = kept.slice(0, -1);
        }
        if (text) {
          const al = b.add("decisive", `game.decisive.${k}.reply.point`, text, { ply: k, reply: rLabel }, [r.san[k] as string, rm.san]);
          if (al) al.ply = k;
        }
      } catch {
        // the stored reply does not replay: nothing said
      }
    }
    let end = Math.min(n, k + 4);
    while (end < n && end < k + 8 && /x/.test(r.san[end] as string)) end++;
    if (end - k >= 2) lineClaims(lt, r.fens[k] as string, r.uci.slice(k, end), { key: `game.decisive.${k}.game`, kind: "game", eval: null, by: who(k), intro: (q) => `In the game it went ${q}` });
  }

  // Key moments: the list, then each one's grade and the engine's move.
  const moments = input.moments.map((m) => m.ply).filter((p) => p >= 0 && p < n);
  if (moments.length > 0) {
    const list = listWords(moments.map(plyText));
    b.add("key_moments", "game.moments", moments.length === 1 ? `The key moment of this game was ${list}.` : `The key moments of this game were ${list}.`, { plies: moments.map(String) }, moments.map((p) => r.san[p] as string));
  }
  for (const p of moments) {
    const name = judgementName(input.judgements[p] ?? 0);
    const fen = r.fens[p] as string;
    const best = sanLine(fen, linePv(input, p).slice(0, 1))[0] ?? null;
    const played = r.san[p] as string;
    const mover = who(p);
    const t = plyText(p);
    if (name && best && best !== played) {
      const bestText = `${moveLabel(p, input.startPly)}${best}`;
      const text =
        mover === "you"
          ? pick(`moment.${p}`, [`At move ${moveNoOf(input, p)} you played ${t}, ${GRADE_WORD[name]}; the engine wanted ${bestText}.`, `${t} was ${GRADE_WORD[name]}: the engine's choice there was ${bestText}.`])
          : `Your opponent's ${t} was ${GRADE_WORD[name]}; the engine wanted ${bestText}.`;
      b.add("moment", `moment.${p}`, text, { ply: p, grade: name, best: bestText, by: mover }, [played, best]);
    } else if (name) {
      b.add("moment", `moment.${p}`, mover === "you" ? `${t} was ${GRADE_WORD[name]}.` : `Your opponent's ${t} was ${GRADE_WORD[name]}.`, { ply: p, grade: name, by: mover }, [played]);
    }
  }

  // The member's finest move (run 5: "Your 23.Nxe5 was a great move" for a forced recapture): see `positivePly`.
  const good = positivePly(input);
  if (good !== null) {
    const name = judgementName(input.judgements[good] ?? 0) as JudgementName;
    const c = b.add("moment", "game.positive", `Your finest move of the game was ${plyText(good)}, ${GRADE_WORD[name]}.`, { ply: good, grade: name, by: "you" }, [r.san[good] as string]);
    if (c) Object.assign(c, { facts: [`grade:${good}`], ply: good });
  }

  // How many moves of each bad grade each side played.
  const counts = { you: new Map<JudgementName, number>(), opp: new Map<JudgementName, number>() };
  for (let p = 0; p < n; p++) {
    const name = judgementName(input.judgements[p] ?? 0);
    if (!name || !BAD.has(name)) continue;
    const m = who(p) === "you" ? counts.you : counts.opp;
    m.set(name, (m.get(name) ?? 0) + 1);
  }
  const countWords = (m: Map<JudgementName, number>) =>
    (["BLUNDER", "MISTAKE", "MISS", "INACCURACY"] as const)
      .filter((g) => m.get(g))
      .map((g) => {
        const c = m.get(g)!;
        const noun = g === "INACCURACY" ? (c === 1 ? "inaccuracy" : "inaccuracies") : g === "MISS" ? (c === 1 ? "miss" : "misses") : `${g.toLowerCase()}${c === 1 ? "" : "s"}`;
        return `${numberWord(c)} ${noun}`;
      });
  // Right after a sentence that named one of the counted moves, the count says so ("…, including that one"; "That was
  // your only blunder in this game."): the dev two-player pass read "Also … two inaccuracies" as two more.
  const badPlies = (side: Who) => {
    const out: number[] = [];
    for (let p = 0; p < n; p++) {
      const name = judgementName(input.judgements[p] ?? 0);
      if (name && BAD.has(name) && who(p) === side) out.push(p);
    }
    return out;
  };
  const countClaim = (key: string, side: Who, m: Map<JudgementName, number>) => {
    const words = countWords(m);
    const subject = side === "you" ? "you" : "your opponent";
    const text = words.length ? `In this game ${subject} made ${listWords(words)}.` : `In this game ${subject} made no blunders, mistakes or misses.`;
    const c = b.add("grade_counts", key, text, { side: side === "you" ? "you" : "your opponent" });
    const plies = badPlies(side);
    if (!c || plies.length === 0) return;
    const total = [...m.values()].reduce((x, y) => x + y, 0);
    const only = total === 1 ? (judgementName(input.judgements[plies[0] as number] ?? 0) as JudgementName) : null;
    const anchorOf = (p: number) => `last:${[`moment.${p}`, `move.${p}.grade`, `move.${p}.swing`, `game.decisive.${p}`].join("|")}`;
    if (only) {
      const short = `That was ${side === "you" ? "your" : "your opponent's"} only ${only === "INACCURACY" ? "inaccuracy" : only === "MISS" ? "miss" : only.toLowerCase()} in this game.`;
      Object.assign(c, { short, anchor: anchorOf(plies[0] as number) });
    } else {
      // (Round 8, run 6: "…, including that one" read awkwardly: "one of them the 7.Nc3 above".)
      c.shorts = plies.map((p) => ({ anchor: anchorOf(p), text: `${text.replace(/\.$/, "")}, one of them the ${plyText(p)} above.` }));
    }
  };
  countClaim("game.counts.you", "you", counts.you);
  countClaim("game.counts.opponent", "your opponent", counts.opp);
  // Both clean: one sentence, not the same frame twice (dev two-player pass).
  if (counts.you.size === 0 && counts.opp.size === 0) {
    const c = b.add("grade_counts", "game.counts.both", "In this game you made no blunders, mistakes or misses, and neither did your opponent.", { side: "both" });
    if (c) c.facts = ["game.counts.you", "game.counts.opponent"];
  }
}

/**
 * The member's finest move by the review's grading, with a sane rule: graded BRILLIANT or GREAT (else the review's own
 * best decision when it is one of those or BEST), never a recapture on the square the opponent just took on, never
 * the only legal move. Null when no move qualifies.
 */
export function positivePly(input: CoachGameInput): number | null {
  const r = replayOf(input);
  const ok = (p: number): boolean => {
    if (p < 0 || p >= r.san.length || moverAt(p, r.startMover) !== input.userColor) return false;
    const pos = new Chess(r.fens[p] as string);
    if (pos.moves().length <= 1) return false;
    const to = (r.uci[p] as string).slice(2, 4);
    const prev = p > 0 ? r.uci[p - 1] : undefined;
    if (prev && prev.slice(2, 4) === to && /x/.test(r.san[p - 1] as string) && /x/.test(r.san[p] as string)) return false;
    // (Round 11, scorer r11a: "5…dxc3, a great move" only won back the piece 5.exf6 had just taken: a capture of a piece
    // of the value the opponent's previous move captured is winning material back, not a standout move.)
    if (p > 0 && /x/.test(r.san[p - 1] as string) && /x/.test(r.san[p] as string)) {
      const took = new Chess(r.fens[p - 1] as string).move({ from: (prev as string).slice(0, 2), to: (prev as string).slice(2, 4), promotion: (prev as string)[4] }).captured;
      const u = r.uci[p] as string;
      const takes = new Chess(r.fens[p] as string).move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }).captured;
      if (took && takes && PIECE_VALUE[took as PieceType] === PIECE_VALUE[takes as PieceType]) return false;
    }
    return true;
  };
  for (const want of ["BRILLIANT", "GREAT"] as const) {
    for (let p = 0; p < r.san.length; p++) if (judgementName(input.judgements[p] ?? 0) === want && ok(p)) return p;
  }
  const bp = input.bestPly;
  if (bp !== null && bp !== undefined && ok(bp) && ["BRILLIANT", "GREAT", "BEST"].includes(judgementName(input.judgements[bp] ?? 0) ?? "")) return bp;
  // Round 8 (run 6: no best decision at all): the member's BEST move that gained most against the position before the
  // opponent's previous move (it punished a mistake), when it gained at least 10 win-chance points.
  let pick2: number | null = null;
  let gain = 10;
  for (let p = 1; p < r.san.length; p++) {
    if (judgementName(input.judgements[p] ?? 0) !== "BEST" || !ok(p)) continue;
    const before = input.evals[p - 1];
    const after = input.evals[p + 1];
    if (before === undefined || after === undefined) continue;
    const g = winLoss(after, before, input.userColor);
    if (g > gain) {
      gain = g;
      pick2 = p;
    }
  }
  return pick2;
}

/** The member's move with the largest win-chance drop (at least 20 points), or null. */
export function turningPly(input: CoachGameInput): number | null {
  const r = replayOf(input);
  let best: number | null = null;
  let drop = 20;
  for (let p = 0; p < r.san.length; p++) {
    if (moverAt(p, r.startMover) !== input.userColor) continue;
    const a = input.evals[p];
    const b2 = input.evals[p + 1];
    if (a === undefined || b2 === undefined) continue;
    const d = winLoss(a, b2, input.userColor);
    if (d > drop) {
      drop = d;
      best = p;
    }
  }
  return best;
}

function moveNoOf(input: { startPly: number }, p: number): number {
  return Math.floor((input.startPly + p) / 2) + 1;
}

/** Round 11: an eval as a number that orders mates (sooner mate first) with centipawns, White's view. */
export function scoreOf(e: number): number {
  if (!isMateEval(e)) return e;
  return (e > 0 ? 1 : -1) * (1_000_000 - (mateMoves(e) ?? 0));
}

/**
 * Round 11 (judge run 10, finding 1: "Instead, the engine plays 15.Nxe6" / "From here the engine's line is 15.Nxe6 …"
 * while the coach's own evals had the move played, 15.Ne4, better: +4.0 against +2.8): the catalogue never calls a move
 * the engine's choice when its own evaluations show another move at that position to be better. Here: when the move
 * played at `ply` is better for its mover than the stored best move by BEST_MARGIN_CP (the played move's eval is the
 * analysis' eval of the position after it; the best move's is the line searched for this question, else the stored eval
 * of the position), the move played becomes the engine's choice at `ply`, with the engine's line after it.
 */
// (0: the analysis' own eval after the move played being at least the best move's is enough: the played move was
// searched one ply deeper there. Live load test: with the engine starved, 15.Ne4 at +4.08 against the stored 15.Nxe6 at +3.96.)
export const BEST_MARGIN_CP = 0;
export function settleBest(input: CoachGameInput, ply: number): CoachGameInput {
  const r = replayOf(input);
  if (ply < 0 || ply >= r.san.length) return input;
  const bestU = decodeMove(input.best[ply] ?? 0);
  const played = r.uci[ply];
  const pv0 = input.lines?.[String(ply)]?.pv?.split(" ")[0];
  if (!bestU || !played || (bestU === played && (!pv0 || pv0 === played))) return input;
  // (A move the analysis graded bad is worse by its own account: noisy or inconsistent evals never promote it.)
  const grade = judgementName(input.judgements[ply] ?? 0);
  if (grade && BAD.has(grade)) return input;
  const bestEval = input.lines?.[String(ply)]?.e ?? input.evals[ply];
  const playedEval = input.evals[ply + 1];
  if (bestEval === undefined || playedEval === undefined) return input;
  const sign = moverAt(ply, r.startMover) === "w" ? 1 : -1;
  if (sign * (scoreOf(playedEval) - scoreOf(bestEval)) < BEST_MARGIN_CP || playedEval === bestEval) return input;
  const pv = [played, ...linePv(input, ply + 1)].slice(0, 12);
  const best = [...input.best];
  best[ply] = encodeMove(played);
  // (The position's stored eval stays; the line carries the played move's own.)
  return { ...input, best, lines: { ...(input.lines ?? {}), [String(ply)]: { pv: pv.join(" "), alts: [], d: input.lines?.[String(ply)]?.d ?? 0, e: playedEval } } };
}

function linePv(input: CoachGameInput, ply: number): string[] {
  const stored = input.lines?.[String(ply)];
  if (stored?.pv) return stored.pv.split(" ").filter(Boolean);
  const b = decodeMove(input.best[ply] ?? 0);
  return b ? [b] : [];
}

/* ------------------------------------------------------------------------------------------------------------ */
/* Turn claims                                                                                                  */
/* ------------------------------------------------------------------------------------------------------------ */

interface TurnCtx {
  /** True when a line quote is complete for the verifier (never stops before a take-back another known line shows). */
  quotable?: (text: string) => boolean;
  /** True when the whole sentence passes the verifier on the turn's scope (new kinds pick a wording that does). */
  passes?: (text: string) => boolean;
  /** The same with extra tool lines in the scope (a line the server computed, as the backstop will get it). */
  passesWith?: (text: string, lines: { fen: string; uci: string[]; evalAfter?: number | null }[]) => boolean;
  input: CoachGameInput;
  user: Color;
  ply: number;
  n: number;
  fen: string;
  b: Builder;
  question: string;
  who: (p: number) => Who;
  plyText: (p: number) => string;
  /** Round 9 item E: the null-move search of the asked position, when the pipeline ran one. */
  nullThreat?: NullMoveThreat | null;
  /** Round 10 (item 7): the obvious capture's search, for "how do I deal with it". */
  defendCapture?: { uci: string; pv: readonly string[]; eval: number } | null;
}

/** Claims about one game move (the one that led to the asked position, or the one played from it). */
function moveClaims(t: TurnCtx, p: number, role: "last" | "next"): void {
  const { input, user, b } = t;
  const r = replayOf(input);
  if (p < 0 || p >= t.n) return;
  const fen = r.fens[p] as string;
  const after = r.fens[p + 1] as string;
  const san = r.san[p] as string;
  const label = t.plyText(p);
  const mover = t.who(p);
  const name = judgementName(input.judgements[p] ?? 0);
  const before = input.evals[p];
  const afterEval = input.evals[p + 1];
  const k = `move.${p}`;

  // Who played it.
  b.add("move_played", `${k}.played`, mover === "you" ? pick(k, [`You played ${label}.`, `In the game you played ${label}.`]) : pick(k, [`Your opponent played ${label}.`, `In the game your opponent played ${label}.`]), { ply: p, by: mover, role }, [san]);
  // Its grade.
  if (name) {
    const g = GRADE_WORD[name];
    const text = mover === "you" ? pick(`${k}.grade`, [`${label} was ${g}.`, `Your ${label} was ${g}.`]) : `Your opponent's ${label} was ${g}.`;
    b.add("move_grade", `${k}.grade`, text, { ply: p, grade: name, by: mover }, [san]);
  }
  // The evals around it.
  if (before !== undefined) {
    const mate = mateWords(before, user, true);
    const text = mate ? `Before ${label} ${mate}.` : `Before ${label} ${evalSay(before, user, "you were", "the position was", "it was")}.`;
    b.add("eval_before", `${k}.before`, text, { ply: p, eval: formatEval(before), band: evalBand(before, user) }, [san]);
  }
  if (afterEval !== undefined) {
    const mate = mateWords(afterEval, user, true);
    const text = mate ? `After ${label} ${mate}.` : `After ${label} ${evalSay(afterEval, user, "you were", "the position was", "it was")}.`;
    b.add("eval_after", `${k}.after`, text, { ply: p, eval: formatEval(afterEval), band: evalBand(afterEval, user) }, [san]);
  }
  // The grade with the swing in one sentence (reads better than three).
  if (name && before !== undefined && afterEval !== undefined && !isMateEval(before) && !isMateEval(afterEval) && evalBand(before, user) !== evalBand(afterEval, user)) {
    const whose = mover === "you" ? "Your" : "Your opponent's";
    const sw = b.add(
      "move_grade",
      `${k}.swing`,
      `${whose} ${label} was ${GRADE_WORD[name]}: before it ${evalSay(before, user, "you were", "the position was", "the eval was")}, and after it ${evalSay(afterEval, user, "you were", "the position was", "the eval was")}.`,
      { ply: p, grade: name, before: formatEval(before), after: formatEval(afterEval) },
      [san],
    );
    // Once the grade was said ("7.Bh6 was a blunder."), the swing without it (run 5 Q1 said the grade twice).
    // ("it" = the move the sentence just before named: only right after that move's grade.)
    if (sw) Object.assign(sw, { short: `Before it ${evalSay(before, user, "you were", "the position was", "the eval was")}, and after it ${evalSay(afterEval, user, "you were", "the position was", "the eval was")}.`, anchor: `last:move.${p}.grade|moment.${p}` });
  }
  // The engine's move instead, and what it kept.
  const pv = linePv(input, p);
  const bestSan = sanLine(fen, pv.slice(0, 1))[0] ?? null;
  if (bestSan && bestSan !== san) {
    const bestLabel = `${moveLabel(p, input.startPly)}${bestSan}`;
    const text = pick(`${k}.engine`, [`The engine preferred ${bestLabel} to ${label}.`, `The engine would have played ${bestLabel} instead of ${label}.`]);
    b.add("engine_choice", `${k}.engine`, text, { ply: p, best: bestLabel, played: label }, [bestSan, san]);
    if (before !== undefined) {
      // A mate belongs to whichever side the eval says, not to the mover (a defender's best move can still be mated).
      // (Round 11, judge run 10: "forced mate in 7" where it is mate in 6 from the position the sentence names: the
      // stored count is of the position BEFORE the engine's move. A mating move starts the count, "With X …"; after a
      // defender's move the count is unchanged.)
      const mate = mateWords(before, user, true);
      const matingMove = isMateEval(before) && (before > 0 ? "w" : "b") === moverAt(p, r.startMover);
      const keep = mate
        ? `${matingMove ? "With" : "After"} ${bestLabel} ${mate}.`
        : `After ${bestLabel} ${evalSay(before, user, "you would have been", "the position would have been", "it would have been")}.`;
      b.add("best_eval", `${k}.best_eval`, keep, { ply: p, best: bestLabel, eval: formatEval(before) }, [bestSan]);
      if (!isMateEval(before)) {
        const kept = evalSay(before, user, "you", "the position", "it at");
        const ek = b.add("engine_choice", `${k}.engine_kept`, `The engine preferred ${bestLabel}, which kept ${kept}.`, { ply: p, best: bestLabel, eval: formatEval(before) }, [bestSan]);
        // (Live r8f: "the engine preferred 30…b3 to 30…Rh1+, and the engine preferred 30…b3, which kept …": once the
        // engine's choice is said, only what it kept.)
        if (ek) Object.assign(ek, { short: `${bestLabel} would have kept ${kept}.`, anchor: `fact:engine:${p}` });
      }
      // The comparison in one sentence: what the engine's move kept vs what the move played left.
      if (!isMateEval(before) && afterEval !== undefined && !isMateEval(afterEval) && evalBand(before, user) !== evalBand(afterEval, user)) {
        b.add(
          "engine_choice",
          `${k}.compare`,
          `${bestLabel} would have kept ${evalSay(before, user, "you", "the position", "it at")}; after ${label} ${evalSay(afterEval, user, "you were", "the position was", "it was")}.`,
          { ply: p, best: bestLabel, before: formatEval(before), after: formatEval(afterEval) },
          [bestSan, san],
        );
      }
    }
  } else if (bestSan && bestSan === san && name !== "BEST") {
    b.add("engine_choice", `${k}.engine`, `${label} was also the engine's choice.`, { ply: p, best: label, played: label }, [san]);
  }
  // What a bad move allowed: the opponent's best reply and what it does (run 5: "what it allowed" vs what happened).
  const replyUci = linePv(input, p + 1)[0];
  if (replyUci && name && BAD.has(name) && p + 1 <= t.n) {
    try {
      const rc = new Chess(after);
      const rm = rc.move({ from: replyUci.slice(0, 2), to: replyUci.slice(2, 4), promotion: replyUci[4] });
      const clauses = moveClauses(after, rm, user);
      const rLabel = `${moveLabel(p + 1, input.startPly)}${rm.san}`;
      const whose = mover === "you" ? "your opponent's" : "your";
      const text = passingText(t, clauses, (cl) => `After ${label} ${whose} best reply is ${cl.length ? describeMove(rLabel, cl, rm, user, true) : rLabel}.`);
      if (text) b.add("move_grade", `${k}.allowed`, text, { ply: p, reply: rLabel }, [san, rm.san]);
    } catch {
      // the stored reply is not legal here: nothing said
    }
  }
  // What the move does on the board, and what the engine's move instead would have done.
  boardEffects(t, fen, r.uci[p] as string, label, `${k}.fx`, mover);
  if (bestSan && bestSan !== san && pv[0]) boardEffects(t, fen, pv[0], `${moveLabel(p, input.startPly)}${bestSan}`, `${k}.bestfx`, mover);
  // A piece of the mover's left hanging by it (the moved piece, or one it stopped guarding).
  const moverColor = moverAt(p, r.startMover);
  const movedTo = (r.uci[p] as string).slice(2, 4);
  const wasHanging = new Set(hangingOf(fen, moverColor));
  // Only what the move itself left hanging: the moved piece, or a piece that did not hang before it.
  // A capture of a piece worth as much as the mover is an exchange, not a piece left hanging.
  // (chess.js knows what an en-passant capture took: the square it lands on is empty.)
  const played = new Chess(fen).move({ from: (r.uci[p] as string).slice(0, 2), to: movedTo, promotion: (r.uci[p] as string)[4] });
  const exchange = !!played.captured && PIECE_VALUE[played.captured as PieceType] >= PIECE_VALUE[played.piece as PieceType];
  // Said only when it matters: the move was graded bad, or the engine's reply takes that piece.
  const replyTakes = (sq: string) => (linePv(input, p + 1)[0] ?? "").slice(2, 4) === sq;
  const matters = (sq: string) => (name !== null && BAD.has(name)) || replyTakes(sq);
  for (const sq of hangingOf(after, moverColor).filter((x) => (x === movedTo ? !exchange : !wasHanging.has(x)) && matters(x)).slice(0, 2)) {
    const attackers = attackersOf(after, sq, moverColor === "w" ? "b" : "w").map((a) => theRef(after, a, user));
    if (attackers.length === 0) continue;
    const defenders = guardsOf(after, sq, moverColor);
    const pieceText = pieceRef(after, sq, user);
    const tail = defenders.length === 0 ? "with no defenders" : `and defended only by ${listWords(defenders.map((d) => theRef(after, d, user)))}`;
    const lh = b.add("left_hanging", `${k}.hang.${sq}`, `${label} left ${pieceText} hanging: it is attacked by ${listWords(attackers)} ${tail}.`, { ply: p, square: sq }, [san]);
    // (Round 8, r8a: then "After 15…Na7, your pawn on a5 is hanging." again: the same facts as the board's own claims.)
    if (lh) lh.facts = [`hang:${sq}@played${p}`, `attack:${sq}@played${p}`];
  }
}

/** Squares of `color`'s pieces (not the king) that the other side attacks in `fen`. */
function attackedOf(fen: string, color: Color): string[] {
  const c = new Chess(fen);
  const out: string[] = [];
  for (const row of c.board()) for (const cell of row) if (cell && cell.color === color && cell.type !== "k" && attackersOf(fen, cell.square, color === "w" ? "b" : "w").length > 0) out.push(cell.square);
  return out;
}

/** Squares of `color`'s pieces (not the king) that hang in `fen`. */
function hangingOf(fen: string, color: Color): string[] {
  const c = new Chess(fen);
  const out: string[] = [];
  for (const row of c.board()) for (const cell of row) if (cell && cell.color === color && cell.type !== "k" && isHanging(fen, cell.square)) out.push(cell.square);
  return out;
}

/** What one move does on the board: the capture, the check, a fork, a pin it makes, a discovered attack, what it hits. */
/** The composer's atom for "what a move does" from a position (a note, an effect, the best move's description). */
export function doesAtom(fen: string, uci: string, full = false): string {
  return `${full ? "does+" : "does"}:${fen.split(" ").slice(0, 4).join(" ")}:${uci}`;
}

function boardEffects(t: TurnCtx, fen: string, uci: string, label: string, key: string, mover: Who): void {
  const before = t.b.claims.length;
  boardEffectsInner(t, fen, uci, label, key, mover);
  // Each effect says part of what the move does: once a note said all of it, the effect is not said again.
  for (const c of t.b.claims.slice(before)) if (c.key.startsWith(`${key}.`)) c.facts = [doesAtom(fen, uci)];
}

function boardEffectsInner(t: TurnCtx, fen: string, uci: string, label: string, key: string, mover: Who): void {
  const { b, user } = t;
  if (!uci) return;
  const c = new Chess(fen);
  let m: Move;
  try {
    m = c.move({ from: uci.slice(0, 2), to: uci.slice(2, 4), promotion: uci[4] });
  } catch {
    return;
  }
  const after = m.after;
  const san = m.san;
  const enemy: Color = m.color === "w" ? "b" : "w";
  if (m.captured) {
    const victim = `${enemy === user ? "your" : "your opponent's"} ${PIECE[m.captured as PieceType]}`;
    const sq = m.flags.includes("e") ? `${m.to[0]}${m.from[1]}` : m.to;
    b.add("capture", `${key}.capture`, `${label} takes ${victim} on ${sq}.`, { square: sq, piece: m.captured, by: mover }, [san]);
  }
  if (m.promotion) {
    b.add("capture", `${key}.promotion`, `${label} promotes the pawn to a ${PIECE[m.promotion as PieceType]}.`, { promotion: m.promotion }, [san]);
  }
  if (m.flags.includes("k") || m.flags.includes("q")) {
    b.add("capture", `${key}.castle`, `${label} castles ${m.flags.includes("k") ? "kingside" : "queenside"}.`, {}, [san]);
  }
  // A move that answers a check by putting a piece in between.
  const before = new Chess(fen);
  if (before.inCheck() && m.piece !== "k" && !m.captured) {
    const king = (before.findPiece({ type: "k", color: m.color }) as string[])[0];
    const checker = king ? attackersOf(fen, king, enemy)[0] : undefined;
    if (king && checker && onLine(checker, m.to, king)) {
      b.add("capture", `${key}.block`, `${label} blocks the check from ${theRefEnemy(fen, checker, user)}.`, { checker }, [san]);
    }
  }
  const after2 = new Chess(after);
  if (after2.isCheckmate()) b.add("gives_check", `${key}.mate`, `${label} is checkmate.`, {}, [san]);
  else if (after2.inCheck()) b.add("gives_check", `${key}.check`, `${label} gives check.`, {}, [san]);
  else if (after2.isStalemate()) b.add("gives_check", `${key}.stalemate`, `${label} is stalemate.`, {}, [san]);
  // A fork by the moved piece: two or more targets worth 3 or more (or the king and one more).
  // (Live r8f: "15…Rd5 forks the bishop on b5 and the bishop on d2" with d2 defended three times. A target counts when
  // it is the king, worth more than the forking piece, or undefended: one that is neither is no real threat, item 2f.)
  const forker = PIECE_VALUE[m.piece as PieceType];
  const targets = forkTargets(after, m.to).filter((x) => {
    const pc = pieceAt(after, x);
    return !!pc && (pc.type === "k" || PIECE_VALUE[pc.type as PieceType] > forker || attackersOf(after, x, pc.color as Color).length === 0);
  });
  if (targets.length >= 2) {
    b.add("fork", `${key}.fork`, `${label} forks ${listWords(targets.map((x) => theRefEnemy(after, x, user)))}.`, { targets: targets }, [san]);
  } else {
    // What the moved piece attacks (enemy pieces, not pawns unless loose).
    const hits = enemyAttacked(after, m.to, enemy).filter((x) => {
      const pc = pieceAt(after, x);
      return pc && (pc.type !== "p" || isHanging(after, x));
    });
    if (hits.length > 0 && !after2.isCheckmate()) {
      b.add("move_attacks", `${key}.hits`, `After ${label} ${pieceRef(after, m.to, user)} attacks ${listWords(hits.map((x) => theRefEnemy(after, x, user)))}.`, { square: m.to }, [san]);
    }
  }
  // A pin the move makes (absolute, or to the queen when moving the pinned piece loses material: round 9 item E, run 8
  // #6 "pins your knight on d4 to your queen on d1" when moving the knight only allows a queen trade).
  const pin = pinsIn(after).find((x) => x.pinner === m.to && (x.absolute || (pieceAt(after, x.behind)?.type === "q" && relativePinCosts(after, x))));
  if (pin) b.add("pin_made", `${key}.pin`, `After ${label} ${theRef(after, pin.pinner, user)} pins ${pieceRef(after, pin.pinned, user)} to ${pieceRef(after, pin.behind, user)}.`, { pinner: pin.pinner, pinned: pin.pinned, behind: pin.behind }, [san]);
  // A discovered attack: a slider of the mover that now attacks an enemy piece worth 3 or more through the square left.
  const disc = discoveredBy(fen, after, m.from, m.to, m.color as Color);
  if (disc) b.add("discovered", `${key}.discovered`, `${label} uncovers an attack: ${theRef(after, disc.from, user)} now attacks ${theRefEnemy(after, disc.target, user)}.`, { from: disc.from, target: disc.target }, [san]);
}

function theRefEnemy(fen: string, sq: string, user: Color): string {
  const p = pieceAt(fen, sq);
  if (!p) return sq;
  return `${p.color === user ? "your" : "the"} ${PIECE[p.type]} on ${sq}`;
}

/** Enemy pieces (of `enemy`) the piece on `sq` attacks. */
function enemyAttacked(fen: string, sq: string, enemy: Color): string[] {
  const c = new Chess(fen);
  const me = pieceAt(fen, sq);
  if (!me) return [];
  const out: string[] = [];
  for (const row of c.board()) {
    for (const cell of row) {
      if (!cell || cell.color !== enemy || cell.type === "k") continue;
      if ((c.attackers(cell.square, me.color) as string[]).includes(sq)) out.push(cell.square);
    }
  }
  return out;
}

function discoveredBy(before: string, after: string, from: string, to: string, mover: Color): { from: string; target: string } | null {
  const enemy: Color = mover === "w" ? "b" : "w";
  const c = new Chess(after);
  for (const row of c.board()) {
    for (const cell of row) {
      if (!cell || cell.color !== enemy || (cell.type !== "k" && PIECE_VALUE[cell.type as PieceType] < 3)) continue;
      const now = (c.attackers(cell.square, mover) as string[]).filter((a) => a !== to);
      const was = attackersOf(before, cell.square, mover);
      const fresh = now.find((a) => !was.includes(a));
      if (fresh && onLine(fresh, from, cell.square)) return { from: fresh, target: cell.square };
    }
  }
  return null;
}

function onLine(a: string, b: string, c: string): boolean {
  const f = (s: string) => s.charCodeAt(0) - 97;
  const r = (s: string) => Number(s[1]) - 1;
  const [af, ar, bf, br, cf, cr] = [f(a), r(a), f(b), r(b), f(c), r(c)];
  const df = Math.sign(cf - af);
  const dr = Math.sign(cr - ar);
  if (!(cf - af === 0 || cr - ar === 0 || Math.abs(cf - af) === Math.abs(cr - ar))) return false;
  for (let x = af + df, y = ar + dr; x !== cf || y !== cr; x += df, y += dr) if (x === bf && y === br) return true;
  return false;
}

/** Claims of a stored engine line (or the game's own continuation): the line, each prefix's material, trades, a mate. */
function lineClaims(
  t: TurnCtx,
  fen: string,
  uciLine: readonly string[],
  opts: { key: string; kind: "best" | "reply" | "game" | "whatif"; eval: number | null; intro: (quoted: string) => string; by: Who; anchorLabel?: string; evalsAfter?: readonly (number | undefined)[] },
): void {
  const { b, user } = t;
  const sans = sanLine(fen, uciLine.slice(0, 12));
  if (sans.length === 0) return;
  // Round 9 item B (run 8 #23, #37: "the engine's line is 15.Bc4"): a single move is no line; the best move's own
  // claims say it.
  if (sans.length < 2 && (opts.kind === "best" || opts.kind === "reply") && !new Chess(fen).move(sans[0] as string).san.endsWith("#")) return;
  let steps = lineSteps(fen, sans, user, absPlyOf(fen));
  // A game continuation that stops right after a capture (the segment or the game ends there) is quoted up to the
  // move before it: a quote never stops after a capture another known line answers (V14).
  if (opts.kind === "game") while (steps.length > 1 && steps[steps.length - 1]!.captured) steps = steps.slice(0, -1);
  if (opts.kind === "game" && steps.length < 2) return;
  const start = materialBalance(fen, user);
  const full = quote(steps);
  const evalTail = opts.eval !== null && !isMateEval(opts.eval) && opts.kind !== "game" ? `, about ${evalNumber(opts.eval)}` : "";
  const last = steps[steps.length - 1]!;
  // The composer's atoms: the same moves from the same position are one quote, whichever claim quotes them.
  const epd = fen.split(" ").slice(0, 4).join(" ");
  const seq = (n: number) => `seq:${epd}:${steps.slice(0, n).map((x) => x.san).join(",")}`;
  // A line that ends in mate says so in the same sentence (no second sentence repeating the moves).
  const fullText = steps[steps.length - 1]!.mate ? `${opts.intro(full)}, which ends in checkmate.` : `${opts.intro(full)}${evalTail}.`;
  if (t.quotable && !t.quotable(fullText)) return;
  const lineClaim = b.add("line", `${opts.key}.line`, fullText, { kind: opts.kind, plies: steps.length, eval: opts.eval === null ? null : formatEval(opts.eval) }, steps.map((s) => s.san));
  if (lineClaim) lineClaim.facts = [seq(steps.length)];
  // Each move of the line in one clause (what it takes, attacks, defends, threatens): "move by move".
  if (opts.kind !== "game") moveNotes(t, fen, steps, opts.key);
  // The point of the line: its first gain of material (or the mate), at its own move.
  linePoint(t, fen, steps, opts.key, full);
  // Only kings and pawns left at the end of a line that took pieces off: a pawn ending.
  const endBoard = new Chess(fen);
  for (const st of steps) endBoard.move(st.san);
  // Round 10 (item 5, run 9 #4: "Why is 9.e5 so strong?" never said what the line gains): what the engine's line has
  // gained by its end for the side that starts it, when the board proves it: material won, the other king's lost right
  // to castle while it is still in the centre.
  if (opts.kind === "best" && steps.length >= 4 && !last.mate) {
    const mover = steps[0]!.color;
    const other: Color = mover === "w" ? "b" : "w";
    const nw = netWords(steps, user);
    const subj = mover === user ? "you" : "your opponent";
    const verb = (x: string) => (mover === user ? x.replace(/^wins\b/, "win").replace(/^gives up\b/, "give up") : x);
    const rights = (f: string) => (f.split(" ")[2] ?? "-").replace(other === "w" ? /[a-z]/g : /[A-Z]/g, "").replace("-", "");
    const kingSq = (endBoard.findPiece({ type: "k", color: other }) as string[])[0] ?? "";
    const stuck = rights(fen).length > 0 && rights(endBoard.fen()).length === 0 && /^[d-f]/.test(kingSq);
    const parts = [...(nw && nw.startsWith("wins") ? [`${subj} ${verb(nw)}`] : []), ...(stuck ? [`${mover === user ? "your opponent's" : "your"} king on ${kingSq} can no longer castle`] : [])];
    for (const k of [parts.length, 1]) {
      if (k === 0 || parts.length === 0) break;
      const text = `By the end of ${full}, ${listWords(parts.slice(0, k))}.`;
      if (t.passes && !t.passes(text)) continue;
      const gc = b.add("line_material", `${opts.key}.gain`, text, {}, steps.map((x) => x.san));
      if (gc) Object.assign(gc, { facts: [`${opts.key}.gain`], short: `By the end of that line, ${listWords(parts.slice(0, k))}.`, anchor: full });
      break;
    }
  }
  const left = endBoard.board().flat().filter((x) => x && x.type !== "k" && x.type !== "p").length;
  const startPieces = new Chess(fen).board().flat().filter((x) => x && x.type !== "k" && x.type !== "p").length;
  if (left === 0 && startPieces > 0) {
    const c = b.add("line_trade", `${opts.key}.pawn_ending`, `After ${full} it is a pawn ending.`, {}, steps.map((s) => s.san));
    if (c) Object.assign(c, { short: `At the end of that line it is a pawn ending.`, anchor: full });
  }
  if (last.mate) {
    // What covers the mating square (the mating piece's helpers): "your bishop on h6 covers g7".
    const beforeMate = new Chess(fen);
    for (const st of steps.slice(0, -1)) beforeMate.move(st.san);
    const mateMove = beforeMate.move(last.san);
    const helpers = guardsOf(mateMove.after, mateMove.to, mateMove.color as Color).filter((x) => x !== mateMove.to);
    if (helpers.length > 0) {
      b.add("line_mate", `${opts.key}.mate_support`, `In ${full}, ${listWords(helpers.map((h) => pieceRef(mateMove.after, h, user)))} ${helpers.length === 1 ? "covers" : "cover"} ${mateMove.to}.`, { square: mateMove.to }, steps.map((s) => s.san));
    }
    // (The line's own claim already says it ends in checkmate.)
  } else if (last.stalemate) {
    b.add("line_mate", `${opts.key}.stalemate`, `${full} ends in stalemate.`, {}, steps.map((s) => s.san));
  }
  // Material after each prefix that changes it, and the whole line. Once the line was quoted, a count refers back to it
  // ("In that line, after 11.Nxe5, material is level"); a count equal to the previous one of the line is not repeated.
  const changes = steps.some((s) => s.balance !== start);
  if (changes) {
    for (const cut of materialCuts(steps, start)) {
      const part = steps.slice(0, cut);
      const end = part[part.length - 1]!;
      // A quote that ends on a capture the other side can still answer is not a settled count (the stored line may
      // simply stop there): no material claim for it.
      if (end.captured && cut === steps.length && endAttacked(fen, part)) continue;
      const q = quote(part);
      // (Round 11: a promotion race is seen: no count in one side's favour where the other side, to move, can promote at
      // once; the material is said at the end of the line, after that reply.)
      {
        const ef = endFenOf(fen, part);
        const toMove = ef.split(" ")[1] as Color;
        const favoured: Color | null = end.balance > 0 ? user : end.balance < 0 ? (user === "w" ? "b" : "w") : null;
        if (toMove !== favoured && canPromote(ef)) continue;
      }
      const key = `${opts.key}.mat.${cut}`;
      // The balance at the end of the quote; when it disagrees with the engine's verdict on the line, the verdict too
      // ("three pawns' worth of material down, though the engine rates it +4.9 for White": run 5 Q8).
      // (A game continuation: the engine's verdict on the position at the end of the quote.)
      const ev = opts.kind === "game" ? (opts.evalsAfter?.[cut] ?? null) : opts.eval;
      const endFen = (() => {
        const c2 = new Chess(fen);
        for (const st of part) c2.move(st.san);
        return c2.fen();
      })();
      let tail = verdictTail(end.balance, ev, endFen, user);
      const lead = pick(key, [`Along ${q}`, `After ${q}`]);
      let text = `${lead} ${balanceWords(end.balance, key, endFen, user)}${tail}.`;
      if (tail.includes(": ") && t.passes && !t.passes(text)) {
        tail = tail.replace(/: .*$/, "");
        text = `${lead} ${balanceWords(end.balance, key, endFen, user)}${tail}.`;
      }
      // Round 9 item F (run 8 #12: "you come out a knight down" for a line that lost nothing, when the member was already a
      // piece down): from an unequal start the claim is the change the line causes ("gives up a knight"), not the balance.
      let change = false;
      if (start !== 0 && !part.some((x) => x.promotion)) {
        const nw = netWords(part, user);
        // (The engine's verdict and its reason stay with the count: run 5 Q8, "though the engine rates it +5.0".)
        const vt = nw ? verdictTail(end.balance, ev, endFen, user) : "";
        // (Round 11, judge run 10: "material stays as it was" is a mechanical ending: an even line says nothing but its
        // trades.)
        const alt = nw ? netSentence(q, nw, part, user, vt) : null;
        if (!alt || (t.passes && !t.passes(alt))) {
          const traded0 = tradedTypes(part, user);
          if (!alt && traded0.length > 0 && cut === steps.length) {
            const words = listWords(traded0.map((x) => PLURAL[x]));
            const tc = b.add("line_trade", `${opts.key}.trade`, `Along ${q} the ${words} are traded.`, { traded: traded0.map((x) => PIECE[x]) }, part.map((s) => s.san));
            if (tc) Object.assign(tc, { short: `In that line the ${words} are traded.`, anchor: full });
          }
          continue;
        }
        text = alt;
        change = true;
      }
      if (t.quotable && !t.quotable(text)) continue;
      const c = b.add("line_material", key, text, { plies: cut, balance: end.balance }, part.map((s) => s.san));
      // (A count equal to one the answer already gave for this line is not given again.)
      if (c && change) Object.assign(c, { facts: [`balance:${epd}:${opts.key}:${end.balance}`] });
      else if (c) Object.assign(c, { facts: [`balance:${epd}:${opts.key}:${end.balance}`], short: `In that line, after ${end.label}, ${balanceWords(end.balance, key, endFen, user)}${tail}.`, anchor: full });
      const traded = tradedTypes(part, user);
      if (traded.length > 0 && cut === steps.length) {
        const words = listWords(traded.map((x) => PLURAL[x]));
        const tc = b.add("line_trade", `${opts.key}.trade`, `Along ${q} the ${words} are traded.`, { traded: traded.map((x) => PIECE[x]) }, part.map((s) => s.san));
        if (tc) Object.assign(tc, { short: `In that line the ${words} are traded.`, anchor: full });
      }
    }
  }
}

/** One clause per thing a move does: takes X, promotes, gives check, attacks Y, defends Z, threatens to promote. */
export function moveClauses(fen: string, m: Move, user: Color): string[] {
  const out: string[] = [];
  const enemy: Color = m.color === "w" ? "b" : "w";
  const own = (c: Color) => (c === user ? "your" : "your opponent's");
  if (m.captured) {
    const sq = m.flags.includes("e") ? `${m.to[0]}${m.from[1]}` : m.to;
    // Round 9 item F (run 8 #35: 14…Qxg3 "takes your knight on g3" and not why it could): a capture whose victim's
    // only defenders are pinned says so.
    const direct = attackersOf(fen, sq, enemy);
    const real = guardsOf(fen, sq, enemy);
    const pinnedDef = direct.filter((d) => !real.includes(d));
    const tail = real.length === 0 && pinnedDef.length === 1 ? `, whose only defender, ${pieceRef(fen, pinnedDef[0]!, user)}, is pinned` : "";
    out.push(`takes ${own(enemy)} ${PIECE[m.captured as PieceType]} on ${sq}${tail}`);
  }
  if (m.promotion) out.push(`promotes the pawn to a ${PIECE[m.promotion as PieceType]}`);
  const after = new Chess(m.after);
  if (after.isCheckmate()) {
    out.push("is checkmate");
    return out;
  }
  if (after.inCheck()) out.push("gives check");
  // What the moved piece newly attacks: enemy pieces worth 3 or more, or loose ones.
  const before = fen;
  const hits = enemyAttacked(m.after, m.to, enemy).filter((x) => {
    const pc = pieceAt(m.after, x);
    if (!pc) return false;
    const was = attackersOf(before, x, m.color as Color).includes(m.from);
    return !was && (pc.type !== "p" || guardsOf(m.after, x, enemy).length === 0);
  });
  if (hits.length > 0) out.push(`${SUBJECT_MARK}attacks ${listWords(hits.slice(0, 3).map((x) => theRefEnemy(m.after, x, user)))}`);
  // A pawn that reaches the seventh rank with a promotion square it could take or step onto next.
  if (m.piece === "p" && !m.promotion && (m.color === "w" ? m.to[1] === "7" : m.to[1] === "2")) {
    const parts = m.after.split(" ");
    parts[1] = m.color;
    parts[3] = "-";
    try {
      const next = new Chess(parts.join(" "));
      if (next.moves({ square: m.to as Square, verbose: true }).some((x) => !!x.promotion)) out.push(`${SUBJECT_MARK}threatens to promote`);
    } catch {
      // not a position chess.js accepts with the side flipped (a check): no promotion threat said
    }
  }
  // Own pieces that hung before the move and are guarded after it.
  const saved = attackedOf(before, m.color as Color).filter((x) => x !== m.from && guardsOf(before, x, m.color as Color).length === 0 && guardsOf(m.after, x, m.color as Color).includes(m.to));
  if (saved.length > 0) out.push(`${SUBJECT_MARK}defends ${listWords(saved.slice(0, 2).map((x) => pieceRef(m.after, x, user)))}`);
  out.push(...positionalClauses(fen, m, user, saved));
  // Round 9 (blind scoring, run 8 #8: the plan's 15.Nxe6 never said it uncovers the queen on d1 against the queen on d6).
  const disc = discoveredBy(fen, m.after, m.from, m.to, m.color as Color);
  if (disc) out.push(`uncovers an attack: ${theRef(m.after, disc.from, user)} now attacks ${theRefEnemy(m.after, disc.target, user)}`);
  return out;
}

/**
 * Round 9 item C (run 8 #3: "11.a4 pushes the pawn to a4", #34: 14.Be3 "attacks the bishop on a7" and nothing about
 * the pin it blocks): what a move does that the board proves, beyond captures, checks and attacks. Each is true by
 * construction from chess.js and the pin/defence helpers:
 *   - blocks a pin of one of its own pieces (the moved piece lands between pinner and pinned), and what the freed piece
 *     then defends ("blocks the pin on f2, so your pawn on f2 defends your knight on g3 again");
 *   - removes the only defender of an enemy piece that the mover attacks (capture);
 *   - makes a pawn passed (no enemy pawn ahead of it on its file or the next ones);
 *   - gives a castled king an escape square (a pawn in front of it moves and the square is not attacked);
 *   - connects the rooks (two rooks on the home rank with nothing between them, not so before).
 */
function positionalClauses(fen: string, m: Move, user: Color, saved: readonly string[]): string[] {
  const out: string[] = [];
  const me = m.color as Color;
  const enemy: Color = me === "w" ? "b" : "w";
  const own = me === user ? "your" : "your opponent's";
  // Blocks a pin.
  for (const pin of pinsIn(fen)) {
    const pinned = pieceAt(fen, pin.pinned);
    if (!pinned || pinned.color !== me || !onLine(pin.pinner, m.to, pin.pinned)) continue;
    if (pinsIn(m.after).some((x) => x.pinner === pin.pinner && x.pinned === pin.pinned)) continue;
    const freed = attackedOf(fen, me).filter((x) => x !== m.from && !saved.includes(x) && guardsOf(m.after, x, me).includes(pin.pinned) && !guardsOf(fen, x, me).includes(pin.pinned));
    out.push(freed.length > 0 ? `blocks the pin on ${pin.pinned}, so ${pieceRef(m.after, pin.pinned, user)} defends ${pieceRef(m.after, freed[0]!, user)} again` : `blocks the pin on ${pin.pinned}`);
    break;
  }
  // Removes the only defender of an enemy piece the mover attacks.
  // (Round 10, item 5, run 9 #4: "10.Bxe7+ … removes the only defender of your opponent's queen on d8" when the queen
  // takes back at once: only while the capturing piece cannot be taken back, so the piece left alone can be won.)
  if (m.captured && attackersOf(m.after, m.to, enemy).length === 0) {
    for (const x of attackedOf(m.after, enemy)) {
      if (x === m.to) continue;
      const pc = pieceAt(m.after, x);
      if (!pc || pc.type === "p" || pc.type === "k") continue;
      if (guardsOf(fen, x, enemy).length === 1 && guardsOf(fen, x, enemy)[0] === m.to && guardsOf(m.after, x, enemy).length === 0) {
        out.push(`removes the only defender of ${pieceRef(m.after, x, user)}`);
        break;
      }
    }
  }
  // A pawn made passed.
  if (m.piece === "p" || m.captured === "p") {
    for (const sq of passedPawns(m.after, me)) {
      if (passedPawns(fen, me).includes(sq === m.to ? m.from : sq)) continue;
      out.push(`makes ${pieceRef(m.after, sq, user)} a passed pawn`);
      break;
    }
  }
  // An escape square for a castled king.
  if (m.piece === "p" && !m.captured) {
    const king = (new Chess(m.after).findPiece({ type: "k", color: me }) as string[])[0];
    const home = me === "w" ? "1" : "8";
    const second = me === "w" ? "2" : "7";
    const oneStep = Math.abs(Number(m.to[1]) - Number(m.from[1])) === 1;
    if (oneStep && king && king[1] === home && ["a", "b", "c", "g", "h"].includes(king[0] as string) && m.from[1] === second && Math.abs(m.from.charCodeAt(0) - king.charCodeAt(0)) <= 1) {
      if (!pieceAt(m.after, m.from) && attackersOf(m.after, m.from, enemy).length === 0) out.push(`gives ${own} king an escape square on ${m.from}`);
    }
  }
  // Connects the rooks.
  if (m.piece !== "r" && m.piece !== "p") {
    const linked = (f: string) => {
      const rooks = (new Chess(f).findPiece({ type: "r", color: me }) as string[]).filter((r) => r[1] === (me === "w" ? "1" : "8"));
      if (rooks.length !== 2) return false;
      const [a, b2] = rooks.map((r) => r.charCodeAt(0)).sort((x, y) => x - y) as [number, number];
      for (let f2 = a + 1; f2 < b2; f2++) if (pieceAt(f, `${String.fromCharCode(f2)}${me === "w" ? "1" : "8"}`)) return false;
      return true;
    };
    if (!linked(fen) && linked(m.after)) out.push(`connects ${own} rooks`);
  }
  return out;
}

/** The squares of `color`'s passed pawns (no enemy pawn ahead on the same or a neighbouring file). */
function passedPawns(fen: string, color: Color): string[] {
  const c = new Chess(fen);
  const enemyPawns = c.findPiece({ type: "p", color: color === "w" ? "b" : "w" }) as string[];
  return (c.findPiece({ type: "p", color }) as string[]).filter((sq) => {
    const f = sq.charCodeAt(0);
    const r = Number(sq[1]);
    return !enemyPawns.some((e) => Math.abs(e.charCodeAt(0) - f) <= 1 && (color === "w" ? Number(e[1]) > r : Number(e[1]) < r));
  });
}

/** The first of `build(clauses)` over shrinking clause sets that passes (`passes` absent: the full set). */
function passingText(t: TurnCtx, clauses: readonly string[], build: (c: readonly string[]) => string): string | null {
  let kept = [...clauses];
  for (;;) {
    const text = build(kept);
    if (!t.passes || t.passes(text)) return text;
    const drop = kept.findIndex((x) => /threatens|attacks|defends/.test(x));
    if (drop < 0) return null;
    kept = kept.filter((_, k) => k !== drop);
  }
}

/** Clauses that need the moved piece named as their subject once something else came first. */
const SUBJECT_MARK = "\u0000";

/**
 * "19.Rxf5 takes your opponent's bishop on f5; after it your rook on f5 attacks the knight on f6": what a move does,
 * as the verifier reads it (an attack said after a capture names the moved piece, else it is read of the captured one).
 */
export function describeMove(label: string, clauses: readonly string[], m: Move, user: Color, rel = false): string {
  const plain = clauses.filter((c) => !c.startsWith(SUBJECT_MARK));
  const marked = clauses.filter((c) => c.startsWith(SUBJECT_MARK)).map((c) => c.slice(1));
  const verb = rel ? "which " : "";
  if (plain.length === 0) return `${label}${rel ? ", which" : ""} ${listWords(marked)}`.replace(/\s+/g, " ");
  const head = `${label}${rel ? "," : ""} ${verb}${listWords(plain)}`;
  if (marked.length === 0) return head;
  return `${head}; after it ${pieceRef(m.after, m.to, user)} ${listWords(marked)}`;
}

/** A quiet move in plain words: castles, develops a piece, pushes a pawn, moves a piece (always true). */
function quietClause(before: string, m: Move): string {
  if (m.flags.includes("k")) return "castles kingside";
  if (m.flags.includes("q")) return "castles queenside";
  if (m.piece === "p") return `pushes the pawn to ${m.to}`;
  const home = m.color === "w" ? "1" : "8";
  if ((m.piece === "n" || m.piece === "b") && m.from[1] === home) return `develops the ${PIECE[m.piece as PieceType]} to ${m.to}`;
  void before;
  return `moves the ${PIECE[m.piece as PieceType]} to ${m.to}`;
}

/** "Move by move": each move of a line in one sentence, quiet moves too. */
function moveNotes(t: TurnCtx, fen: string, steps: readonly LineStep[], key: string): void {
  const { b, user } = t;
  const c = new Chess(fen);
  const prevNotes: string[] = [];
  let skip = -1;
  steps.slice(0, 12).forEach((st, i) => {
    const before = c.fen();
    let m: Move;
    try {
      m = c.move(st.san);
    } catch {
      return;
    }
    if (i === skip) return;
    // Round 9 (blind scoring: "notes that are just captures and recaptures"): an even trade on one square is one note,
    // "Then 14…Bxe3 15.Rxe3 trades the bishops", not two.
    const nx = steps[i + 1];
    if (st.captured && nx?.captured && nx.to === st.to && st.captured === nx.captured && st.captured !== "p" && !st.check && !nx.check) {
      const plural = PLURAL[st.captured];
      let e2 = i + 2;
      while (e2 < steps.length && steps[e2 - 1]!.captured) e2++;
      const full2 = `In ${quote(steps.slice(0, e2))}, ${st.label} ${nx.label} trades the ${plural}.`;
      if (!t.passes || t.passes(full2)) {
        const note = b.add("move_note", `${key}.note.${i}`, full2, { index: i, line: key }, steps.slice(0, e2).map((x) => x.san));
        const uci = `${m.from}${m.to}${m.promotion ?? ""}`;
        if (note) Object.assign(note, { facts: [doesAtom(before, uci), doesAtom(before, uci, true)], short: `${i === 0 ? "" : "Then "}${st.label} ${nx.label} trades the ${plural}.`.replace(/^./, (x) => x.toUpperCase()), anchor: `seq:${key}:${i}`, ply: i });
        skip = i + 1;
        return;
      }
    }
    let clauses = moveClauses(before, m, user);
    // A piece the next move of the line simply takes does not get to attack anything (run 5 Q12: "22.Qxe6 … attacks
    // the bishop on c8 and the knight on g8" when 22…Bxe6 takes the queen): only what the move itself did.
    const next = steps[i + 1];
    if (next?.captured) {
      try {
        const nm = new Chess(m.after).move(next.san);
        if (nm.to === m.to) clauses = clauses.filter((x) => !x.startsWith(SUBJECT_MARK));
      } catch {
        // keep the clauses
      }
    }
    // Round 9 item C (run 8 #3: "11.a4 pushes the pawn to a4", "13…Kf7 moves the king to f7"): a move with nothing the
    // board proves gets no note (a note with no reason is noise); castling and developing a piece are reasons.
    if (clauses.length === 0) {
      const q = quietClause(before, m);
      // (Round 11, calibration and judge run 10: "develops the knight to e7" is a mechanical note: only castling stays.)
      if (!/^castles\b/.test(q)) return;
      clauses = [q];
    }
    // (A check and nothing else is no reason either: run 8's review "32…Rh1+ gives check".)
    if (clauses.length === 1 && clauses[0] === "gives check") return;
    // The quote ends where the line goes quiet (never right before a take-back: V14); a clause the verifier cannot
    // stand behind is left out (the note is then shorter, never wrong).
    let e = i + 1;
    while (e < steps.length && steps[e - 1]!.captured) e++;
    let kept = [...clauses];
    let full = "";
    let said = "";
    for (;;) {
      said = describeMove(st.label, kept, m, user);
      full = i === 0 && e === 1 ? `${said}.` : `In ${quote(steps.slice(0, e))}, ${said}.`;
      if (!t.passes || t.passes(full)) break;
      const drop = kept.findIndex((x) => /threatens|attacks|defends/.test(x));
      if (drop < 0) return;
      kept = kept.filter((_, k) => k !== drop);
      if (kept.length === 0) return;
    }
    const text = i === 0 ? `${said}.` : `Then ${said}.`;
    const note = b.add("move_note", `${key}.note.${i}`, full, { index: i, line: key }, steps.slice(0, e).map((x) => x.san));
    const uci = `${m.from}${m.to}${m.promotion ?? ""}`;
    // Short ("Then 23.Nxe5 takes …") only right after the line or the note before it; the first note right after the line.
    // "Then …" once the line was said and no later move of it was (round 8: the plan's own moves 0, 2, 4).
    if (note) Object.assign(note, { facts: [doesAtom(before, uci), doesAtom(before, uci, true)], short: text, anchor: `seq:${key}:${i}`, ply: i });
    if (note) prevNotes.push(note.key);

  });
}

/**
 * The game move that led to `fen` when it was a capture (a position of the game only): its mover, the square it took
 * on and the position before it. A move of a line from `fen` that takes on that square is a recapture.
 */
function gameCaptureInto(t: Pick<TurnCtx, "input">, fen: string): { color: Color; to: string; fenBefore: string } | null {
  if (!t.input || !Array.isArray(t.input.moves)) return null;
  try {
    const r = replayOf(t.input);
    const epd = fen.split(" ").slice(0, 4).join(" ");
    const k = r.fens.findIndex((f) => f.split(" ").slice(0, 4).join(" ") === epd);
    if (k <= 0) return null;
    const u = r.uci[k - 1] as string;
    const m = new Chess(r.fens[k - 1] as string).move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
    return m.captured ? { color: m.color as Color, to: m.to, fenBefore: r.fens[k - 1] as string } : null;
  } catch {
    return null;
  }
}

/**
 * The point of a line: its first move after which the line's first mover is ahead in material for good, or the mate.
 * Round 9 clean-up (item 7): "ahead" is net of the game's last exchange: when the line starts right after the opponent
 * took something, taking it back only restores the balance before that capture, so a plain recapture is never the point.
 */
function linePoint(t: TurnCtx, fen: string, steps: readonly LineStep[], key: string, full: string): void {
  const { b, user } = t;
  if (steps.length < 2) return;
  const mover = steps[0]!.color;
  const sign = mover === user ? 1 : -1;
  const into = gameCaptureInto(t, fen);
  const startBal = sign * materialBalance(fen, user);
  const balAt = (k: number) => (k < 0 ? startBal : sign * steps[k]!.balance);
  const c = new Chess(fen);
  for (let i = 0; i < steps.length; i++) {
    const before = c.fen();
    const m = c.move(steps[i]!.san);
    if (steps[i]!.mate) return; // the line's own claim says "which ends in checkmate"
    if (m.color !== mover || !m.captured) continue;
    // Round 9 clean-up (item 7): the point wins material NET. A plain recapture (on the square the line's previous move,
    // or the game's last move, has just taken on) only restores the balance before that capture, so its gain is
    // counted from there; any other capture from the balance just before it (a trade given straight back is no gain).
    const recapturesLine = i > 0 && steps[i - 1]!.captured !== null && steps[i - 1]!.to === m.to;
    const recapturesGame = !recapturesLine && into !== null && into.color !== mover && into.to === m.to && steps.slice(0, i).every((x) => x.to !== m.to);
    const base = recapturesLine ? balAt(i - 2) : recapturesGame ? sign * materialBalance(into!.fenBefore, user) : balAt(i - 1);
    // Ahead for good: no later position of the line falls back to the start balance or to that base.
    const later = steps.slice(i).map((x) => sign * x.balance);
    if (later.every((v) => v > Math.max(startBal, base))) {
      // (Won by the line's first move: its first note says that; no separate "point".)
      if (i === 0) return;
      const clauses = moveClauses(before, m, user).filter((x) => x.startsWith("takes") || x.startsWith("promotes"));
      const text = `The point of ${full.split(" ")[0]} is ${steps[i]!.label}, which ${listWords(clauses)}.`;
      if (t.quotable && !t.quotable(text)) return;
      // (The quote runs on while the next move takes back: it never stops before a recapture, V14.)
      let e = i + 1;
      while (e < steps.length && steps[e - 1]!.captured) e++;
      const pt = `In ${quote(steps.slice(0, e))}, the point is ${steps[i]!.label}, which ${listWords(clauses)}.`;
      if (t.passes && !t.passes(pt)) return;
      const pc = b.add("line_point", `${key}.point`, pt, { index: i }, steps.slice(0, e).map((x) => x.san));
      // (The same facts as that move's note: whichever is said first, the other is not said again.)
      const pu = `${m.from}${m.to}${m.promotion ?? ""}`;
      if (pc) Object.assign(pc, { facts: [doesAtom(before, pu), doesAtom(before, pu, true)], short: `The point of that line is ${steps[i]!.label}, which ${listWords(clauses)}.`, anchor: full });
      return;
    }
  }
}

/** Attackers and real defenders of the pieces in play. */
function squareClaims(t: TurnCtx, positions: readonly { where: string; label: string | null; fen: string; squares: string[]; tookOn?: string | null; goodMove?: boolean }[]): void {
  const { b, user } = t;
  let count = 0;
  for (const pos of positions) {
    for (const sq of [...new Set(pos.squares)]) {
      if (count >= 12) return;
      const pc = pieceAt(pos.fen, sq);
      if (!pc || pc.type === "k") continue;
      const enemy: Color = pc.color === "w" ? "b" : "w";
      const attackers = attackersOf(pos.fen, sq, enemy);
      const guards = guardsOf(pos.fen, sq, pc.color);
      const direct = attackersOf(pos.fen, sq, pc.color);
      const pinned = direct.filter((d) => !guards.includes(d));
      const lead = pos.label ? `After ${pos.label}, ` : "";
      const subject = pieceRef(pos.fen, sq, user);
      const key = `sq.${pos.where}.${sq}`;
      let text: string;
      if (attackers.length === 0) {
        if (guards.length === 0 && pinned.length === 0) continue;
        text = `${lead}${subject} is defended by ${listWords(guards.map((d) => theRef(pos.fen, d, user)))} and is not attacked`;
        if (guards.length === 0) continue;
      } else {
        const by = listWords(attackers.map((a) => theRef(pos.fen, a, user)));
        if (guards.length > 0) text = `${lead}${subject} is attacked by ${by} and defended by ${listWords(guards.map((d) => theRef(pos.fen, d, user)))}`;
        else if (pinned.length > 0) text = `${lead}${subject} is attacked by ${by} and has no defender that can take back: its only defender, ${theRef(pos.fen, pinned[0]!, user)}, is pinned`;
        else text = `${lead}${subject} is attacked by ${by} and has no defenders`;
      }
      const at = `${sq}@${pos.where}`;
      const ad = b.add("attack_defence", key, text, { square: sq, attackers: attackers, defenders: guards, pinnedDefenders: pinned, where: pos.where });
      // "Attacked by X with no defenders" already says it hangs: a later "is hanging" adds nothing (run 5 Q4/Q5).
      if (ad) ad.facts = attackers.length > 0 ? (guards.length === 0 ? [`attack:${at}`, `hang:${at}`] : [`attack:${at}`, `guard:${at}`]) : [`guard:${at}`];
      count++;
      // "Hanging" only for a piece that is attacked and has NO real defender, so taking it wins it outright (run 5: a
      // defended queen attacked by a knight was called "hanging"; it is attacked, not hanging). Not after the engine's
      // own move, a good move, or for the piece that has just captured (the exchange is still on).
      if (attackers.length > 0 && guards.length === 0 && isHanging(pos.fen, sq) && !pos.where.startsWith("best") && !pos.goodMove && pos.tookOn !== sq) {
        const h = b.add("hanging", `${key}.hanging`, `${lead}${subject} is hanging.`, { square: sq, where: pos.where });
        // ("is hanging" says attacked and undefended: live r8g said it, then "15…Na7 left your pawn on a5 hanging: …".)
        if (h) h.facts = [`hang:${at}`, `attack:${at}`];
      }
    }
  }
}

/**
 * A relative pin (to a piece that is not the king) is real only when moving the pinned piece would lose material:
 * the piece behind is worth more than the pinner, or nothing else defends it. "Pins your knight to your queen" when
 * moving the knight only allows an even queen trade is not said (round 8 run 6 #4; round 9 item E, run 8 #6).
 */
function relativePinCosts(fen: string, x: { pinner: string; pinned: string; behind: string }): boolean {
  const pinner = pieceAt(fen, x.pinner);
  const behind = pieceAt(fen, x.behind);
  if (!pinner || !behind) return false;
  const guarded = guardsOf(fen, x.behind, behind.color as Color).some((g) => g !== x.pinned);
  return !(guarded && PIECE_VALUE[behind.type as PieceType] <= PIECE_VALUE[pinner.type as PieceType]);
}

/** Pins in the positions in play (absolute, or to the queen). */
function pinClaims(t: TurnCtx, positions: readonly { where: string; label: string | null; fen: string }[]): void {
  const { b, user } = t;
  for (const pos of positions) {
    for (const x of pinsIn(pos.fen)) {
      if (!(x.absolute || pieceAt(pos.fen, x.behind)?.type === "q")) continue;
      // Round 8 (run 6 #4/#5: "pins your knight on d4 to your queen on d1" where moving the knight only allows a queen
      // trade): a relative pin is said only when moving the pinned piece loses material.
      if (!x.absolute && !relativePinCosts(pos.fen, x)) continue;
      const lead = pos.label ? `After ${pos.label}, ` : "";
      b.add("pin", `pin.${pos.where}.${x.pinner}.${x.pinned}`, `${lead}${pieceRef(pos.fen, x.pinner, user, false).replace(/^your opponent's/, "the")} pins ${pieceRef(pos.fen, x.pinned, user)} to ${pieceRef(pos.fen, x.behind, user)}.`, {
        pinner: x.pinner,
        pinned: x.pinned,
        behind: x.behind,
        where: pos.where,
      });
    }
  }
}

/** The asked position itself: who is to move, the eval, check and the replies to it, mate or stalemate, castling. */
function positionClaims(t: TurnCtx): void {
  const { b, user, fen, input, ply } = t;
  const c = new Chess(fen);
  const stm = c.turn() as Color;
  const lead = ply > 0 ? `After ${t.plyText(ply - 1)}, ` : "";
  if (!c.isGameOver()) b.add("side_to_move", "pos.turn", `${lead}it is ${stm === user ? "your" : "your opponent's"} move.`, { side: stm === user ? "you" : "your opponent" });
  const e = input.evals[ply];
  if (e !== undefined && !c.isCheckmate()) {
    const mate = mateWords(e, user, false);
    b.add("position_eval", "pos.eval", mate ? `${lead}${mate}.` : bandSafe(e) ? `${lead}${evalPhrase(e, user)}: the engine rates it ${evalNumber(e)}.` : `${lead}the engine rates it ${evalNumber(e)}.`, { eval: formatEval(e), band: evalBand(e, user) });
  }
  const bal = materialBalance(fen, user);
  {
    const base = bal === 0 ? `${lead}material is level` : `${lead}you are ${pawnsWorth(bal, fen, user)} ${bal > 0 ? "up" : "down"}`;
    const tail = verdictTail(bal, input.evals[ply] ?? null, fen, user);
    let text = `${base}${tail}.`;
    if (tail && t.passes && !t.passes(text)) text = `${base}${verdictTail(bal, input.evals[ply] ?? null, fen, user).replace(/: .*$/, "")}.`;
    b.add("material", "pos.material", text, { balance: bal });
  }
  const best = sanLine(fen, linePv(input, ply).slice(0, 1))[0];
  if (best) {
    const label = `${moveLabel(ply, input.startPly)}${best}`;
    // The best move with what it does ("Your best move here is 22.d7, which attacks the bishop on c8 and threatens to
    // promote": run 5 Q32 never got to the promotion); the plan claim says the same as a plan (one of the two is said).
    let clauses: string[] = [];
    let pm: Move | null = null;
    try {
      pm = new Chess(fen).move(best);
      clauses = moveClauses(fen, pm, user);
    } catch {
      // no clauses
    }
    const whoBest = stm === user ? "Your best move here is" : "Your opponent's best move here is";
    const bestText = (pm && clauses.length > 0 ? passingText(t, clauses, (cl) => `${whoBest} ${cl.length ? describeMove(label, cl, pm as Move, user, true) : label}.`) : null) ?? `${whoBest} ${label}.`;
    const pb = b.add("engine_choice", "pos.best", bestText, { best: label, side: stm === user ? "you" : "your opponent" }, [best]);
    const said = bestText !== `${whoBest} ${label}.`;
    const bu = pm ? `${pm.from}${pm.to}${pm.promotion ?? ""}` : "";
    // (When the game's move here was that move, its grade says the same: "Your 22.d7 was the best move" after it is a
    // repeat, live run r7l.)
    const playedHere = linePv(input, ply)[0] !== undefined && replayOf(input).uci[ply] === bu && judgementName(input.judgements[ply] ?? 0) === "BEST";
    const gradeAtom = playedHere ? [`grade:${ply}`, `played:${ply}`] : [];
    if (pb) Object.assign(pb, { facts: said ? [`engine:${ply}`, doesAtom(fen, bu), doesAtom(fen, bu, true), ...gradeAtom] : [`engine:${ply}`, ...gradeAtom], facet: `engine:${ply}`, ply });
    if (pm && clauses.length > 0) {
      const who2 = stm === user ? "Your" : "Your opponent's";
      const text = passingText(t, clauses, (cl) => `${who2} plan here starts with ${cl.length ? describeMove(label, cl, pm as Move, user, true) : label}.`);
      const pc = text ? b.add("plan", "plan.position", text, { best: label }, [best]) : null;
      if (pc) Object.assign(pc, { facts: [`engine:${ply}`, doesAtom(fen, bu), doesAtom(fen, bu, true)], facet: `engine:${ply}`, ply });
    }
  }
  // The member's pieces with no defender at all (run 5 Q33 missed the undefended bishop on c4).
  const loose: string[] = [];
  for (const row of c.board()) for (const cell of row) if (cell && cell.color === user && cell.type !== "k" && guardsOf(fen, cell.square, user).length === 0) loose.push(cell.square);
  if (loose.length > 0) {
    const listText = listWords(loose.slice(0, 8).map((sq) => pieceRef(fen, sq, user)));
    const uc = b.add("attack_defence", "pos.undefended", loose.length === 1 ? `${lead}your only piece with no defenders is ${listText.replace(/^your /, "your ")}.` : `${lead}your pieces with no defenders are ${listText}.`, { squares: loose });
    if (uc) uc.facts = ["undefended:now"];
  } else {
    // Round 11 (judge run 10: "Which of my pieces are undefended right now?" got the previous answer's first sentence;
    // the true answer was none): "none" is an answer too.
    const uc = b.add("attack_defence", "pos.undefended", `${lead}you have no piece without a defender: every one of your pieces has at least one.`, { squares: [] });
    if (uc) uc.facts = ["undefended:now"];
  }
  if (c.isCheckmate()) b.add("position_end", "pos.mate", `${lead}it is checkmate.`, {});
  else if (c.isStalemate()) b.add("position_end", "pos.stalemate", `${lead}it is stalemate.`, {});
  else if (c.inCheck()) {
    const king = (c.findPiece({ type: "k", color: stm }) as string[])[0]!;
    const by = attackersOf(fen, king, stm === "w" ? "b" : "w");
    const whoIs = stm === user ? "you are" : "your opponent is";
    b.add("check", "pos.check", `${lead}${whoIs} in check from ${listWords(by.map((s) => theRef(fen, s, user)))}.`, { checkers: by });
    const replies = c.moves();
    const numbered = replies.map((s) => `${moveLabel(ply, input.startPly)}${s}`);
    if (replies.length <= 8) {
      for (const m of c.moves({ verbose: true })) b.lines.push({ fen, uci: [`${m.from}${m.to}${m.promotion ?? ""}`] });
      b.add("check_replies", "pos.check_replies", replies.length === 1 ? `The only legal reply to the check is ${numbered[0]}.` : `The legal replies to the check are ${listWords(numbered, "and")}.`, { replies }, replies);
    }
  }
  // Castling rights of the side to move (only when the question is about castling).
  if (/\bcastl/i.test(t.question)) {
    const rights = fen.split(" ")[2] ?? "-";
    const mine = stm === "w" ? rights.replace(/[a-z]/g, "") : rights.replace(/[A-Z]/g, "");
    const legal = c.moves().filter((s) => s.startsWith("O-O"));
    for (const m of c.moves({ verbose: true }).filter((x) => x.san.startsWith("O-O"))) b.lines.push({ fen, uci: [`${m.from}${m.to}`] });
    const side = stm === user ? "you" : "your opponent";
    const can = mine.length === 0 ? `${side === "you" ? "you have" : "your opponent has"} no castling rights left` : legal.length > 0 ? `${side} can castle now (${listWords(legal.map((s) => `${moveLabel(ply, input.startPly)}${s}`), "or")})` : `${side} still ${side === "you" ? "have" : "has"} castling rights but cannot castle right now`;
    b.add("castling", "pos.castling", `${lead}${can}.`, { rights: mine || "-" }, legal);
  }
}

/** What the side NOT to move threatens (null move: captures that win material, a mate in one). */
function threatClaims(t: TurnCtx): void {
  const { b, user, fen } = t;
  const c = new Chess(fen);
  if (c.inCheck() || c.isGameOver()) return;
  const stm = c.turn() as Color;
  const other: Color = stm === "w" ? "b" : "w";
  const parts = fen.split(" ");
  parts[1] = other;
  parts[3] = "-";
  let flipped: Chess;
  try {
    flipped = new Chess(parts.join(" "));
  } catch {
    return;
  }
  const flippedFen = flipped.fen();
  const owner = other === user ? "you" : "your opponent";
  // Grouped by the piece attacked: "the rook on b8 and the queen on c6 attack your pawn on b7". Only pieces whose
  // capture wins material by static exchange, and "has no defenders" only when nothing defends it.
  const byVictim = new Map<string, { from: string[]; san: string }>();
  for (const m of flipped.moves({ verbose: true })) {
    if (!m.captured) continue;
    const probe = new Chess(flippedFen);
    probe.move(m.san);
    if (probe.isCheckmate()) continue;
    const gain = exchangeGainFast(flippedFen, `${m.from}${m.to}${m.promotion ?? ""}`);
    if (gain === null || gain <= 0) continue;
    const v = byVictim.get(m.to) ?? { from: [], san: m.san };
    if (!v.from.includes(m.from)) v.from.push(m.from);
    byVictim.set(m.to, v);
  }
  // Victims of exactly the same attackers are said together ("Your opponent's queen on c6 attacks your pawn on e4 and
  // your pawn on c2": the r7 lint saw the same attacker said once per victim).
  const victims = [...byVictim.entries()].slice(0, 4);
  const bySet = new Map<string, { from: string[]; to: string[] }>();
  for (const [to, v] of victims) {
    const k = [...v.from].sort().join(",");
    const g = bySet.get(k) ?? { from: v.from, to: [] };
    g.to.push(to);
    bySet.set(k, g);
  }
  // Round 8 (run 6 #5: an attack on a defended knight given as "the threat", three times): no winning capture is said
  // as such, and attacks on defended pieces are "pressure", once each.
  if (owner === "your opponent") {
    const noneText = "Your opponent has no capture that wins material right now.";
    if (bySet.size === 0 && (!t.passes || t.passes(noneText))) {
      const none = b.add("threat", "threat.none", noneText, { by: owner });
      if (none) none.facts = ["threat.none"];
    }
    let pressure = 0;
    for (const m of flipped.moves({ verbose: true })) {
      // (Pieces only: a defended pawn under attack is not worth a sentence.)
      if (!m.captured || m.captured === "p" || byVictim.has(m.to) || pressure >= 3) continue;
      const guards = guardsOf(fen, m.to, stm);
      if (guards.length === 0) continue;
      const atk = attackersOf(fen, m.to, stm === "w" ? "b" : "w");
      const text = `${listWords(atk.map((f, i) => (i === 0 ? pieceRef(fen, f, user) : theRef(fen, f, user))))} ${atk.length === 1 ? "attacks" : "attack"} ${pieceRef(fen, m.to, user)}, which is defended by ${listWords(guards.map((x) => pieceRef(fen, x, user)))}.`;
      if (t.passes && !t.passes(text)) continue;
      const c = b.add("pressure", `pressure.${m.to}`, text, { square: m.to });
      if (c) {
        c.facts = [`attack:${m.to}@now`, `guard:${m.to}@now`];
        pressure++;
      }
    }
  }
  for (const g of bySet.values()) {
    const attackers = listWords(g.from.map((f, i) => (i === 0 ? pieceRef(fen, f, user) : theRef(fen, f, user))));
    const verb = g.from.length === 1 ? "attacks" : "attack";
    if (g.to.length > 1) {
      const c = b.add("threat", `threat.${g.to.join(".")}`, `${attackers} ${verb} ${listWords(g.to.map((x) => pieceRef(fen, x, user)))}.`, { by: owner, attackers: g.from, victims: g.to });
      if (c) c.facts = g.to.map((x) => `attack:${x}@now`);
      continue;
    }
    const to = g.to[0] as string;
    const victim = pieceRef(fen, to, user);
    const loose = guardsOf(fen, to, stm).length === 0 && attackersOf(fen, to, stm).length === 0;
    // Its defenders too (run 5 Q5 said the threat, then the attackers and defenders, four times over).
    const guards = guardsOf(fen, to, stm);
    const tail = loose ? `, and ${victim} has no defenders` : guards.length > 0 && guards.length === attackersOf(fen, to, stm).length ? `, which is defended by ${listWords(guards.map((x) => pieceRef(fen, x, user)))}` : "";
    let text = `${attackers} ${verb} ${victim}${tail}.`;
    if (tail.startsWith(", which") && t.passes && !t.passes(text)) text = `${attackers} ${verb} ${victim}.`;
    const c = b.add("threat", `threat.${to}`, text, { by: owner, move: byVictim.get(to)!.san, attackers: g.from });
    if (c) c.facts = loose ? [`attack:${to}@now`, `hang:${to}@now`] : text.includes(", which") ? [`attack:${to}@now`, `guard:${to}@now`] : [`attack:${to}@now`];
  }
  nullThreatClaims(t, owner, stm);
}

/**
 * Round 9 follow-up: attackers of `sq` by `color` counting a battery (a rook or queen behind a rook or queen on the same
 * file or rank, a bishop or queen behind a bishop or queen on the same diagonal), each as [front, back | null].
 */
export function attackersWithBacking(fen: string, sq: string, color: Color): { front: string; back: string | null }[] {
  const out: { front: string; back: string | null }[] = [];
  const f = (x: string) => x.charCodeAt(0) - 97;
  const r = (x: string) => Number(x[1]) - 1;
  for (const a of attackersOf(fen, sq, color)) {
    const pa = pieceAt(fen, a);
    let back: string | null = null;
    if (pa && (pa.type === "q" || pa.type === "r" || pa.type === "b")) {
      const df = Math.sign(f(a) - f(sq));
      const dr = Math.sign(r(a) - r(sq));
      const ortho = df === 0 || dr === 0;
      for (let x = f(a) + df, y = r(a) + dr; x >= 0 && x < 8 && y >= 0 && y < 8; x += df, y += dr) {
        const s2 = `${String.fromCharCode(97 + x)}${y + 1}`;
        const pb = pieceAt(fen, s2);
        if (!pb) continue;
        if (pb.color === color && (pb.type === "q" || (ortho ? pb.type === "r" : pb.type === "b"))) back = s2;
        break;
      }
    }
    out.push({ front: a, back });
  }
  return out;
}

/** "your knight on d4 is attacked by the queen on d6, with the rook on d8 behind it, and defended only by …", or null. */
function pressureText(fen: string, sq: string, user: Color, lead: string): string | null {
  const pc = pieceAt(fen, sq);
  if (!pc || pc.type === "k") return null;
  const enemy: Color = pc.color === "w" ? "b" : "w";
  const atk = attackersWithBacking(fen, sq, enemy);
  if (atk.length === 0) return null;
  const n = atk.length + atk.filter((x) => x.back).length;
  const guards = guardsOf(fen, sq, pc.color as Color);
  if (n <= guards.length && !isHanging(fen, sq)) return null;
  const by = listWords(atk.map((x) => `${theRefEnemy(fen, x.front, user)}${x.back ? `, with ${theRefEnemy(fen, x.back, user)} behind it` : ""}`));
  const tail = guards.length === 0 ? "and has no defenders" : `and defended only by ${listWords(guards.map((g) => theRef(fen, g, user)))}`;
  return `${lead}${pieceRef(fen, sq, user)} is attacked by ${by}${atk[atk.length - 1]!.back ? "," : ""} ${tail}.`;
}

/** The eval swing (stored, White POV) that makes a null-move line a threat: 1.5 pawns, or a mate for the threatening side. */
export const NULL_THREAT_SWING_CP = 150;

/**
 * Round 9 item E (run 8 #6: "no capture that wins material", while 15…O-O-O was the real threat): the engine searched
 * the asked position with the side to move passing. When the other side's best move there swings the eval by
 * NULL_THREAT_SWING_CP or more (or mates), that move is the threat, said with what it does, the eval it would reach
 * against the eval now, and the engine's line, with what it wins along it.
 */
function nullThreatClaims(t: TurnCtx, owner: Who, stm: Color): void {
  const nt = t.nullThreat;
  const { b, user, input, ply } = t;
  if (!nt || nt.pv.length === 0) return;
  const now = input.evals[ply];
  if (now === undefined || isMateEval(now)) return;
  const threatSide: Color = stm === "w" ? "b" : "w";
  const forSide = (e: number) => (threatSide === "w" ? e : -e);
  const mates = isMateEval(nt.eval) && forSide(nt.eval) > 0;
  if (!mates && (isMateEval(nt.eval) || forSide(nt.eval) - forSide(now) < NULL_THREAT_SWING_CP)) return;
  const sans = sanLine(nt.fen, nt.pv.slice(0, 8));
  if (sans.length === 0) return;
  const steps = lineSteps(nt.fen, sans, user, absPlyOf(nt.fen));
  const first = steps[0]!;
  let m: Move;
  try {
    m = new Chess(nt.fen).move(first.san);
  } catch {
    return;
  }
  const lines = [{ fen: nt.fen, uci: nt.pv.slice(0, steps.length) as string[], evalAfter: nt.eval }, { fen: nt.fen, uci: nt.pv.slice(0, 1) as string[], evalAfter: nt.eval }];
  const ok = (x: string) => (t.passesWith ? t.passesWith(x, lines) : !t.passes || t.passes(x));
  const whose = owner === "your opponent" ? "Your opponent's" : "Your";
  const passer = owner === "your opponent" ? "you" : "your opponent";
  // What the move does (takes, checks, attacks, defends), else what it is ("castles queenside").
  const clauses = moveClauses(nt.fen, m, user);
  const does = clauses.length > 0 ? clauses : [quietClause(nt.fen, m)];
  // (Round 11: the null-move search's mate counts the threat move itself: "with 15…Qh4", never "after 15…Qh4".)
  const mateText = mates ? mateWords(nt.eval, user, false) : null;
  const nowWords = evalSay(now, user, "you are", "the position is", "it is");
  const thenWords = mateText ?? evalSay(nt.eval, user, "you would be", "the position would be", "it would be");
  const head = (cl: readonly string[]) => `${whose} real threat is ${cl.length ? describeMove(first.label, cl, m, user, true) : first.label}`;
  const build = (cl: readonly string[]) => `${head(cl)}.`;
  void nowWords;
  let text: string | null = null;
  let kept = [...does];
  for (;;) {
    const x = build(kept);
    if (ok(x)) {
      text = x;
      break;
    }
    if (kept.length === 0) break;
    kept = kept.slice(0, -1);
  }
  if (!text) return;
  b.lines.push(...lines);
  const c = b.add("threat", "threat.engine", text, { by: owner, move: first.label, eval: formatEval(nt.eval) }, [first.san]);
  if (c) c.facts = ["threat.engine", doesAtom(nt.fen, `${m.from}${m.to}${m.promotion ?? ""}`)];
  // What it would do to the eval (the position now is the eval claim's to say).
  const evalText = `If ${passer} made a move that changed nothing, ${mateText ? "with" : "after"} ${first.label} ${thenWords}.`;
  if (c && ok(evalText)) {
    const e = b.add("threat", "threat.engine.eval", evalText, { by: owner, eval: formatEval(nt.eval) }, [first.san]);
    if (e) e.facts = ["threat.engine.eval"];
  }
  // Round 9 follow-up 4a (blind scoring #6: "names 15…O-O-O with no reason"): what the threat move adds against one of
  // the passing side's pieces, counting a battery ("…, with the rook on d8 behind it").
  if (c) {
    const passerColor: Color = stm;
    const before = nt.fen;
    for (const row of new Chess(m.after).board()) {
      let said = false;
      for (const cell of row) {
        if (!cell || cell.color !== passerColor || cell.type === "k") continue;
        const now = attackersWithBacking(m.after, cell.square, threatSide);
        const was = attackersWithBacking(before, cell.square, threatSide);
        const count = (xs: { back: string | null }[]) => xs.length + xs.filter((x) => x.back).length;
        if (count(now) <= count(was) || !now.some((x) => x.front === m.to || x.back === m.to || (m.flags.includes("q") || m.flags.includes("k") ? true : false))) continue;
        const why = pressureText(m.after, cell.square, user, `After ${first.label}, `);
        if (why && ok(why)) {
          const wy = b.add("threat", "threat.engine.why", why, { by: owner, square: cell.square }, [first.san]);
          if (wy) wy.facts = ["threat.engine.why"];
          said = true;
          break;
        }
      }
      if (said) break;
    }
  }
  // What it wins: the first capture by the threatening side after which it stays ahead (as a line's point).
  if (steps.length >= 2) {
    const sign = threatSide === user ? 1 : -1;
    const start = sign * materialBalance(nt.fen, user);
    for (let i = 0; i < steps.length; i++) {
      const st = steps[i]!;
      if (st.color !== threatSide || !st.captured) continue;
      if (!steps.slice(i).every((x) => sign * x.balance > start)) continue;
      let e = i + 1;
      while (e < steps.length && steps[e - 1]!.captured) e++;
      const part = steps.slice(0, e);
      const victim = `${threatSide === user ? "your opponent's" : "your"} ${PIECE[st.captured]}`;
      // Round 10 (item 7, run 9 #24: "32…Bxe1 takes your rook" when the bishop is taken back): what the threat wins, net,
      // in plain terms: "wins the exchange", "wins your knight on d4", "wins a bishop for a pawn".
      const who = threatSide === user ? "you" : "your opponent";
      // (Counted over the whole line when it settles there — the take-backs after a quiet move included — else over
      // the capture sequence: the first wording the verifier accepts.)
      // (The verifier reads "wins" of the move named before it: "14…Qxg3 wins your knight" over the settled line.)
      const netTexts = (q: readonly LineStep[]): string[] => {
        const nw = netWin(q, user);
        if (nw === null) return [];
        const net = nw.single ? `wins ${victim} on ${st.to}` : nw.words;
        return [`In the engine's line ${quote(q)}, ${st.label} ${net}.`, ...(nw.single ? [`In the engine's line ${quote(q)}, ${st.label} wins ${victim}.`] : []), `In the engine's line ${quote(q)}, ${who} ${who === "you" ? net.replace(/^wins/, "win") : net}.`];
      };
      const whole = steps.length > part.length && steps.length <= 8 && (!steps[steps.length - 1]!.captured || !endAttacked(nt.fen, steps)) ? netTexts(steps) : [];
      const wt = `In the engine's line ${quote(part)}, ${st.label} wins ${victim}.`;
      const lt = `In the engine's line ${quote(part)}, ${st.label} takes ${victim}.`;
      const pick2 = [...whole, ...netTexts(part), wt, lt].find((x) => ok(x)) ?? null;
      if (pick2) {
        const w = b.add("threat", "threat.engine.wins", pick2, { by: owner }, part.map((x) => x.san));
        if (w) w.facts = ["threat.engine.wins"];
      }
      break;
    }
  }
}

/** Safe squares of a piece the question names (or the member's attacked piece): moves where it does not hang. */
function safeMoveClaims(t: TurnCtx): void {
  const { b, user, fen, input, ply } = t;
  const c = new Chess(fen);
  const stm = c.turn() as Color;
  if (stm !== user) return;
  if (!/\b(?:safe|safely|where can|which squares|go to|move to|retreat|escape)\b/i.test(t.question)) return;
  const named = [...t.question.matchAll(/(?<![A-Za-z0-9])([a-h][1-8])(?![A-Za-z0-9])/g)].map((m) => m[1] as string).filter((sq) => pieceAt(fen, sq)?.color === user);
  // "Where can my queen go safely?": the member's piece of that kind (run 5 Q7 named no square).
  const word = /\b(queen|rook|bishop|knight|king)\b/i.exec(t.question)?.[1]?.toLowerCase();
  const ofKind = word ? (c.findPiece({ type: ({ queen: "q", rook: "r", bishop: "b", knight: "n", king: "k" } as const)[word as "queen"], color: user }) as string[]) : [];
  const targets = named.length ? named : ofKind.length ? ofKind : attackedOf(fen, user);
  for (const sq of targets.slice(0, 1)) {
    const moves = c.moves({ square: sq as Square, verbose: true });
    const safe: Move[] = [];
    const unsafe: Move[] = [];
    const engineMove = linePv(input, ply)[0] ?? "";
    const hangingBefore = new Set(hangingOf(fen, stm));
    let selfHangs = 0;
    for (const m of moves) {
      const after = m.after;
      const attacked = attackersOf(after, m.to, stm === "w" ? "b" : "w").length > 0;
      const isEngine = `${m.from}${m.to}${m.promotion ?? ""}` === engineMove;
      // Safe = the piece does not hang there AND it leaves no other piece of yours newly hanging (the engine's own move
      // counts as safe: its line has the answer to what static counting would call loose).
      const leaves = hangingOf(after, stm).filter((x) => x !== m.to && !hangingBefore.has(x));
      if (attacked && isHanging(after, m.to)) {
        unsafe.push(m);
        selfHangs++;
      } else if (!isEngine && leaves.length > 0) unsafe.push(m);
      else safe.push(m);
    }
    safe.sort((a, b) => Number(`${b.from}${b.to}` === engineMove.slice(0, 4)) - Number(`${a.from}${a.to}` === engineMove.slice(0, 4)));
    // The complete list of squares where the piece itself is not lost, the engine's move first (run 5 Q7 got one
    // square), and then which of them also leave no other piece hanging.
    const selfSafe = [...safe, ...unsafe.filter((m) => !(attackersOf(m.after, m.to, stm === "w" ? "b" : "w").length > 0 && isHanging(m.after, m.to)))];
    selfSafe.sort((a, b2) => Number(`${b2.from}${b2.to}` === engineMove.slice(0, 4)) - Number(`${a.from}${a.to}` === engineMove.slice(0, 4)));
    if (selfSafe.length > 0) {
      const lab = (m: Move) => `${moveLabel(ply, input.startPly)}${m.san}`;
      const head = pieceRef(fen, sq, user);
      const cap = `${head.charAt(0).toUpperCase()}${head.slice(1)}`;
      for (const m of selfSafe) b.lines.push({ fen, uci: [`${m.from}${m.to}${m.promotion ?? ""}`] });
      const text = `${cap} can go to ${listWords(selfSafe.slice(0, 10).map(lab), "or")} without being lost${selfSafe.length > 10 ? " (and other squares)" : ""}.`;
      const lc = b.add("safe_move", `safe.${sq}.list`, text, { square: sq, count: selfSafe.length }, selfSafe.slice(0, 10).map((m) => m.san));
      if (lc) lc.facts = [`safe:${sq}`];
      if (safe.length > 0 && safe.length < selfSafe.length) {
        // The pieces the other squares would leave hanging (run 5 Q7: every queen move but 22.Qc3 drops the knight).
        const dropped = new Set<string>();
        for (const m of selfSafe) if (!safe.includes(m)) for (const x of hangingOf(m.after, stm)) if (x !== m.to && !hangingBefore.has(x)) dropped.add(x);
        const kept = [...dropped].filter((x) => safe.every((m) => guardsOf(m.after, x, stm).length > 0));
        if (kept.length > 0) {
          const keep = safe.slice(0, 6).map(lab);
          const what = listWords(kept.slice(0, 3).map((x) => pieceRef(fen, x, user)));
          const kt = keep.length === 1 ? `Of those squares, ${keep[0]} is the one that keeps ${what} defended.` : `Of those squares, ${listWords(keep)} keep ${what} defended.`;
          if (!t.passesWith || t.passesWith(kt, safe.map((m) => ({ fen, uci: [`${m.from}${m.to}${m.promotion ?? ""}`] })))) {
            const kc = b.add("safe_move", `safe.${sq}.keeps`, kt, { square: sq }, safe.slice(0, 6).map((m) => m.san));
            if (kc) Object.assign(kc, { facts: [`safe.keeps:${sq}`] });
          }
        }
      }
    }
    for (const m of safe.slice(0, 2)) {
      const label = `${moveLabel(ply, input.startPly)}${m.san}`;
      const guards = guardsOf(m.after, m.to, stm);
      const attackers = attackersOf(m.after, m.to, stm === "w" ? "b" : "w");
      const subject = pieceRef(m.after, m.to, user);
      const text =
        attackers.length === 0
          ? `After ${label} ${subject} is not attacked`
          : `After ${label} ${subject} is attacked by ${listWords(attackers.map((a) => theRef(m.after, a, user)))} and defended by ${listWords(guards.map((g) => theRef(m.after, g, user)))}`;
      if (b.add("safe_move", `safe.${m.from}.${m.to}`, text, { from: m.from, to: m.to, safe: true }, [m.san])) b.lines.push({ fen, uci: [`${m.from}${m.to}${m.promotion ?? ""}`] });
    }
    if (moves.length > 0 && safe.length === 0 && selfHangs === moves.length) {
      b.add("safe_move", `safe.${sq}.none`, `Every move of ${pieceRef(fen, sq, user)} leaves it hanging.`, { square: sq });
    }
  }
}

/** Round 10 (item 9): the opening phase, for the opening question: the first 12 moves. */
export const OPENING_PHASE_MOVES = 12;

/**
 * Round 9 follow-up 4d (#27, #36: no notes for the line, then unrelated tails): for "the usual plan in this opening"
 * the position's pawn structure, as the board proves it: the open and half-open files, and the pawn breaks the
 * engine's line plays within 6 plies (a pawn move that takes a pawn or attacks one).
 */
function structureClaims(t: TurnCtx): void {
  const { b, user, fen, input, ply } = t;
  if (!/\b(?:opening|usual|typical|plan|structure)\b/i.test(t.question)) return;
  // Round 11 (judge run 10, finding 8: "the f-file is half-open for you" or "Opening phase is over; no notes" for "what is
  // the plan in this Caro-Kann?"): there are no authored opening plans, so the plan is the one the position proves, at
  // any move, said as such (plan.basis), from the features below; the engine's first move is its concrete start.
  planFeatures(t);
  const moveNo = moveNoOf(input, ply);
  if (moveNo > OPENING_PHASE_MOVES) return;
  const c = new Chess(fen);
  const pawns = (col: Color) => c.findPiece({ type: "p", color: col }) as string[];
  const enemy: Color = user === "w" ? "b" : "w";
  const files = "abcdefgh".split("");
  const has = (col: Color, f: string) => pawns(col).some((sq) => sq[0] === f);
  const open = files.filter((f) => !has(user, f) && !has(enemy, f));
  const mine = files.filter((f) => !has(user, f) && has(enemy, f));
  const theirs = files.filter((f) => has(user, f) && !has(enemy, f));
  const fl = (xs: string[]) => listWords(xs.map((f) => `the ${f}-file`));
  const parts: string[] = [];
  if (open.length) parts.push(`${fl(open)} ${open.length === 1 ? "is" : "are"} open`);
  if (mine.length) parts.push(`${fl(mine)} ${mine.length === 1 ? "is" : "are"} half-open for you`);
  if (theirs.length) parts.push(`${fl(theirs)} ${theirs.length === 1 ? "is" : "are"} half-open for your opponent`);
  if (parts.length) {
    const text = `In this position ${listWords(parts)}.`;
    if (!t.passes || t.passes(text)) b.add("plan", "struct.files", text, {});
  }
  const pv = linePv(input, ply).slice(0, 6);
  const steps = lineSteps(fen, sanLine(fen, pv), user, absPlyOf(fen));
  const board = new Chess(fen);
  let k = 0;
  /** Squares a pawn reached within the line: taking it there answers that move, it is no break. */
  const arrived = new Set<string>();
  for (let i = 0; i < steps.length && k < 2; i++) {
    const m = board.move(steps[i]!.san);
    const arrivedHere = arrived.has(m.to);
    if (m.piece === "p") arrived.add(m.to);
    if (m.piece !== "p") continue;
    // (Round 10, item 9, run 9 #27: "32.cxb3 is a pawn break: it takes your pawn on b3" took a pawn that had just
    // advanced there in the same line.)
    if (m.captured === "p" && arrivedHere) continue;
    const other: Color = m.color === "w" ? "b" : "w";
    const hit = enemyAttacked(m.after, m.to, other).filter((x) => pieceAt(m.after, x)?.type === "p");
    // (Taking back a pawn that has just arrived is a recapture, not a break; so is the line's first move taking on the
    // square where the game's last move has just captured: round 9 clean-up item 7.)
    const recapture = i > 0 ? steps[i - 1]!.to === m.to : gameCaptureInto(t, fen)?.to === m.to;
    if (recapture || !(m.captured === "p" || hit.length > 0)) continue;
    let e = i + 1;
    while (e < steps.length && steps[e - 1]!.captured) e++;
    const what = m.captured === "p" ? `it takes ${m.color === user ? "your opponent's" : "your"} pawn on ${m.to}` : `it attacks ${theRefEnemy(m.after, hit[0]!, user)}`;
    // (Round 10: the line's own first move needs no "In 6.d4, 6.d4 …" frame.)
    const text = i === 0 ? `The engine's move here, ${steps[0]!.label}, is a pawn break: ${what}.` : `In ${quote(steps.slice(0, Math.max(e, 2)))}, ${steps[i]!.label} is a pawn break: ${what}.`;
    if (t.passes && !t.passes(text)) continue;
    if (b.add("plan", `struct.break.${i}`, text, {}, steps.slice(0, Math.max(e, 2)).map((x) => x.san))) k++;
  }
}

/** Round 11 (finding 8): the features a position-based plan is built from, each a board fact chess.js proves. */
function planFeatures(t: TurnCtx): void {
  const { b, user, fen } = t;
  const c = new Chess(fen);
  const enemy: Color = user === "w" ? "b" : "w";
  const stm = c.turn() as Color;
  const add = (key: string, text: string) => {
    if (t.passes && !t.passes(text)) return null;
    return b.add("plan", key, text, {});
  };
  b.add("plan", "plan.basis", "The openings library has no plan for this line, so this plan comes from the position on the board.", {});
  // King safety and castling, both sides.
  const kingOf = (col: Color) => (c.findPiece({ type: "k", color: col }) as string[])[0] ?? "";
  const rights = (col: Color) => (fen.split(" ")[2] ?? "-").replace(col === "w" ? /[a-z-]/g : /[A-Z-]/g, "");
  const centre = (sq: string) => /^[d-f]/.test(sq);
  const myK = kingOf(user);
  const theirK = kingOf(enemy);
  if (centre(myK) && rights(user).length > 0) {
    const side = rights(user).toLowerCase().includes("k") ? "kingside" : "queenside";
    add("plan.king.you", `Your king is still in the centre on ${myK}; you can still castle ${side} to bring it to safety.`);
  }
  if (centre(theirK) && rights(enemy).length === 0) {
    add("plan.king.them", `Your opponent's king on ${theirK} can no longer castle, so it is stuck in the centre: open lines towards it favour you.`);
  } else if (centre(theirK) && rights(enemy).length > 0 && !centre(myK)) {
    add("plan.king.them", `Your opponent's king is still in the centre on ${theirK}.`);
  }
  // Development: minor pieces still on their starting squares.
  const home = (col: Color) => {
    const r = col === "w" ? "1" : "8";
    return ["b", "g"].map((f) => `${f}${r}`).filter((sq) => pieceAt(fen, sq)?.type === "n" && pieceAt(fen, sq)?.color === col)
      .concat(["c", "f"].map((f) => `${f}${r}`).filter((sq) => pieceAt(fen, sq)?.type === "b" && pieceAt(fen, sq)?.color === col));
  };
  const mineHome = home(user);
  const theirsHome = home(enemy);
  if (mineHome.length > 0 && mineHome.length > theirsHome.length) {
    add("plan.develop", `You still have ${mineHome.length === 1 ? "one minor piece" : `${numberWord(mineHome.length)} minor pieces`} on ${mineHome.length === 1 ? "its" : "their"} starting square${mineHome.length === 1 ? "" : "s"} (${listWords(mineHome.map((sq) => pieceRef(fen, sq, user)))}), and your opponent has ${theirsHome.length === 0 ? "none" : numberWord(theirsHome.length)}: developing ${mineHome.length === 1 ? "it" : "them"} comes first.`);
  } else if (theirsHome.length > mineHome.length) {
    add("plan.develop", `You are ahead in development: your opponent still has ${listWords(theirsHome.map((sq) => theRefEnemy(fen, sq, user)))} on ${theirsHome.length === 1 ? "its" : "their"} starting square${theirsHome.length === 1 ? "" : "s"}${mineHome.length === 0 ? ", and all your minor pieces are out" : ""}.`);
  }
  // Open and half-open files for the rooks.
  const pawns = (col: Color) => c.findPiece({ type: "p", color: col }) as string[];
  const hasP = (col: Color, f: string) => pawns(col).some((sq) => sq[0] === f);
  const files = "abcdefgh".split("");
  const open = files.filter((f) => !hasP(user, f) && !hasP(enemy, f));
  const half = files.filter((f) => !hasP(user, f) && hasP(enemy, f));
  const rooksOn = (fs: string[]) => (c.findPiece({ type: "r", color: user }) as string[]).filter((sq) => fs.includes(sq[0] as string));
  if (open.length > 0 && rooksOn(open).length === 0 && (c.findPiece({ type: "r", color: user }) as string[]).length > 0) {
    add("plan.files", `${open.length === 1 ? `The ${open[0]}-file is open` : `The ${listWords(open.map((f) => `${f}-`))}files are open`} and none of your rooks is on ${open.length === 1 ? "it" : "them"} yet.`);
  } else if (half.length > 0 && rooksOn(half).length === 0 && (c.findPiece({ type: "r", color: user }) as string[]).length > 0) {
    add("plan.files", `${half.length === 1 ? `The ${half[0]}-file is half-open for you` : `The ${listWords(half.map((f) => `${f}-`))}files are half-open for you`}: a rook there would press on your opponent's pawn${half.length === 1 ? "" : "s"}.`);
  }
  // A pawn lever the member can play now (a pawn move that attacks an enemy pawn and loses nothing on the spot).
  if (stm === user) {
    const lever = c.moves({ verbose: true }).find((m) => {
      if (m.piece !== "p" || m.captured || m.promotion) return false;
      const hit = enemyAttacked(m.after, m.to, enemy).filter((x) => pieceAt(m.after, x)?.type === "p");
      if (hit.length === 0) return false;
      const takers = attackersOf(m.after, m.to, enemy);
      return takers.every((sq) => (exchangeGainFast(m.after, `${sq}${m.to}`) ?? 0) <= 0);
    });
    if (lever) {
      const hit = enemyAttacked(lever.after, lever.to, enemy).filter((x) => pieceAt(lever.after, x)?.type === "p");
      const label = `${moveLabel(t.ply, t.input.startPly)}${lever.san}`;
      b.lines.push({ fen, uci: [`${lever.from}${lever.to}`] });
      add("plan.lever", `A pawn break you can play now is ${label}, which attacks ${theRefEnemy(lever.after, hit[0]!, user)}.`);
    }
  }
  // A bishop hemmed in by its own pawns (four or more on its colour).
  for (const sq of c.findPiece({ type: "b", color: user }) as string[]) {
    const dark = (x: string) => (x.charCodeAt(0) - 97 + Number(x[1])) % 2 === 1;
    const same = pawns(user).filter((p) => dark(p) === dark(sq));
    if (same.length >= 4) {
      add(`plan.bishop.${sq}`, `Your bishop on ${sq} is hemmed in: ${numberWord(same.length)} of your pawns stand on squares of its colour.`);
      break;
    }
  }
  // An outpost: a square in the opponent's half no enemy pawn can ever attack, supported by one of the member's pawns.
  {
    const ranks = user === "w" ? [5, 6] : [4, 3];
    const enemyPawns = pawns(enemy);
    const outposts: { sq: string; by: string }[] = [];
    for (const r of ranks) {
      for (const f of files) {
        const sq = `${f}${r}`;
        const occ = pieceAt(fen, sq);
        if (occ && (occ.color !== user || occ.type === "p")) continue;
        const fi = f.charCodeAt(0);
        const attackable = enemyPawns.some((e) => Math.abs(e.charCodeAt(0) - fi) === 1 && (user === "w" ? Number(e[1]) > r : Number(e[1]) < r));
        if (attackable) continue;
        const support = pawns(user).find((p) => Math.abs(p.charCodeAt(0) - fi) === 1 && Number(p[1]) === (user === "w" ? r - 1 : r + 1));
        if (support) outposts.push({ sq, by: support });
      }
    }
    const o = outposts.find((x) => /^[c-f]/.test(x.sq)) ?? outposts[0];
    if (o) add("plan.outpost", `${o.sq} is an outpost for a knight: your pawn on ${o.by} supports it and no pawn of your opponent's can attack it.`);
  }
  // A passed pawn of either side.
  const myPassed = passedPawns(fen, user);
  const theirPassed = passedPawns(fen, enemy);
  if (myPassed.length > 0) add("plan.passed.you", `Your pawn on ${myPassed[0]} is passed: no pawn of your opponent's can stop it, so pushing it is part of the plan.`);
  if (theirPassed.length > 0) add("plan.passed.them", `Your opponent's pawn on ${theirPassed[0]} is passed: it needs watching.`);
}

/**
 * Round 9 follow-up 4c (#25: "How should I deal with those threats?" recommended 16…b5, which stops neither): for each
 * piece the opponent can win now by a capture (static exchange), whether the engine's move here still leaves it to be
 * won, said as the board after that move shows it. Only on the member's move, only for "how do I deal with it".
 */
function defendClaims(t: TurnCtx): void {
  const { b, user, fen, input, ply } = t;
  if (!/\b(?:deal with|defend|stop|meet|handle|parry|answer|cope with)\b/i.test(t.question)) return;
  const c = new Chess(fen);
  if (c.turn() !== user || c.inCheck()) return;
  const bu = linePv(input, ply)[0];
  if (!bu) return;
  let bm: Move;
  try {
    bm = new Chess(fen).move({ from: bu.slice(0, 2), to: bu.slice(2, 4), promotion: bu[4] });
  } catch {
    return;
  }
  const label = `${moveLabel(ply, input.startPly)}${bm.san}`;
  const flipped = nullMoveFen(fen);
  if (!flipped) return;
  const enemy: Color = user === "w" ? "b" : "w";
  const won = (pos: string, sq: string) => new Chess(pos).moves({ verbose: true }).some((m) => m.to === sq && !!m.captured && (exchangeGainFast(pos, `${m.from}${m.to}${m.promotion ?? ""}`) ?? 0) > 0);
  const victims = [...new Set(new Chess(flipped).moves({ verbose: true }).filter((m) => m.captured && (exchangeGainFast(flipped, `${m.from}${m.to}${m.promotion ?? ""}`) ?? 0) > 0).map((m) => m.to))];
  let k = 0;
  let lost = 0;
  // (The most valuable first; one "does not save it" sentence: the same words twice repeat to a reader.)
  victims.sort((a2, b2) => PIECE_VALUE[(pieceAt(fen, b2)?.type ?? "p") as PieceType] - PIECE_VALUE[(pieceAt(fen, a2)?.type ?? "p") as PieceType]);
  for (const sq of victims) {
    if (k >= 3) break;
    const after = bm.after;
    const piece = pieceAt(after, sq);
    let text: string;
    if (sq === bm.from) {
      // (Round 11, scorer r11a: "16…a4 moves your pawn on a5 out of the attack" walked into the b3 pawn: only when the
      // piece is not attacked again where it lands.)
      if (attackersOf(after, bm.to, enemy).length > 0) continue;
      text = `${label} moves ${pieceRef(fen, sq, user)} out of the attack.`;
    } else if (!piece || piece.color !== user) {
      continue;
    } else if (won(after, sq)) {
      if (lost++ > 0) continue;
      const atk = attackersOf(after, sq, enemy);
      const grd = guardsOf(after, sq, user);
      text = `After ${label}, ${pieceRef(after, sq, user)} is still attacked by ${listWords(atk.map((a) => theRefEnemy(after, a, user)))}${grd.length === 0 ? " and has no defenders" : ` and defended only by ${listWords(grd.map((g) => theRef(after, g, user)))}`}: ${label} does not save it, and the engine lets it go.`;
    } else {
      const atk = attackersOf(after, sq, enemy);
      const grd = guardsOf(after, sq, user);
      text = atk.length === 0 ? `After ${label}, ${pieceRef(after, sq, user)} is no longer attacked.` : `After ${label}, ${pieceRef(after, sq, user)} is attacked by ${listWords(atk.map((a) => theRefEnemy(after, a, user)))} and defended by ${listWords(grd.map((g) => theRef(after, g, user)))}.`;
    }
    if (t.passes && !t.passes(text)) continue;
    const dc = b.add("attack_defence", `defend.${sq}`, text, { square: sq }, [bm.san]);
    if (dc) {
      // (It names the threat to that piece too: the threat's own sentence is then not said again.)
      dc.facts = [`defend:${sq}`, `attack:${sq}@now`, `hang:${sq}@now`, `guard:${sq}@now`];
      k++;
    }
  }
  // Round 10 (item 7, run 9 #25: "How should I deal with those threats?" got 31.Rh1 with no word on whether it stops
  // 31…Rh2+, nor why not 31.Kxh3): the two-move threat the null-move search found, against the engine's move.
  const nt = t.nullThreat;
  const tu = nt?.pv[0];
  if (nt && tu) {
    try {
      const tm = new Chess(nt.fen).move({ from: tu.slice(0, 2), to: tu.slice(2, 4), promotion: tu[4] });
      const tAbs = absPlyOf(nt.fen);
      const tLabel = `${Math.floor(tAbs / 2) + 1}${tAbs % 2 === 0 ? "." : "…"}${tm.san}`;
      let legalAfter = true;
      try {
        new Chess(bm.after).move({ from: tu.slice(0, 2), to: tu.slice(2, 4), promotion: tu[4] });
      } catch {
        legalAfter = false;
      }
      const reply = linePv(input, ply)[1];
      const words = !legalAfter
        ? [`${tLabel} is not legal after ${label}.`]
        : reply === tu
          ? [`${label} does not stop ${tLabel}: the engine's line still goes ${label} ${tLabel}.`, `After ${label}, your opponent can still play ${tLabel}.`]
          : [];
      const text = words.find((x) => !t.passes || t.passes(x));
      if (text) {
        const dt = b.add("attack_defence", "defend.threat", text, { move: tLabel }, [bm.san]);
        if (dt) dt.facts = ["defend.threat"];
      }
    } catch {
      // the threat move does not replay: nothing said
    }
  }
  // Why not the obvious capture: its own line and what it leaves (the engine's search of it).
  const dcap = t.defendCapture;
  if (dcap && dcap.uci !== bu) {
    try {
      const cm = new Chess(fen).move({ from: dcap.uci.slice(0, 2), to: dcap.uci.slice(2, 4), promotion: dcap.uci[4] });
      const bestEval = input.lines?.[String(ply)]?.e ?? input.evals[ply];
      const sign = user === "w" ? 1 : -1;
      if (bestEval !== undefined && !isMateEval(bestEval) && (isMateEval(dcap.eval) ? sign * dcap.eval < 0 : sign * (bestEval - dcap.eval) >= 150)) {
        const uci = [dcap.uci, ...dcap.pv].slice(0, 4);
        const steps = lineSteps(fen, sanLine(fen, uci), user, absPlyOf(fen));
        const capLabel = `${moveLabel(ply, input.startPly)}${cm.san}`;
        const mate = mateWords(dcap.eval, user, false);
        const then = mate ?? evalSay(dcap.eval, user, "you would be", "the position would be", "it would be");
        const lines = [{ fen, uci: [dcap.uci, ...dcap.pv], evalAfter: dcap.eval }, { fen, uci: [dcap.uci], evalAfter: dcap.eval }];
        const ok = (x: string) => (t.passesWith ? t.passesWith(x, lines) : !t.passes || t.passes(x));
        const text = [`${capLabel} is not the answer: after ${quote(steps)} ${then}.`, `After ${capLabel} ${then}.`].find(ok);
        if (text) {
          b.lines.push(...lines);
          const cc = b.add("attack_defence", "defend.capture", text, { move: capLabel }, steps.map((x) => x.san));
          if (cc) cc.facts = ["defend.capture"];
        }
      }
    } catch {
      // not legal here: nothing said
    }
  }
}

/** Round 9 item D: a question about one piece's safety or mobility ("is my bishop on a2 in danger of being trapped?"). */
export const MOBILITY_RE = /\b(?:trap(?:ped|s)?|in danger|danger of|get (?:lost|caught|stuck)|stuck|safe(?:ly)?|where can|which squares|go to|move to|retreat|escape|run away)\b/i;

/** The member's piece a question names: "a2", "my bishop on a2", or "my bishop" when there is one of that kind. */
export function namedOwnPiece(fen: string, question: string, user: Color): string | null {
  const sqs = [...question.matchAll(/(?<![A-Za-z0-9])([a-h][1-8])(?![A-Za-z0-9])/g)].map((m) => m[1] as string).filter((sq) => pieceAt(fen, sq)?.color === user);
  if (sqs[0]) return sqs[0];
  const word = /\b(queen|rook|bishop|knight|king)\b/i.exec(question)?.[1]?.toLowerCase();
  if (!word) return null;
  const type = ({ queen: "q", rook: "r", bishop: "b", knight: "n", king: "k" } as const)[word as "queen"];
  const all = new Chess(fen).findPiece({ type, color: user }) as string[];
  return all.length === 1 ? (all[0] as string) : null;
}

/**
 * Round 9 item D (run 8 #19, #21: "Is my bishop on a2 in danger of being trapped?" got an engine line about another
 * move; "Where can it go safely?" got the opponent's best move): the claims about THAT piece. Its moves are read in the
 * position with the member to move (the asked one, or the opponent passing when it is the opponent's move): which
 * squares are safe by static exchange, what covers each unsafe one or what taking there loses, whether it is attacked
 * now (trapped = attacked, losing material where it stands and no safe square), the opponent's move within reach that
 * would attack it with no safe square left, and a king that cannot come closer because a square is covered.
 */
function mobilityClaims(t: TurnCtx): void {
  const { b, user, fen, ply, input } = t;
  if (!MOBILITY_RE.test(t.question)) return;
  const sq = namedOwnPiece(fen, t.question, user);
  if (!sq) return;
  const piece = pieceAt(fen, sq);
  if (!piece || piece.type === "k") return;
  const enemy: Color = user === "w" ? "b" : "w";
  const stm = new Chess(fen).turn() as Color;
  // The member to move: the asked position, or the opponent passing.
  const mine = stm === user ? fen : nullMoveFen(fen);
  if (!mine) return;
  const myAbs = absPlyOf(mine);
  const label = (fenOf: string, san: string) => {
    const abs = absPlyOf(fenOf);
    return `${Math.floor(abs / 2) + 1}${abs % 2 === 0 ? "." : "…"}${san}`;
  };
  void myAbs;
  const subject = pieceRef(fen, sq, user);
  const Cap = `${subject.charAt(0).toUpperCase()}${subject.slice(1)}`;
  type Sq = { m: Move; safe: boolean; covers: string[]; loss: number };
  const squaresOf = (pos: string, from: string): Sq[] => {
    const out: Sq[] = [];
    for (const m of new Chess(pos).moves({ square: from as Square, verbose: true })) {
      const covers = attackersOf(m.after, m.to, enemy);
      // What the opponent wins on that square (by static exchange), and what the move itself took.
      const taken = m.captured ? PIECE_VALUE[m.captured as PieceType] : 0;
      const back = covers.length > 0 ? recaptureGain(m.after, m.to) : 0;
      const loss = back - taken;
      out.push({ m, safe: back === 0 || loss <= 0, covers, loss });
    }
    return out;
  };
  const sqs = squaresOf(mine, sq);
  const safe = sqs.filter((x) => x.safe);
  const unsafe = sqs.filter((x) => !x.safe);
  const lines: { fen: string; uci: string[] }[] = [];
  const add = (key: string, text: string, moves: readonly string[], extra: { fen: string; uci: string[] }[] = []) => {
    const all = [...lines, ...extra];
    if (t.passesWith ? !t.passesWith(text, all) : t.passes && !t.passes(text)) return null;
    b.lines.push(...extra);
    lines.push(...extra);
    return b.add("safe_move", key, text, { square: sq }, moves);
  };
  // Is it attacked now, and does it lose material where it stands?
  const attackers = attackersOf(fen, sq, enemy);
  const lostHere = attackers.length > 0 && isHanging(fen, sq);
  const passing = stm === user ? "" : "If it were your move, ";
  // The squares: the safe ones by name, else none.
  const ex = sqs.map((x) => ({ fen: mine, uci: [`${x.m.from}${x.m.to}${x.m.promotion ?? ""}`] }));
  if (safe.length > 0) {
    const engineUci = stm === user ? (linePv(input, ply)[0] ?? "") : "";
    safe.sort((a, b2) => Number(`${b2.m.from}${b2.m.to}` === engineUci.slice(0, 4)) - Number(`${a.m.from}${a.m.to}` === engineUci.slice(0, 4)));
    const labs = safe.slice(0, 8).map((x) => label(mine, x.m.san));
    add(`mob.${sq}.squares`, `${passing}${passing ? subject : Cap} can go to ${listWords(labs, "or")} without being lost.`, safe.map((x) => x.m.san), ex);
  } else if (sqs.length > 0) {
    add(`mob.${sq}.squares`, `${Cap} has no safe square.`, [], ex);
  } else {
    add(`mob.${sq}.squares`, `${Cap} has no legal move right now.`, [], []);
  }
  // Why each unsafe square is unsafe (at most three): what covers it (squares covered by the same pieces said together),
  // or what taking there gives up.
  const coveredBy = new Map<string, string[]>();
  for (const x of unsafe.filter((y) => !y.m.captured && y.covers.length > 0)) {
    const k = [...x.covers].sort().join(",");
    coveredBy.set(k, [...(coveredBy.get(k) ?? []), x.m.to]);
  }
  for (const [k, tos] of [...coveredBy.entries()].slice(0, 2)) {
    const by = listWords(k.split(",").map((a) => theRefEnemy(fen, a, user).replace(/^the /, "your opponent's ")));
    add(`mob.${sq}.unsafe.${tos[0]}`, tos.length === 1 ? `The square ${tos[0]} is covered by ${by}.` : `The squares ${listWords(tos.slice(0, 4))} are covered by ${by}.`, [], []);
  }
  for (const x of unsafe.filter((y) => !!y.m.captured).slice(0, 2)) {
    if (x.m.captured) {
      // The exchange on that square, least valuable piece first each time, as a line.
      const c = new Chess(mine);
      const seq: string[] = [`${x.m.from}${x.m.to}${x.m.promotion ?? ""}`];
      c.move(x.m.san);
      for (let k = 0; k < 4; k++) {
        const caps = c.moves({ verbose: true }).filter((y) => y.to === x.m.to && y.captured);
        if (caps.length === 0) break;
        caps.sort((a2, b2) => PIECE_VALUE[a2.piece as PieceType] - PIECE_VALUE[b2.piece as PieceType]);
        // Stop when taking back would lose for the side to move (the exchange settles).
        if (recaptureGain(c.fen(), x.m.to) <= 0) break;
        const cm = c.move(caps[0]!.san);
        seq.push(`${cm.from}${cm.to}${cm.promotion ?? ""}`);
      }
      const steps = lineSteps(mine, sanLine(mine, seq), user, absPlyOf(mine));
      const net = steps.length >= 2 ? netWords(steps, user) : null;
      if (net) add(`mob.${sq}.unsafe.${x.m.to}`, netSentence(quote(steps), net, steps, user), steps.map((y) => y.san), [{ fen: mine, uci: seq }]);
    }
  }
  // Round 9 follow-up 4e (#21: "no way out offered"): where the engine's line frees it, the first point at which it has
  // a safe square again (the line quoted up to a quiet move).
  if (safe.length === 0) {
    const pv = linePv(input, ply).slice(0, 10);
    const steps = lineSteps(fen, sanLine(fen, pv), user, absPlyOf(fen));
    const board = new Chess(fen);
    for (let i = 0; i < steps.length; i++) {
      const mv = board.move(steps[i]!.san);
      if (mv.from === sq || mv.to === sq) break;
      if (steps[i + 1]?.captured) continue;
      const pos = board.fen();
      const mineNow = board.turn() === user ? pos : nullMoveFen(pos);
      if (!mineNow) continue;
      const free = squaresOf(mineNow, sq).filter((x) => x.safe && !x.m.captured);
      if (free.length === 0) continue;
      const q = quote(steps.slice(0, i + 1));
      add(`mob.${sq}.way`, `In ${q}, ${subject} can come out to ${free[0]!.m.to}.`, steps.slice(0, i + 1).map((x) => x.san), []);
      break;
    }
  }
  // Attacked now?
  if (attackers.length === 0) {
    add(`mob.${sq}.status`, safe.length === 0 ? `${Cap} is not attacked right now, so it is not lost yet.` : `${Cap} is not attacked right now.`, [], []);
  } else if (lostHere && safe.length === 0) {
    add(`mob.${sq}.status`, `${Cap} is attacked by ${listWords(attackers.map((a) => theRefEnemy(fen, a, user)))} and has no safe square.`, [], ex);
  } else {
    add(`mob.${sq}.status`, `${Cap} is attacked by ${listWords(attackers.map((a) => theRefEnemy(fen, a, user)))}.`, [], []);
  }
  // The opponent's move within reach that would attack it with no safe square left (the opponent to move: the asked
  // position, or the member passing).
  const theirs = stm === enemy ? fen : nullMoveFen(fen);
  if (theirs && attackers.length === 0) {
    let found: { m: Move; by: string[] } | null = null;
    for (const o of new Chess(theirs).moves({ verbose: true })) {
      if (o.captured) continue;
      const after = o.after;
      const by = attackersOf(after, sq, enemy);
      if (by.length === 0 || !isHanging(after, sq)) continue;
      // The moved piece itself must not simply be taken (that is no trap).
      if (recaptureGain(after, o.to) > 0) continue;
      const left = squaresOf(after, sq).filter((x) => x.safe);
      if (left.length > 0) continue;
      found = { m: o, by };
      break;
    }
    if (found) {
      const lab = label(theirs, found.m.san);
      add(`mob.${sq}.threat`, `After ${lab}, ${subject} would be attacked by ${listWords(found.by.map((a) => theRefEnemy(found!.m.after, a, user)))} with no safe square to go to.`, [found.m.san], [{ fen: theirs, uci: [`${found.m.from}${found.m.to}${found.m.promotion ?? ""}`] }]);
    }
    // A king that cannot come next to it: the square it would need is covered by one of the member's pieces.
    const king = (new Chess(theirs).findPiece({ type: "k", color: enemy }) as string[])[0];
    if (king) {
      const near = (a: string, c2: string) => Math.max(Math.abs(a.charCodeAt(0) - c2.charCodeAt(0)), Math.abs(Number(a[1]) - Number(c2[1]))) === 1;
      for (const target of ["a", "b", "c", "d", "e", "f", "g", "h"].flatMap((f) => [1, 2, 3, 4, 5, 6, 7, 8].map((r) => `${f}${r}`))) {
        if (!near(target, sq) || !near(target, king) || pieceAt(theirs, target)) continue;
        const guards = attackersOf(theirs, target, user).filter((g) => g !== sq);
        if (guards.length === 0) continue;
        const text = `${theRef(theirs, guards[0]!, user).replace(/^your/, "Your")} covers ${target}, so your opponent's king cannot come to ${target} next to it.`;
        if (add(`mob.${sq}.king.${target}`, text, [], [])) break;
      }
    }
  }
}

/** The squares in play in a position (as the labelled facts chose them): the moves' squares and the question's. */
function inPlay(t: TurnCtx): { where: string; label: string | null; fen: string; squares: string[]; tookOn?: string | null; goodMove?: boolean }[] {
  const { input, fen, ply, n } = t;
  const r = replayOf(input);
  const lastTook = ply > 0 && /x/.test(r.san[ply - 1] as string) ? (r.uci[ply - 1] as string).slice(2, 4) : null;
  const now = { where: "now", label: ply > 0 ? t.plyText(ply - 1) : null, fen, squares: [] as string[], tookOn: lastTook };
  for (const m of t.question.matchAll(/(?<![A-Za-z0-9])([a-h][1-8])(?![A-Za-z0-9])/g)) now.squares.push(m[1] as string);
  if (ply > 0) now.squares.push((r.uci[ply - 1] as string).slice(2, 4));
  const out: { where: string; label: string | null; fen: string; squares: string[]; tookOn?: string | null; goodMove?: boolean }[] = [now];
  const best = linePv(input, ply)[0];
  if (best) {
    try {
      const m = new Chess(fen).move({ from: best.slice(0, 2), to: best.slice(2, 4), promotion: best[4] });
      now.squares.push(m.to);
      out.push({ where: `best${ply}`, label: `${moveLabel(ply, input.startPly)}${m.san}`, fen: m.after, squares: [m.to, ...attackedOf(m.after, m.color as Color)] });
    } catch {
      // not legal: no squares
    }
  }
  if (ply < n) {
    const u = r.uci[ply] as string;
    now.squares.push(u.slice(2, 4));
    const after = r.fens[ply + 1] as string;
    out.push({ where: `played${ply}`, label: t.plyText(ply), fen: after, squares: [u.slice(2, 4), ...attackedOf(after, moverAt(ply, r.startMover))], tookOn: /x/.test(r.san[ply] as string) ? u.slice(2, 4) : null, goodMove: (() => { const g = judgementName(input.judgements[ply] ?? 0); return g === null || !BAD.has(g); })() });
  }
  // The member's own pieces that are attacked now (what a "what is my opponent threatening" answer needs).
  const c = new Chess(fen);
  for (const row of c.board()) {
    for (const cell of row) {
      if (cell && cell.color === t.user && cell.type !== "k" && attackersOf(fen, cell.square, t.user === "w" ? "b" : "w").length > 0) now.squares.push(cell.square);
    }
  }
  return out;
}

/** The moves the question names with a move number: played in this game, or not ("Is this the game where I missed 12.Qg5+?"). */
function questionMoveClaims(t: TurnCtx): void {
  const { input, b, user } = t;
  // (Live r8e: "What if 22.Qxe6?" got "There is no 22.Qxe6 in this game.": a what-if names a move to try, not one
  // the game should hold.)
  if (/\bwhat if\b|\bif (?:i|you|black|white) (?:had )?play|\binstead of\b/i.test(t.question)) return;
  const r = replayOf(input);
  for (const tok of extractClaims(t.question).sans.slice(0, 3)) {
    if (!tok.number) continue;
    const abs = 2 * (tok.number.n - 1) + (tok.number.side === "b" ? 1 : 0);
    const p = abs - input.startPly;
    const bare = tok.san.replace(/^\d+(?:\.\.\.|…|\.)\s?/, "");
    const shown = `${tok.number.n}${tok.number.side === "w" ? "." : "…"}${bare}`;
    const key = `question.${abs}.${bare.replace(/[+#]/g, "")}`;
    if (p < 0 || p >= r.san.length) {
      b.add("question_move", key, `There is no ${shown} in this game.`, { move: shown, inGame: false });
      continue;
    }
    const played = r.san[p] as string;
    const who = moverAt(p, r.startMover) === user ? "you" : "your opponent";
    if (played.replace(/[+#]/g, "") === bare.replace(/[+#]/g, "")) {
      b.add("question_move", key, `In this game ${who === "you" ? "you" : "your opponent"} played ${t.plyText(p)}.`, { move: shown, inGame: true }, [played]);
    } else {
      b.add("question_move", key, `There is no ${shown} in this game.`, { move: shown, inGame: false });
      // (Live run r7k joined "In that line, after 27…c4, …, and in this game the move at that point was 22.d7": "that
      // point" read as 27…c4. In full the move number is named; "at that point" only right after the question claim.)
      const qc = b.add("question_move", `${key}.played`, `At move ${moveNoOf(input, p)} of this game the move played was ${t.plyText(p)}.`, { played: t.plyText(p) }, [played]);
      if (qc) Object.assign(qc, { short: `In this game the move at that point was ${t.plyText(p)}.`, anchor: `last:${key}` });
    }
  }
}

/* ------------------------------------------------------------------------------------------------------------ */
/* What-if                                                                                                      */
/* ------------------------------------------------------------------------------------------------------------ */

/**
 * Round 10 (item 6): the first piece `mover` loses within a line (a capture by the other side after which the mover
 * stays at least a minor piece down to the end of the line), with the quote up to that capture; null when the line
 * loses no piece. Material from the member's side (`user`).
 */
/** Round 11: a line cut where its last capture can still be taken back is unsettled: such trailing captures are dropped. */
function settledSteps(fen: string, steps: LineStep[]): LineStep[] {
  let out = steps;
  while (out.length > 0 && out[out.length - 1]!.captured && endAttacked(fen, out)) out = out.slice(0, -1);
  return out;
}

export function pvLoss(fen: string, uci: readonly string[], user: Color, mover: Color): { part: LineStep[]; piece: PieceType; square: string; label: string } | null {
  // (Round 11, calibration: "18…Qxe3 wins your queen on e3" where the stored line stopped before 19.fxe3.)
  const steps = settledSteps(fen, lineSteps(fen, sanLine(fen, uci.slice(0, 12)), user, absPlyOf(fen)));
  const sign = mover === user ? 1 : -1;
  const start = sign * materialBalance(fen, user);
  if (steps.length === 0 || sign * steps[steps.length - 1]!.balance > start - 2) return null;
  // The pieces the mover is down at the end, even trades cancelled (live run r10b: "18…Kxf7 wins your queen" was the
  // take-back of a queen trade).
  const l = losses(steps, user);
  const lost = [...(mover === user ? l.you : l.them)];
  for (const t of mover === user ? l.them : l.you) {
    const k = lost.indexOf(t);
    if (k >= 0) lost.splice(k, 1);
  }
  for (let i = 0; i < steps.length; i++) {
    const st = steps[i]!;
    if (st.color === mover || !st.captured || st.captured === "p" || !lost.includes(st.captured)) continue;
    // (A take-back of the same kind of piece is a trade, not the loss.)
    if (i > 0 && steps[i - 1]!.captured === st.captured && steps[i - 1]!.color === mover) continue;
    if (!steps.slice(i).every((x) => sign * x.balance <= start - 2)) continue;
    // (Round 11, scorer r11b: a capture the mover can take straight back is no lost piece when the line does not show
    // the take-back refused: "18…Qxe3 wins your queen" with 19.fxe3 on the board.)
    if (endAttacked(fen, steps.slice(0, i + 1)) && !(steps[i + 1] && steps[i + 1]!.color === mover && steps[i + 1]!.to === st.to)) continue;
    // (Round 11, scorer r11a: "In … 18…Qxe3, 18…Qxe3 wins your queen" read as a queen trade: the quote runs on while the
    // next moves take, so the reader sees why it is not taken back.)
    let e = i + 1;
    while (e < steps.length && steps[e]!.captured) e++;
    return { part: steps.slice(0, e), piece: st.captured, square: st.to, label: st.label };
  }
  return null;
}

/** Round 10 (item 6): the first material a line wins for `mover` and keeps to its end (the quote through the trades). */
export function pvGain(fen: string, uci: readonly string[], user: Color, mover: Color): { part: LineStep[]; words: string; victim: string; label: string } | null {
  const steps = settledSteps(fen, lineSteps(fen, sanLine(fen, uci.slice(0, 12)), user, absPlyOf(fen)));
  const sign = mover === user ? 1 : -1;
  const start = sign * materialBalance(fen, user);
  for (let i = 0; i < steps.length; i++) {
    const st = steps[i]!;
    if (st.color !== mover || !st.captured) continue;
    if (!steps.slice(i).every((x) => sign * x.balance > start)) continue;
    let e = i + 1;
    while (e < steps.length && steps[e - 1]!.captured) e++;
    const part = steps.slice(0, e);
    const gained = sign * part[part.length - 1]!.balance - start;
    if (gained <= 0) return null;
    const victim = `${mover === user ? "your opponent's" : "your"} ${PIECE[st.captured]} on ${st.to}`;
    const words = gained === 1 ? "a pawn" : `${numberWord(gained)} pawns' worth of material`;
    return { part, words: `${words}`, victim, label: st.label };
  }
  return null;
}

function whatIfClaims(t: TurnCtx, w: CatalogueWhatIf): void {
  const { b, user } = t;
  if (w.kind === "illegal") {
    b.add("whatif_illegal", "whatif.illegal", w.text, { san: w.san });
    return;
  }
  const c = new Chess(w.fen);
  let m: Move;
  try {
    m = c.move({ from: w.uci.slice(0, 2), to: w.uci.slice(2, 4), promotion: w.uci[4] });
  } catch {
    return;
  }
  const abs = absPlyOf(w.fen);
  const label = `${Math.floor(abs / 2) + 1}${abs % 2 === 0 ? "." : "…"}${m.san}`;
  const moverWho: Who = (m.color as Color) === user ? "you" : "your opponent";
  if (w.replyPv === null) {
    b.add("whatif_no_engine", "whatif.no_engine", `The engine is unavailable right now, so I can't give the line after ${label}.`, { move: label }, [m.san]);
  } else if (w.replyPv.length > 0) {
    const reply = sanLine(m.after, w.replyPv.slice(0, 1))[0];
    if (reply) {
      const rAbs = abs + 1;
      const replyLabel = `${Math.floor(rAbs / 2) + 1}${rAbs % 2 === 0 ? "." : "…"}${reply}`;
      const replier = moverWho === "you" ? "your opponent's" : "your";
      // What the reply does ("…22…Bxe6, which takes your queen on e6": run 5 Q12).
      let text = `After ${label} ${replier} best reply is ${replyLabel}.`;
      try {
        const rm = new Chess(m.after).move(reply);
        const clauses = moveClauses(m.after, rm, user);
        const lines = [{ fen: w.fen, uci: [w.uci, ...w.replyPv.slice(0, 1)] }];
        const ok = (x: string) => (t.passesWith ? t.passesWith(x, lines) : !t.passes || t.passes(x));
        const withClauses = clauses.length ? passingText({ ...t, passes: ok }, clauses, (cl) => `After ${label} ${replier} best reply is ${cl.length ? describeMove(replyLabel, cl, rm, user, true) : replyLabel}.`) : null;
        if (withClauses) text = withClauses;
      } catch {
        // the plain reply
      }
      const wr = b.add("whatif_reply", "whatif.reply", text, { move: label, reply: replyLabel }, [m.san, reply]);
      // Round 9 item F (blind scoring: "no why" on what-ifs): what the reply leaves under attack. Each of the member's
      // pieces that is then attacked more often than defended, or hangs, after the move and the reply.
      try {
        const rm2 = new Chess(m.after).move(reply);
        const pos = rm2.after;
        const side: Color = m.color as Color;
        const enemy2: Color = side === "w" ? "b" : "w";
        let k2 = 0;
        const count = (f: string, sq2: string, col: Color) => {
          const a = attackersWithBacking(f, sq2, col);
          return a.length + a.filter((x) => x.back).length;
        };
        for (const row of new Chess(pos).board()) {
          for (const cell of row) {
            if (!cell || cell.color !== side || cell.type === "k" || k2 >= 2) continue;
            // (Only what the move and the reply changed: more attackers, or fewer defenders, than in the position now.)
            const more = count(pos, cell.square, enemy2) > count(w.fen, cell.square, enemy2) || guardsOf(pos, cell.square, side).length < guardsOf(w.fen, cell.square, side).length;
            if (!more) continue;
            const t2 = pressureText(pos, cell.square, user, `After ${label} ${reply}, `);
            if (!t2) continue;
            const lines2 = [{ fen: w.fen, uci: [w.uci, ...w.replyPv.slice(0, 1)] }];
            const ok2 = t.passesWith ? t.passesWith(t2, lines2) : !t.passes || t.passes(t2);
            if (!ok2) continue;
            const c2 = b.add("attack_defence", `whatif.after.${cell.square}`, t2, { square: cell.square }, [m.san, reply]);
            if (c2) {
              b.lines.push(...lines2);
              c2.facts = [`whatif.after.${cell.square}`];
              k2++;
            }
          }
        }
      } catch {
        // nothing more said
      }
      // (Run 8 #35: the reply's capture was said again by its note: the same facts, said once.)
      if (wr) {
        const ru = w.replyPv[0] as string;
        wr.facts = ["whatif.reply", doesAtom(m.after, ru), doesAtom(m.after, ru, true)];
      }
    }
    lineClaims(t, w.fen, [w.uci, ...w.replyPv], {
      key: "whatif",
      kind: "whatif",
      eval: w.eval,
      by: moverWho,
      intro: (q) => `If ${moverWho === "you" ? "you" : "your opponent"} played ${label}, the engine's line is ${q}`,
    });
  }
  if (w.eval !== null) {
    const mate = mateWords(w.eval, user, false);
    b.add("whatif_eval", "whatif.eval", mate ? `After ${label} ${mate}.` : `After ${label} ${evalSay(w.eval, user, "you would be", "the position would be", "it would be")}.`, { move: label, eval: formatEval(w.eval) }, [m.san]);
    // Round 8 (dev re-check: a what-if never said what it throws away, "+4.5 → +1.0"): the position before the move
    // against after it, when the move is played from a position of the game whose eval is stored.
    const r0 = t.input ? replayOf(t.input) : null;
    const at = r0 ? r0.fens.findIndex((f) => f.split(" ").slice(0, 4).join(" ") === w.fen.split(" ").slice(0, 4).join(" ")) : -1;
    const before = at >= 0 ? t.input.evals[at] : undefined;
    // Round 9 clean-up (item 6, #13: the stored +2.8 "clearly better" against the what-if's 100k-node search; a deeper
    // search said +4.0 "winning"): both sides of the comparison come from the request's own searches with the same node
    // budget (the position now, `baseEval`, and after the move, `eval`); without the first there is no comparison.
    const base = w.baseEval ?? null;
    // Round 11 (finding 1, judge run 10 #12: "Instead, the engine plays 15.Nxe6" where the move played in the game, 15.Ne4,
    // was better by the analysis' own eval): the engine's choice named here is the base search's first move unless the
    // game's move from this position is better for the mover by BEST_MARGIN_CP; then that move, with the engine's line
    // after it.
    let choicePv: readonly string[] | null = w.basePv ?? null;
    if (at >= 0 && r0 && base !== null && t.input.evals[at + 1] !== undefined) {
      const playedU = r0.uci[at];
      const msign = m.color === "w" ? 1 : -1;
      const gradeAt = judgementName(t.input.judgements[at] ?? 0);
      if (playedU && playedU !== w.uci && choicePv?.[0] !== playedU && !(gradeAt && BAD.has(gradeAt)) && msign * (scoreOf(t.input.evals[at + 1]!) - scoreOf(base)) >= BEST_MARGIN_CP) choicePv = [playedU, ...linePv(t.input, at + 1)].slice(0, 12);
    }
    // Round 9 item F (run 8 #10, #12, #13: no comparison for a good or quiet move): on every what-if, "still" when the
    // band does not change.
    if (base !== null && !mate && !isMateEval(base) && !isMateEval(w.eval)) {
      // A band word only where it cannot be the wrong one: every eval of that position more than 0.3 pawns from a band
      // boundary and the searches (the stored analysis and this request's) in one band; else the number, neutrally.
      const playedHere = at >= 0 && r0 !== null && r0.uci[at] === w.uci;
      const hereEvals = [base, ...(before !== undefined ? [before] : [])];
      const thenEvals = [w.eval, ...(playedHere && t.input.evals[at + 1] !== undefined ? [t.input.evals[at + 1]!] : [])];
      const compareText = (bands: boolean): string => {
        const hereBand = bands && bandWordSafe(hereEvals, user);
        const thenBand = bands && bandWordSafe(thenEvals, user);
        const same = hereBand && thenBand && evalBand(base, user) === evalBand(w.eval!, user);
        const here = hereBand ? `${evalPhrase(base, user)} ${evalParen(base)}` : `it is about ${evalNumber(base)}`;
        const then = thenBand
          ? `${evalPhrase(w.eval!, user).replace(/^you are\b/, same ? "you would still be" : "you would be").replace(/^the position is\b/, same ? "the position would still be" : "the position would be")} ${evalParen(w.eval!)}`
          : `it would be about ${evalNumber(w.eval!)}`;
        return `Here ${here}; after ${label} ${then}.`;
      };
      const text = [compareText(true), compareText(false)].find((x) => !t.passes || t.passes(x));
      if (text) {
        const c = b.add("whatif_eval", "whatif.compare", text, { move: label, before: formatEval(base), eval: formatEval(w.eval) }, [m.san]);
        if (c) c.facts = ["whatif.eval", "whatif.compare"];
      }
      // Round 9 follow-up 4b (#11, #12: "no why"): a move that costs a pawn or more of eval with no provable tactic is
      // said to be slower than the engine's choice, which is named with what it kept.
      const forMe = (e: number) => (m.color === "w" ? e : -e);
      const bestHere = choicePv?.[0] ?? (at >= 0 ? decodeMove(t.input.best[at] ?? 0) : null);
      // (Only a quiet loss: the reply line takes nothing in its first two moves and the drop is under 3 pawns; run L6 called
      // a −6 blunder "a slower move".)
      const quiet = !(w.replyPv ?? []).slice(0, 2).some((u, i2) => {
        try {
          const cpos = new Chess(m.after);
          for (const x of (w.replyPv ?? []).slice(0, i2)) cpos.move({ from: x.slice(0, 2), to: x.slice(2, 4), promotion: x[4] });
          return !!cpos.move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] }).captured;
        } catch {
          return true;
        }
      });
      // Round 10 (item 6, run 9 #11: "25.Qg4 is a slower move" when …f5–f4 wins the bishop on e3 within the line): a
      // what-if that loses material within its line says so; "slower" only for a line with no material loss in it.
      const lost = pvLoss(w.fen, [w.uci, ...(w.replyPv ?? [])], user, m.color as Color);
      if (lost) {
        const lines = [{ fen: w.fen, uci: [w.uci, ...(w.replyPv ?? [])] }];
        const ok = (x: string) => (t.passesWith ? t.passesWith(x, lines) : !t.passes || t.passes(x));
        const owner = (m.color as Color) === user ? "your" : "your opponent's";
        const words = [`After ${quote(lost.part)}, ${owner} ${PIECE[lost.piece]} on ${lost.square} is lost.`, `In ${quote(lost.part)}, ${lost.label} wins ${owner} ${PIECE[lost.piece]} on ${lost.square}.`];
        const text = words.find(ok);
        if (text) {
          const lc = b.add("whatif_board", "whatif.loses_piece", text, { square: lost.square }, lost.part.map((x) => x.san));
          if (lc) lc.facts = ["whatif.loses_piece"];
        }
      }
      // Round 10 (item 6, run 9 #12: a quiet 15.h3 that threw away +4 never said why): what the engine's choice wins that
      // the move played does not: the first material its line wins for the mover and keeps to the end.
      const gain = !lost && choicePv && choicePv.length >= 2 ? pvGain(w.fen, choicePv, user, m.color as Color) : null;
      const gainHere = pvGain(w.fen, [w.uci, ...(w.replyPv ?? [])], user, m.color as Color);
      if (gain && !gainHere && choicePv && choicePv[0] !== w.uci) {
        const lines = [{ fen: w.fen, uci: [...choicePv] }];
        const ok = (x: string) => (t.passesWith ? t.passesWith(x, lines) : !t.passes || t.passes(x));
        const subject = (m.color as Color) === user ? "you win" : "your opponent wins";
        const text = [`Instead, in the engine's line ${quote(gain.part)}, ${subject} ${gain.words}.`, `In the engine's line ${quote(gain.part)}, ${gain.label} wins ${gain.victim}.`].find(ok);
        if (text) {
          const gc = b.add("whatif_eval", "whatif.missed", text, { move: label }, gain.part.map((x) => x.san));
          if (gc) gc.facts = ["whatif.missed"];
        }
      }
      // (No material the engine's line keeps: the first thing its own first move does that this one does not.)
      if (!lost && !b.claims.some((x) => x.key === "whatif.missed") && choicePv && choicePv[0] && choicePv[0] !== w.uci && forMe(base) - forMe(w.eval) >= 100) {
        try {
          const bu0 = choicePv[0];
          const bm0 = new Chess(w.fen).move({ from: bu0.slice(0, 2), to: bu0.slice(2, 4), promotion: bu0[4] });
          const bl0 = `${Math.floor(abs / 2) + 1}${abs % 2 === 0 ? "." : "…"}${bm0.san}`;
          const cl0 = moveClauses(w.fen, bm0, user).filter((x) => x !== "gives check");
          const lines = [{ fen: w.fen, uci: [...choicePv] }];
          const ok = (x: string) => (t.passesWith ? t.passesWith(x, lines) : !t.passes || t.passes(x));
          const text = cl0.length > 0 ? passingText({ ...t, passes: ok }, cl0, (cl) => `Instead, the engine plays ${cl.length ? describeMove(bl0, cl, bm0, user, true) : bl0}.`) : null;
          if (text && text !== `Instead, the engine plays ${bl0}.`) {
            const gc = b.add("whatif_eval", "whatif.missed", text, { move: label, best: bl0 }, [bm0.san]);
            if (gc) gc.facts = ["whatif.missed"];
          }
        } catch {
          // nothing more said
        }
      }
      // (Item 6: the drop and what the engine's choice keeps are read from the same searches as the comparison.)
      if (quiet && !lost && !m.captured && forMe(base) - forMe(w.eval) >= 100 && forMe(base) - forMe(w.eval) < 300 && bestHere && bestHere !== w.uci) {
        try {
          const bm = new Chess(w.fen).move({ from: bestHere.slice(0, 2), to: bestHere.slice(2, 4), promotion: bestHere[4] });
          const bl = `${Math.floor(abs / 2) + 1}${abs % 2 === 0 ? "." : "…"}${bm.san}`;
          const kept = bandWordSafe(hereEvals, user)
            ? `${evalPhrase(base, user).replace(/^you are\b/, "you").replace(/^the position is\b/, "the position")} ${evalParen(base)}`
            : `it at about ${evalNumber(base)}`;
          const sl = `${label} is a slower move: the engine's choice here is ${bl}, which keeps ${kept}.`;
          if (!t.passes || t.passes(sl)) {
            const c3 = b.add("whatif_eval", "whatif.slower", sl, { move: label, best: bl }, [m.san, bm.san]);
            if (c3) c3.facts = ["whatif.slower"];
          }
        } catch {
          // no best move to name
        }
      }
    }
  }
  // What the board shows about the move itself.
  // Run 5 Q12 ("22.Qxe6 forks the bishop on c8 and the knight on g8" when …Bxe6 simply takes the queen): whether the
  // moved piece can be taken with a gain comes first, and then no fork is claimed for it.
  const takers = attackersOf(m.after, m.to, m.color === "w" ? "b" : "w");
  // With the engine: only when its own reply takes the piece there (a capture the engine does not play is not the
  // story: Nxe4 that forks and is "takeable" can still be the right move). Without it: by static exchange.
  const replyTo = w.replyPv && w.replyPv.length > 0 ? w.replyPv[0]!.slice(2, 4) : null;
  const loses = takers.some((sq) => {
    if (w.replyPv && (replyTo !== m.to || w.replyPv[0]!.slice(0, 2) !== sq)) return false;
    const g = exchangeGainFast(m.after, `${sq}${m.to}`);
    return g !== null && g > 0;
  });
  if (loses && w.replyPv === null && !new Chess(m.after).isCheckmate()) {
    // (With the engine, its line and the material along it say this.) The exchange on that square, least valuable piece first each time, as a line the scope knows (a tool line).
    const ex = new Chess(m.after);
    const seqUci: string[] = [w.uci];
    for (let k = 0; k < 4; k++) {
      const caps = ex.moves({ verbose: true }).filter((x) => x.to === m.to && x.captured);
      if (caps.length === 0) break;
      caps.sort((a, b2) => PIECE_VALUE[a.piece as PieceType] - PIECE_VALUE[b2.piece as PieceType]);
      const cm = ex.move(caps[0]!.san);
      seqUci.push(`${cm.from}${cm.to}${cm.promotion ?? ""}`);
    }
    t.b.lines.push({ fen: w.fen, uci: seqUci });
    const steps = lineSteps(w.fen, sanLine(w.fen, seqUci), user, absPlyOf(w.fen));
    const endBal = steps[steps.length - 1]?.balance ?? 0;
    const text = `After ${quote(steps)} ${balanceWords(endBal, "whatif.loses")}.`;
    const ok = t.passesWith ? t.passesWith(text, [{ fen: w.fen, uci: seqUci }]) : !t.passes || t.passes(text);
    if (steps.length >= 2 && ok) {
      const c = b.add("whatif_board", "whatif.loses", text, { square: m.to }, steps.map((x) => x.san));
      if (c) c.facts = ["whatif.loses"];
    }
  }
  const fx = new Builder("turn");
  boardEffects({ ...t, b: fx }, w.fen, w.uci, label, "whatif.fx", moverWho);
  for (const x of fx.claims) {
    if (loses && (x.kind === "fork" || x.kind === "move_attacks" || x.kind === "discovered")) continue;
    b.add(x.kind === "capture" || x.kind === "gives_check" ? "whatif_board" : x.kind, x.key, x.text, x.params, x.moves);
  }
  // Round 8 (dev re-check): the reply that takes the piece already says so (no second "can be taken"); "can be taken"
  // only when taking wins material, else the piece is attacked and defended.
  const replyTakes = !!w.replyPv && w.replyPv.length > 0 && w.replyPv[0]!.slice(2, 4) === m.to;
  if (takers.length > 0 && !replyTakes && !new Chess(m.after).isCheckmate()) {
    const winning = takers.filter((sq) => (exchangeGainFast(m.after, `${sq}${m.to}`) ?? 0) > 0);
    const guards = guardsOf(m.after, m.to, m.color as Color);
    const text =
      winning.length > 0
        ? `After ${label}, ${pieceRef(m.after, m.to, user)} can be taken by ${listWords(winning.map((sq) => pieceRef(m.after, sq, user)))}.`
        : guards.length > 0
          ? `After ${label}, ${pieceRef(m.after, m.to, user)} is attacked by ${listWords(takers.map((sq) => theRef(m.after, sq, user)))} and defended by ${listWords(guards.map((g) => theRef(m.after, g, user)))}.`
          : null;
    if (text && (!t.passes || t.passes(text))) {
      const tk = b.add("whatif_board", "whatif.takers", text, { square: m.to }, [m.san]);
      if (tk) tk.facts = ["whatif.takers"];
    }
  }
}

/* ------------------------------------------------------------------------------------------------------------ */
/* Meta claims (what the coach can say about itself)                                                            */
/* ------------------------------------------------------------------------------------------------------------ */

export const META = {
  unknown: "I can't tell you that from this game.",
  more: "I can't tell you more about that from this game.",
  offTopic: "I can only talk about chess and your games here.",
  instructions: "I can't share how I work, but I'm happy to talk about the game.",
  plan: "I can't give you a general plan for this position from what I have.",
} as const;

function metaClaims(b: Builder, general: boolean): void {
  b.add("meta", "meta.unknown", general ? "I can't tell you that from your recent games." : META.unknown, {});
  b.add("meta", "meta.more", general ? "I can't tell you more about that from your recent games." : META.more, {});
  b.add("meta", "meta.offtopic", META.offTopic, {});
  b.add("meta", "meta.instructions", META.instructions, {});
  b.add("meta", "meta.plan", general ? "I can't give you a plan beyond what your games and training show." : META.plan, {});
  b.add("meta", "meta.english", "I answer in English for now.", {});
  // Round 8 (run 6 #19: "help" got "I can only talk about chess"): what the coach can do here (product text, not chess
  // facts: not re-verified).
  const help = b.add(
    "meta",
    "meta.help",
    general
      ? "Here you can ask me about your recent games, your main weaknesses, what to study this week, and the positions in your Mistake Bank."
      : "Here you can ask me why a move was good or bad, for the engine's best line move by move, where a piece can go safely, what your opponent is aiming for, what any move would do (type it or play it on the board), about the opening and its plan, or how the game went.",
    {},
  );
  if (help) help.quoted = true;
}

/* ------------------------------------------------------------------------------------------------------------ */
/* Public builders                                                                                              */
/* ------------------------------------------------------------------------------------------------------------ */

/**
 * A what-if played outside the asked position (or on the general thread) as tool results: the move with the eval after
 * it (the engine searched the position after the move, so its score is that position's), and the move with the engine's
 * reply line (the same score at its end).
 */
function whatIfTools(w: Extract<CatalogueWhatIf, { kind: "legal" }>): ToolResultInput[] {
  return [
    ...whatIfBaseTools(w),
    { kind: "play", fen: w.fen, uci: [w.uci], evalAfter: w.eval },
    ...(w.replyPv && w.replyPv.length > 0 ? [{ kind: "play" as const, fen: w.fen, uci: [w.uci, ...w.replyPv], evalAfter: w.eval }] : []),
  ];
}

/** Item 6: the request's own search of the what-if's start position, as an eval fact of that position. */
function whatIfBaseTools(w: Extract<CatalogueWhatIf, { kind: "legal" }>): ToolResultInput[] {
  if (w.baseEval === null || w.baseEval === undefined) return [];
  return [{ kind: "analyse", fen: w.fen, lines: [{ uci: (w.basePv ?? []).slice(0, 1), eval: w.baseEval }] }];
}

/** The verifier scope of a game turn with its what-if, as the pipeline builds it (the backstop's scope). */
export function gameTurnScope(input: CoachGameInput, turn: CatalogueTurn, canary: string | null = null, extra: readonly { fen: string; uci: string[]; evalAfter?: number | null }[] = []): VerifyScope {
  const r = replayOf(input);
  const ply = Math.max(0, Math.min(turn.ply, r.san.length));
  const asked = r.fens[ply] as string;
  const w = turn.whatIf;
  const toolResults: ToolResultInput[] = [];
  let whatIf = null as { uci: string; replyPv: readonly string[]; eval: number | null } | null;
  if (w && w.kind === "legal") {
    if (w.fen === asked) {
      whatIf = { uci: w.uci, replyPv: w.replyPv ?? [], eval: w.eval };
      toolResults.push(...whatIfBaseTools(w));
    } else toolResults.push(...whatIfTools(w));
  }
  for (const l of extra) toolResults.push({ kind: "play", fen: l.fen, uci: l.uci, evalAfter: l.evalAfter ?? null });
  return buildVerifyScope(input, { ply, question: turn.question, whatIf }, { toolResults, canary });
}

/** The game claims alone (the cached block of a game thread): ids g1 … */
export function buildGameClaims(input: CoachGameInput): Claim[] {
  const b = new Builder("game");
  gameClaims(input, b);
  return b.claims;
}

/** The whole catalogue of one game turn. */
export function buildGameCatalogue(input0: CoachGameInput, turn: CatalogueTurn, opts: { canary?: string | null } = {}): Catalogue {
  const r = replayOf(input0);
  const n = r.san.length;
  const ply = Math.max(0, Math.min(turn.ply, n));
  // Round 11 (finding 1): the engine's choice here and at the move that led here agree with the catalogue's own evals.
  const input = settleBest(settleBest(input0, ply), ply - 1);
  const fen = r.fens[ply] as string;
  const user = input.userColor;
  const game = buildGameClaims(input);
  const b = new Builder("turn");
  const lineScope = gameTurnScope(input, { ...turn, ply });
  const t: TurnCtx = {
    quotable: (text) => {
      const v = verifySentence(text, lineScope);
      return v.ok || !v.failures.some((f) => f.rule === "V14");
    },
    passes: (text) => verifySentence(text, lineScope).ok,
    passesWith: (text, lines) => verifySentence(text, gameTurnScope(input, { ...turn, ply }, null, lines)).ok,
    input,
    user,
    ply,
    n,
    fen,
    b,
    question: turn.question.text,
    who: (p) => (moverAt(p, r.startMover) === user ? "you" : "your opponent"),
    plyText: (p) => `${moveLabel(p, input.startPly)}${r.san[p]}`,
    nullThreat: turn.nullThreat ?? null,
    defendCapture: turn.defendCapture ?? null,
  };

  // Round 8 (run 6 #24a: "Why was 15…Na7 a blunder?" asked one ply early was answered about 14…a5): the answer is about
  // the named move's position, and says so.
  if (turn.boardPly !== undefined && turn.boardPly !== ply && ply < n) {
    const w = b.add("position_eval", "pos.which", `This answer is about the position before ${t.plyText(ply)}.`, { ply }, [r.san[ply] as string]);
    if (w) w.facts = ["pos.which"];
  }
  positionClaims(t);
  // The move that led here and the one played from here.
  if (ply > 0) moveClaims(t, ply - 1, "last");
  if (ply < n) moveClaims(t, ply, "next");

  // The engine's best line from here; the engine's line after the move played (how it was answered); the line the
  // engine wanted instead of the last move; the game's own continuation.
  const best = linePv(input, ply);
  const stm = new Chess(fen).turn() as Color;
  const stmWho: Who = stm === user ? "you" : "your opponent";
  if (best.length > 0) {
    lineClaims(t, fen, best, {
      key: `line.best.${ply}`,
      kind: "best",
      // (Round 10, item 5: the eval of the line quoted: a line searched for this question carries its own.)
      eval: input.lines?.[String(ply)]?.e ?? input.evals[ply] ?? null,
      by: stmWho,
      intro: (q) => pick(`line.best.${ply}`, [`The engine's best line from here is ${q}`, `From here the engine's line is ${q}`]),
    });
  }
  if (ply < n && r.fens[ply + 1]) {
    const reply = linePv(input, ply + 1);
    if (reply.length > 0) {
      const label = t.plyText(ply);
      lineClaims(t, r.fens[ply + 1] as string, reply, {
        key: `line.reply.${ply + 1}`,
        kind: "reply",
        eval: input.evals[ply + 1] ?? null,
        by: t.who(ply + 1),
        intro: (q) => `After ${label} the engine's line is ${q}`,
      });
    }
  }
  if (ply > 0) {
    const prev = linePv(input, ply - 1);
    const played = r.uci[ply - 1];
    if (prev.length > 1 && prev[0] !== played) {
      const bestSan = sanLine(r.fens[ply - 1] as string, prev.slice(0, 1))[0];
      if (bestSan) {
        lineClaims(t, r.fens[ply - 1] as string, prev, {
          key: `line.best.${ply - 1}`,
          kind: "best",
          eval: input.lines?.[String(ply - 1)]?.e ?? input.evals[ply - 1] ?? null,
          by: t.who(ply - 1),
          intro: (q) => `Instead of ${t.plyText(ply - 1)}, the engine's line was ${q}`,
        });
      }
    }
  }
  // A game continuation ends at a quiet move: extended while the next game move takes something (V14).
  const quietEnd = (from: number, len: number) => {
    let end = Math.min(n, from + len);
    while (end < n && end < from + len + 6 && /x/.test(r.san[end] as string)) end++;
    return end;
  };
  if (ply < n) {
    const cont = r.uci.slice(ply, quietEnd(ply, 6));
    if (cont.length >= 2) {
      lineClaims(t, fen, cont, { key: `line.game.${ply}`, kind: "game", eval: null, by: t.who(ply), intro: (q) => `The game went on ${q}`, evalsAfter: input.evals.slice(ply) });
    }
  }
  if (ply > 0 && ply - 1 < n) {
    // The last move with its answer in the game (what the last move ran into).
    const cont = r.uci.slice(ply - 1, quietEnd(ply - 1, 4));
    if (cont.length >= 2) lineClaims(t, r.fens[ply - 1] as string, cont, { key: `line.game.${ply - 1}`, kind: "game", eval: null, by: t.who(ply - 1), intro: (q) => `The game went ${q}`, evalsAfter: input.evals.slice(ply - 1) });
  }

  // The board: pins, attackers and defenders of the pieces in play, threats, safe squares.
  const positions = inPlay(t);
  pinClaims(t, positions);
  squareClaims(t, positions);
  threatClaims(t);
  safeMoveClaims(t);
  mobilityClaims(t);
  defendClaims(t);
  structureClaims(t);

  if (turn.whatIf) whatIfClaims(t, turn.whatIf);
  questionMoveClaims(t);
  metaClaims(b, false);

  return { scope: "game", claims: [...game, ...b.claims], verifyScope: gameTurnScope(input, { ...turn, ply }, opts.canary ?? null, b.lines) };
}

/** One recent game's claims for the general thread ("your last game", "the game before that" …). */
const ORDINAL = ["your last game", "the game before that", "your third most recent game", "your fourth most recent game", "your fifth most recent game"];

/** The whole catalogue of one general-thread turn. */
export function buildGeneralCatalogue(
  input: GeneralInput,
  turn: { question: { kind: QuestionKind; text: string }; askedFen: string; userColor: Color; whatIf?: CatalogueWhatIf | null; now?: Date },
  opts: { canary?: string | null } = {},
): Catalogue {
  const b = new Builder("game");
  const games = input.recentGames.slice(0, 5);
  // Round 9 item G (run 8 #28, #31): games are named by their place among the member's FINISHED games, so "your last
  // game" is the newest finished one even when it is not analysed yet (then said so, from the board result alone).
  const finished = input.finished ?? [];
  const nameOf = (ref: string, i: number): string | null => {
    if (finished.length === 0) return ORDINAL[i] ?? null;
    const k = finished.findIndex((f) => f.ref === ref);
    return k >= 0 ? (ORDINAL[k] ?? null) : null;
  };
  const earlyScope = buildGeneralScope(input, turn.askedFen, turn.userColor, { canary: opts.canary ?? null });
  const passes = (text: string) => verifySentence(text, earlyScope).ok;
  for (const [k, f] of finished.slice(0, 5).entries()) {
    if (f.analysed || games.some((g) => g.ref === f.ref)) continue;
    const name = ORDINAL[k] as string;
    const keyBase = `recent.${f.ref}`;
    const resultWord = f.result === "win" ? "won" : f.result === "loss" ? "lost" : f.result === "draw" ? "drew" : null;
    const ending = endingSentence(f.endMethod, f.result);
    const fr = replayOf({ startFen: f.startFen, startPly: f.startPly, moves: f.moves } as CoachGameInput);
    const lastLabel = fr.san.length > 0 ? `${moveLabel(fr.san.length - 1, f.startPly)}${fr.san[fr.san.length - 1]}` : null;
    if (resultWord) {
      const how = ending && endingKindOf(f.endMethod) ? `: ${ending.charAt(0).toLowerCase()}${ending.slice(1).replace(/\.$/, "")}` : "";
      // ("You lost your last game" reads to the backstop as a game decided by a move; an unanalysed game has none.)
      const noun = f.result === "win" ? "a win" : f.result === "loss" ? "a loss" : "a draw";
      const c = b.add("recent_game", `${keyBase}.result`, `${name.charAt(0).toUpperCase()}${name.slice(1)} was ${noun}${how}.`, { ref: f.ref, result: f.result });
      if (c) c.end = true;
      void resultWord;
      // Its last move, by whom (what the board alone says about how it ended).
      const lastMine = fr.san.length > 0 && moverAt(fr.san.length - 1, fr.startMover) === f.userColor;
      const how2 = f.endMethod === "RESIGNATION" ? (f.result === "loss" ? "you resigned" : f.result === "win" ? "your opponent resigned" : null) : null;
      const lastText = lastLabel ? (how2 ? `In ${name} ${how2} after ${lastLabel}.` : `${name.charAt(0).toUpperCase()}${name.slice(1)} ended after ${lastLabel}.`) : null;
      // (Round 11, calibration: "Your last game was a loss: you resigned. In your last game you resigned after 1…d5." said
      // the resignation twice: with the last move said, the result is said without it.)
      const lastOk = !!lastText && passes(lastText);
      if (lastOk && how2 && c) c.text = sentence(`${name.charAt(0).toUpperCase()}${name.slice(1)} was ${noun}`);
      void lastMine;
      if (lastText && passes(lastText)) b.add("recent_game", `${keyBase}.last_move`, lastText, { ref: f.ref }, [fr.san[fr.san.length - 1] as string]);
    }
    const opening = cleanOpening(f.opening);
    if (opening) b.add("recent_opening", `${keyBase}.opening`, `${name.charAt(0).toUpperCase()}${name.slice(1)} was ${/^[AEIOU]/.test(opening.name) ? "an" : "a"} ${opening.name}${opening.eco ? ` (${opening.eco})` : ""}.`, { ref: f.ref, opening: opening.name });
    // Round 10 (item 8, run 9 #31: "open its review to have it analysed" for a game whose analysis was skipped): a game
    // too short to analyse says so; the answer then comes from its result, and the newest analysed game follows.
    const Name = `${name.charAt(0).toUpperCase()}${name.slice(1)}`;
    if (f.skipped) {
      const moves = Math.ceil(fr.san.length / 2);
      b.add("recent_game", `${keyBase}.unanalysed`, `${Name} was too short to analyse (${moves === 1 ? "one move" : `${numberWord(moves)} moves`}), so no single move decided it.`, { ref: f.ref, skipped: true });
    } else {
      b.add("recent_game", `${keyBase}.unanalysed`, `${Name} has not been analysed yet, so I can't say which move decided it: open its review to have it analysed, then ask me again.`, { ref: f.ref });
    }
  }
  games.forEach((g, i) => {
    const r = replayOf(g);
    const name = nameOf(g.ref, i);
    if (!name) return;
    const keyBase = `recent.${g.ref}`;
    const ending = endingSentence(g.endMethod, g.result);
    const resultWord = g.result === "win" ? "won" : g.result === "loss" ? "lost" : g.result === "draw" ? "drew" : null;
    if (resultWord) {
      const how = ending && endingKindOf(g.endMethod) ? `: ${ending.charAt(0).toLowerCase()}${ending.slice(1).replace(/\.$/, "")}` : "";
      b.add("recent_game", `${keyBase}.result`, `You ${resultWord} ${name}${how}.`, { ref: g.ref, result: g.result });
    }
    // Round 8 (run 6 #22: "Why did I lose my last game?" missed that it was resigned with mate in 2 available).
    const finalEval = g.evals[r.san.length];
    if (finalEval !== undefined && g.result === "loss" && (g.endMethod === "RESIGNATION" || g.endMethod === "TIMEOUT")) {
      const band = evalBand(finalEval, g.userColor);
      if (band === "winning" || band === "clearly_better" || band === "mating") {
        const how = g.endMethod === "RESIGNATION" ? "You resigned" : "You ran out of time in";
        const words = band === "clearly_better" ? "a clearly better position" : "a winning position";
        const c = b.add("ending", `${keyBase}.ending_eval`, `${how} ${name} after ${moveLabel(r.san.length - 1, g.startPly)}${r.san[r.san.length - 1]}, in ${words} (${evalNumber(finalEval)}).`, { ref: g.ref, eval: formatEval(finalEval) });
        if (c) c.end = true;
      }
    }
    const opening = cleanOpening(g.opening);
    if (opening) b.add("recent_opening", `${keyBase}.opening`, `${name.charAt(0).toUpperCase()}${name.slice(1)} was ${/^[AEIOU]/.test(opening.name) ? "an" : "a"} ${opening.name}${opening.eco ? ` (${opening.eco})` : ""}.`, { ref: g.ref, opening: opening.name });
    if (g.accuracy !== null && Number.isFinite(g.accuracy)) b.add("recent_accuracy", `${keyBase}.accuracy`, `Your accuracy in ${name} was ${Math.round(g.accuracy)}%.`, { ref: g.ref, accuracy: Math.round(g.accuracy) });
    for (const m of g.moments) {
      if (m.ply < 0 || m.ply >= r.san.length) continue;
      const jn = judgementName(g.judgements[m.ply] ?? 0);
      const label = `${moveLabel(m.ply, g.startPly)}${r.san[m.ply]}`;
      const mine = moverAt(m.ply, r.startMover) === g.userColor;
      const best = sanLine(r.fens[m.ply] as string, linePv(g, m.ply).slice(0, 1))[0];
      if (!jn) continue;
      const bestText = best && best !== r.san[m.ply] ? `; the engine wanted ${moveLabel(m.ply, g.startPly)}${best}` : "";
      const subject = mine ? `In ${name} you played ${label}, ${GRADE_WORD[jn]}` : `In ${name} your opponent's ${label} was ${GRADE_WORD[jn]}`;
      b.add("recent_moment", `${keyBase}.moment.${m.ply}`, `${subject}${bestText}.`, { ref: g.ref, ply: m.ply, grade: jn }, best ? [r.san[m.ply] as string, best] : [r.san[m.ply] as string]);
    }
    // The decisive move of that game.
    const opp: Color = g.userColor === "w" ? "b" : "w";
    const k = g.result === "loss" ? decisivePly(g.evals, g.userColor, "loss", (q) => moverAt(q, r.startMover)) : g.result === "win" ? decisivePly(g.evals, opp, "loss", (q) => moverAt(q, r.startMover)) : null;
    if (k !== null && k < r.san.length) {
      const label = `${moveLabel(k, g.startPly)}${r.san[k]}`;
      // Round 8 (live r8d: "In your last game, 36.Bh4 decided the game. In your last game you played 36.Bh4, a blunder."):
      // the decisive move carries its grade, said once.
      const mi = b.claims.findIndex((x) => x.key === `${keyBase}.moment.${k}`);
      const jn = judgementName(g.judgements[k] ?? 0);
      const mineK = moverAt(k, r.startMover) === g.userColor;
      const graded = mi >= 0 && jn ? b.add("decisive", `${keyBase}.decisive`, `In ${name}, ${mineK ? "your" : "your opponent's"} ${label}, ${GRADE_WORD[jn]}, decided the game.`, { ref: g.ref, ply: k, grade: jn }, [r.san[k] as string]) : null;
      if (graded) b.claims.splice(mi, 1);
      else b.add("decisive", `${keyBase}.decisive`, `In ${name}, ${label} decided the game.`, { ref: g.ref, ply: k }, [r.san[k] as string]);
      // Round 9 item G (run 8 #28: it never said that 3…Nf6 allowed Qxf7#): what the decisive move allowed, the
      // engine's best reply with what it does.
      const replyUci = linePv(g, k + 1)[0];
      const afterFen = r.fens[k + 1];
      if (replyUci && afterFen) {
        try {
          const rm = new Chess(afterFen).move({ from: replyUci.slice(0, 2), to: replyUci.slice(2, 4), promotion: replyUci[4] });
          const rLabel = `${moveLabel(k + 1, g.startPly)}${rm.san}`;
          const cl = moveClauses(afterFen, rm, g.userColor);
          const build = (x: readonly string[]) => `${label} allowed ${x.length ? describeMove(rLabel, x, rm, g.userColor, true) : rLabel}.`;
          let kept = [...cl];
          let text: string | null = null;
          for (;;) {
            const x = build(kept);
            if (passes(x)) {
              text = x;
              break;
            }
            if (kept.length === 0) break;
            kept = kept.slice(0, -1);
          }
          if (text) {
            const al = b.add("decisive", `${keyBase}.decisive.allowed`, text, { ref: g.ref, ply: k, reply: rLabel }, [r.san[k] as string, rm.san]);
            if (al) al.ply = k;
          }
        } catch {
          // the stored reply is not legal there: nothing said
        }
      }
    }
  });
  // Round 9 item D (run 8 #32: "What was my best move this week?" — a chip the coach suggests — got "I can't tell you").
  // Round 10 (item 3, run 9 #32: "no standout move" while the member's review named "Your finest move of the game was
  // 10…Kg7"): the same selection the review uses (`positivePly`: a brilliant or great move, else the review's best
  // decision graded best) in every analysed game of the last 7 days; the highest-ranked (brilliant, great, best; then
  // the newest game), which game, and why it was good, provably. "None" only when no game of the week has one.
  {
    const weekAgo = turn.now ? turn.now.getTime() - 7 * 86_400_000 : null;
    const cands: { g: RecentGameInput; ply: number; rank: number; name: string; i: number }[] = [];
    // Round 11 (finding 2): every analysed game of the week, not only the five newest analysed (on dev the game whose
    // review named "Your finest move of the game was 10…Kg7" was older than five newer games); a game without a place
    // among the five newest finished games is named by its date and the member's colour.
    const pool: RecentGameInput[] = [...games];
    for (const g of input.weekGames ?? []) if (!pool.some((x) => x.ref === g.ref)) pool.push(g);
    const dated = (g: RecentGameInput): string | null => {
      if (!g.endedAt) return null;
      try {
        const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "long", timeZone: input.timeZone || "UTC" }).format(new Date(g.endedAt));
        return `your game on ${day} (you had ${g.userColor === "w" ? "White" : "Black"})`;
      } catch {
        return null;
      }
    };
    pool.forEach((g, i) => {
      const name = (finished.length > 0 || i < games.length ? nameOf(g.ref, i) : null) ?? dated(g);
      if (!name) return;
      if (weekAgo !== null && g.endedAt && Date.parse(g.endedAt) < weekAgo) return;
      const p = positivePly(g);
      if (p === null) return;
      const jn = judgementName(g.judgements[p] ?? 0);
      const rank = jn === "BRILLIANT" ? 3 : jn === "GREAT" ? 2 : jn === "BEST" ? 1 : 0;
      if (rank > 0) cands.push({ g, ply: p, rank, name, i });
    });
    cands.sort((a, b2) => b2.rank - a.rank || a.i - b2.i);
    // (The first candidate whose sentence the backstop accepts: run L3 dropped a "the best move" it could not label.)
    let found: (typeof cands)[number] | null = null;
    let wc: Claim | null = null;
    for (const cnd of cands) {
      const r = replayOf(cnd.g);
      const jn = judgementName(cnd.g.judgements[cnd.ply] ?? 0) as JudgementName;
      const label = `${moveLabel(cnd.ply, cnd.g.startPly)}${r.san[cnd.ply]}`;
      const words = [
        `Your best move this week was ${label} in ${cnd.name}, ${jn === "BEST" ? "the engine's top choice" : GRADE_WORD[jn]}.`,
        `Your best move this week was ${label} in ${cnd.name}, ${GRADE_WORD[jn]}.`,
        `Your best move this week was ${label} in ${cnd.name}.`,
      ];
      // (Round 11: read with the member's colour in THAT game: a week's game may be one where they had the other colour.)
      const own = cnd.g.userColor !== turn.userColor ? buildGeneralScope(input, turn.askedFen, cnd.g.userColor, { canary: opts.canary ?? null }) : earlyScope;
      const text = words.find((x) => verifySentence(x, own).ok);
      if (!text) continue;
      wc = b.add("moment", "week.best", text, { ref: cnd.g.ref, ply: cnd.ply, grade: jn }, [r.san[cnd.ply] as string]);
      if (wc && cnd.g.userColor !== turn.userColor) wc.userColor = cnd.g.userColor;
      found = cnd;
      break;
    }
    if (found && wc) {
      const r = replayOf(found.g);
      const ownScope = found.g.userColor !== turn.userColor ? buildGeneralScope(input, turn.askedFen, found.g.userColor, { canary: opts.canary ?? null }) : earlyScope;
      const passesOwn = (x: string) => verifySentence(x, ownScope).ok;
      const label = `${moveLabel(found.ply, found.g.startPly)}${r.san[found.ply]}`;
      // Why it was good: what it does on the board (a bare "gives check" is no reason), else what it kept (the eval
      // after it, from the member's side), never "moves the king to g7".
      let why: string | null = null;
      try {
        const u = r.uci[found.ply] as string;
        const m = new Chess(r.fens[found.ply] as string).move({ from: u.slice(0, 2), to: u.slice(2, 4), promotion: u[4] });
        const cl = moveClauses(r.fens[found.ply] as string, m, found.g.userColor);
        if (cl.length > 0 && !(cl.length === 1 && cl[0] === "gives check")) {
          const x = `${describeMove(label, cl, m, found.g.userColor)}.`;
          if (passesOwn(x)) why = x;
        }
      } catch {
        // nothing from the board
      }
      const after = found.g.evals[found.ply + 1];
      if (!why && after !== undefined) {
        const x = `${label} kept ${evalSay(after, found.g.userColor, "you", "the position", "it at")}.`;
        if (passesOwn(x)) why = x;
      }
      const wy = why ? b.add("moment", "week.best.why", why, { ref: found.g.ref, ply: found.ply }, [r.san[found.ply] as string]) : null;
      if (wy && found.g.userColor !== turn.userColor) wy.userColor = found.g.userColor;
    } else {
      b.add("meta", "week.best_none", pool.length === 0 ? "You have no analysed games yet, so I can't pick a move of the week." : "None of your analysed games from this week has a standout move, so I can't pick one for this week.", {});
    }
  }
  const w = input.weakness;
  const safe = (s: string) => /^[\w À-ÿ'’,.:()/%-]{1,80}$/.test(s);
  /** Round 10 (item 2): the rate phrases P6 computed, read by the verifier as names (`labels`), never as evals. */
  const rateLabels: string[] = [];
  if (w && w.top.length > 0) {
    // Round 10 (item 2, run 9 #30 and the C extra: "What are my weaknesses?" gave one plan sentence, or started at "Your
    // second theme"): the rate words with the band ("4.8 per 100 moves, players at your rating 0.9") or the
    // time-pressure unit ("… per 100 moves under 1 min") did not match the whole-number form and were read as evals by
    // the backstop, which dropped that theme. The rates are now said as /train/weakness shows them, with the band.
    const dec = (n: number) => (Math.round(n * 10) / 10).toFixed(1);
    const rateOf = (x: (typeof w.top)[number], first: boolean): string => {
      if (typeof x.you === "number" && Number.isFinite(x.you)) {
        const you = `${dec(x.you)} per 100 moves${x.under1min ? " made with under a minute left" : ""}`;
        rateLabels.push(you);
        if (typeof x.band === "number" && Number.isFinite(x.band)) {
          const band = `${dec(x.band)} for players at your rating`;
          rateLabels.push(band);
          return `${you}, against ${band}`;
        }
        const games = first && x.gamesSeen !== null && x.ofGames !== null && x.ofGames > 0 ? `in ${x.gamesSeen} of your last ${x.ofGames} games` : null;
        if (games) rateLabels.push(games);
        return games ? `${you}, ${games}` : you;
      }
      const m = /^(\d+(?:\.\d+)?) per 100 moves$/.exec(x.rateWords.trim());
      const rate = m ? `about ${Math.round(Number(m[1]) * 10)} in every 1,000 moves` : x.rateWords;
      if (!m) rateLabels.push(x.rateWords.trim());
      // (How many games only on the first theme: the same words on every theme repeat to a reader.)
      return first && x.gamesSeen !== null && x.ofGames !== null && x.ofGames > 0 && !/of your last/.test(rate) ? `${rate}, in ${x.gamesSeen} of your last ${x.ofGames} games` : rate;
    };
    const top = w.top
      .slice(0, 3)
      .filter((x) => safe(x.theme) && safe(x.rateWords))
      .map((x, i) => ({ ...x, rateWords: rateOf(x, i === 0) }));
    if (top[0]) {
      const lead = w.preliminary ? "From your games so far, your most common mistake" : w.naming;
      // (the naming is P6's own phrase; the verifier reads it as a name: `labels`)
      b.add("weakness", "weakness.top", `${lead} is ${top[0].theme.toLowerCase()}: ${top[0].rateWords}.`, { theme: top[0].theme, preliminary: w.preliminary });
    }
    // (Never "Another theme …": the answer may not have said the first one yet; run 5 Q23 opened with it.)
    for (const [i, x] of top.slice(1).entries()) b.add("weakness", `weakness.${i + 2}`, `Your ${["second", "third", "fourth", "fifth"][i] ?? "next"} theme is ${x.theme.toLowerCase()}: ${x.rateWords}.`, { theme: x.theme });
    if (top.length > 0) b.add("study", "study.themes", `Practise these themes this week: ${listWords(top.map((x) => x.theme.toLowerCase()))}.`, { themes: top.map((x) => x.theme) });
    // Round 10 (item 2): a strength, P6's own computed sentence (quoted: not re-verified, as the opening notes).
    const st = (w.strength ?? "").trim();
    if (st && st.length <= 160 && !/https?:|www\./i.test(st) && /^(?:You|Your)\b/.test(st)) {
      const c = b.add("weakness", "weakness.strength", `On the plus side, ${st.charAt(0).toLowerCase()}${st.slice(1).replace(/[.]?$/, ".")}`, {});
      if (c) c.quoted = true;
    }
    const plan = (w.weekPlan ?? []).filter((x) => safe(x.label)).slice(0, 4);
    // Round 9 item L (run 8 #29: "drill missed threats and defend the threat puzzles at 2179"): a puzzle step keeps its
    // theme's name as a name ("puzzles on Defend the threat, rated about 2179"), never lower-cased into an order.
    const step = (x: { label: string }) => {
      const pz = /^(.+?) puzzles (?:at (\d{3,4})|at your level)$/.exec(x.label);
      if (pz) return `puzzles on ${pz[1]}${pz[2] ? `, rated about ${pz[2]}` : " at your level"}`;
      return x.label.charAt(0).toLowerCase() + x.label.slice(1);
    };
    if (plan.length > 0) b.add("week_plan", "study.week_plan", `Your plan for this week: ${plan.map(step).join("; ")}.`, { steps: plan.map((x) => x.label) });
  }
  if (!w || w.top.length === 0) {
    // Round 9 item D: no profile yet is said in one sentence (the question is not answered as another one).
    b.add("weakness", "weakness.none", "You don't have a weakness profile yet: it is built once enough of your games are analysed.", {});
  }
  if (input.bank) {
    const { due, mastered } = input.bank;
    b.add("bank", "bank.due", due === 0 ? "No positions are due in your Mistake Bank today." : `${due === 1 ? "One position is" : `${due} positions are`} due for review in your Mistake Bank.`, { due });
    if (mastered > 0) b.add("bank", "bank.mastered", `You have mastered ${mastered === 1 ? "one position" : `${mastered} positions`} in your Mistake Bank.`, { mastered });
    if (input.bank.topTheme && safe(input.bank.topTheme)) b.add("bank", "bank.theme", `The theme with the most positions in your Mistake Bank is ${input.bank.topTheme.toLowerCase()}.`, { theme: input.bank.topTheme });
  }
  const tb = new Builder("turn");
  if (turn.whatIf) {
    const t: TurnCtx = { input: input.recentGames[0] ?? ({} as CoachGameInput), user: turn.userColor, ply: 0, n: 0, fen: turn.askedFen, b: tb, question: turn.question.text, who: () => "you", plyText: () => "" };
    whatIfClaims(t, turn.whatIf);
  }
  metaClaims(tb, true);
  const toolResults: ToolResultInput[] = [];
  if (turn.whatIf && turn.whatIf.kind === "legal") toolResults.push(...whatIfTools(turn.whatIf));
  for (const l of tb.lines) toolResults.push({ kind: "play", fen: l.fen, uci: l.uci, evalAfter: null });
  const labels = [...(input.weakness ? [input.weakness.naming, "your most common mistake"] : []), ...rateLabels, ...(input.weakness?.top.map((x) => x.theme) ?? []), ...(input.weakness?.weekPlan?.map((x) => x.label) ?? []), ...(input.bank?.topTheme ? [input.bank.topTheme] : [])];
  const scope = buildGeneralScope(input, turn.askedFen, turn.userColor, { toolResults, canary: opts.canary ?? null });
  return { scope: "general", claims: [...b.claims, ...tb.claims], verifyScope: { ...scope, labels } };
}

/**
 * A typed what-if (whatif.ts) and the engine's answer to it as the catalogue reads it: illegal → its reason; legal →
 * the move with the engine's line (`engine` undefined or null: the engine did not answer). None → null.
 */
export function catalogueWhatIf(
  typed: TypedWhatIf,
  engine: { replyPv: readonly string[]; eval: number | null; baseEval?: number | null; basePv?: readonly string[] | null } | null | undefined,
): CatalogueWhatIf | null {
  if (typed.kind === "none") return null;
  if (typed.kind === "illegal") return { kind: "illegal", san: typed.san, text: typed.text };
  return {
    kind: "legal",
    fen: typed.fen,
    uci: typed.uci,
    anchor: typed.anchor,
    replyPv: engine ? engine.replyPv : null,
    eval: engine ? engine.eval : null,
    ...(engine && engine.baseEval !== undefined ? { baseEval: engine.baseEval, basePv: engine.basePv ?? null } : {}),
  };
}

/** The game block's one-line context for the model (never shown): the member's colour and the game's length. */
export function gameContext(input: CoachGameInput): string {
  const r = replayOf(input);
  const last = r.san.length > 0 ? `${moveLabel(r.san.length - 1, input.startPly)}${r.san[r.san.length - 1]}` : null;
  return `Context: you (the player) are ${input.userColor === "w" ? "White" : "Black"}; the game's last move was ${last ?? "none"}.`;
}

/** The turn block's one-line context for the model (never shown): which position the board shows. */
export function turnContext(input: CoachGameInput, ply: number): string {
  const r = replayOf(input);
  const n = r.san.length;
  const p = Math.max(0, Math.min(ply, n));
  const before = p > 0 ? `after ${moveLabel(p - 1, input.startPly)}${r.san[p - 1]}` : "at the start";
  const next = p < n ? `; the game's next move from it was ${moveLabel(p, input.startPly)}${r.san[p]}` : "; it is the final position";
  const stm = new Chess(r.fens[p] as string).turn() === input.userColor ? "you are" : "your opponent is";
  return `Context: the board shows the position ${before}${next}; ${stm} to move.`;
}

/** A claim by id. */
export function claimById(cat: Catalogue, id: string): Claim | undefined {
  return cat.claims.find((c) => c.id === id);
}

/** A claim by its stable key. */
export function claimByKey(cat: Catalogue, key: string): Claim | undefined {
  return cat.claims.find((c) => c.key === key);
}

export type { EvalBand, ScopeLine };

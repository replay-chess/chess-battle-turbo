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
import { decodeMove, isMateEval, J, mateMoves, moveLabel, moverAt, type Color } from "../codec";
import { decisivePly } from "../text/why";
import { endingKindOf, endingSentence } from "../text/ending";
import {
  attackersOf,
  exchangeGainFast,
  forkTargets,
  guardsOf,
  isHanging,
  pieceAt,
  pinsIn,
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
  type ToolResultInput,
} from "./facts";
import type { TypedWhatIf } from "./whatif";
import { evalBand, evalPhrase, formatEval, judgementName, type EvalBand, type JudgementName } from "./words";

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
  // squares
  "attack_defence",
  "hanging",
  "pin",
  "safe_move",
  "threat",
  "castling",
  // the game
  "ending",
  "decisive",
  "key_moments",
  "moment",
  "grade_counts",
  "time_class",
  "opening",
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
    };

export interface CatalogueTurn {
  /** The ply under discussion: the board shows the position before it. */
  ply: number;
  question: { kind: QuestionKind; text: string };
  whatIf?: CatalogueWhatIf | null;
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
  return /[.!?]$/.test(s) ? s : `${s}.`;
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
function pawnsWorth(v: number): string {
  const a = Math.abs(v);
  return a === 1 ? "a pawn" : `${numberWord(a)} pawns' worth of material`;
}

/** The balance at the end of a line, from the member's side: "you come out a pawn up", "material is level". */
function balanceWords(v: number, key: string): string {
  if (v === 0) return "material is level";
  const dir = v > 0 ? "up" : "down";
  return pick(key, [`you come out ${pawnsWorth(v)} ${dir}`, `you end ${pawnsWorth(v)} ${dir}`]);
}

/** The eval in the coach's two forms: the number from White's view and the words from the member's. */
function evalNumber(stored: number): string {
  return `${formatEval(stored)} for White`;
}

/** "(+4.2 for White)": the number after the words. */
function evalParen(stored: number): string {
  return `(${evalNumber(stored)})`;
}

/** "you are clearly better" etc. in the past tense ("you were clearly better"). */
function evalPast(stored: number, user: Color): string {
  const p = evalPhrase(stored, user);
  return p.replace(/^you are\b/, "you were").replace(/^the position is\b/, "the position was").replace(/^you have\b/, "you had");
}

/** The words of a mate eval from the member's view: "you had a forced mate in 2" / "your opponent had …". */
function mateWords(stored: number, user: Color, past: boolean): string | null {
  if (!isMateEval(stored)) return null;
  const band = evalBand(stored, user);
  const n = mateMoves(stored);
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
  readonly lines: { fen: string; uci: string[] }[] = [];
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
    this.claims.push(claim);
    return claim;
  }
}

/** The material of a line step by step, from the member's side. */
interface LineStep {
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

function lineSteps(fen: string, sans: readonly string[], user: Color, startAbsPly: number): LineStep[] {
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
    if (next && next.captured) continue;
    cuts.push(i + 1);
  }
  if (!cuts.includes(steps.length) && steps.length > 0) cuts.push(steps.length);
  // Keep the last cuts (they are the longer quotes) within the budget, the whole line included.
  return cuts.slice(-max);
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

  // The opening (our ECO table only), the book moves of this game and where it left book.
  const opening = cleanOpening(input.opening);
  if (opening) {
    const name = opening.eco ? `${opening.name} (${opening.eco})` : opening.name;
    b.add("opening", "game.opening", pick("game.opening", [`This game was a ${name}.`, `The opening of this game was the ${name}.`]), { name: opening.name, eco: opening.eco });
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
  const k =
    input.result === "loss"
      ? decisivePly(input.evals, user, "loss", (q) => moverAt(q, r.startMover))
      : input.result === "win"
        ? decisivePly(input.evals, user === "w" ? "b" : "w", "loss", (q) => moverAt(q, r.startMover))
        : null;
  if (k !== null && k < n) {
    const t = plyText(k);
    b.add("decisive", `game.decisive.${k}`, pick(`game.decisive.${k}`, [`${t} decided the game.`, `The game was decided by ${t}.`]), { ply: k, by: who(k) }, [r.san[k] as string]);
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
    } as unknown as TurnCtx;
    const reply = linePv(input, k + 1);
    if (k + 1 <= n && reply.length > 0) {
      lineClaims(lt, r.fens[k + 1] as string, reply, { key: `game.decisive.${k}.reply`, kind: "reply", eval: input.evals[k + 1] ?? null, by: who(k + 1), intro: (q) => `After ${t} the engine's line was ${q}` });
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
  const mine = countWords(counts.you);
  b.add("grade_counts", "game.counts.you", mine.length ? `In this game you made ${listWords(mine)}.` : "In this game you made no blunders, mistakes or misses.", { side: "you" });
  const theirs = countWords(counts.opp);
  b.add("grade_counts", "game.counts.opponent", theirs.length ? `In this game your opponent made ${listWords(theirs)}.` : "In this game your opponent made no blunders, mistakes or misses.", { side: "your opponent" });
}

function moveNoOf(input: { startPly: number }, p: number): number {
  return Math.floor((input.startPly + p) / 2) + 1;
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
  input: CoachGameInput;
  user: Color;
  ply: number;
  n: number;
  fen: string;
  b: Builder;
  question: string;
  who: (p: number) => Who;
  plyText: (p: number) => string;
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
    const text = mate ? `Before ${label} ${mate}.` : `Before ${label} ${evalPast(before, user)} ${evalParen(before)}.`;
    b.add("eval_before", `${k}.before`, text, { ply: p, eval: formatEval(before), band: evalBand(before, user) }, [san]);
  }
  if (afterEval !== undefined) {
    const mate = mateWords(afterEval, user, true);
    const text = mate ? `After ${label} ${mate}.` : `After ${label} ${evalPast(afterEval, user)} ${evalParen(afterEval)}.`;
    b.add("eval_after", `${k}.after`, text, { ply: p, eval: formatEval(afterEval), band: evalBand(afterEval, user) }, [san]);
  }
  // The grade with the swing in one sentence (reads better than three).
  if (name && before !== undefined && afterEval !== undefined && !isMateEval(before) && !isMateEval(afterEval) && evalBand(before, user) !== evalBand(afterEval, user)) {
    const whose = mover === "you" ? "Your" : "Your opponent's";
    b.add(
      "move_grade",
      `${k}.swing`,
      `${whose} ${label} was ${GRADE_WORD[name]}: before it ${evalPast(before, user)} ${evalParen(before)}, and after it ${evalPast(afterEval, user)} ${evalParen(afterEval)}.`,
      { ply: p, grade: name, before: formatEval(before), after: formatEval(afterEval) },
      [san],
    );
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
      const mate = mateWords(before, user, true);
      const keep = mate
        ? `After ${bestLabel} ${mate}.`
        : `After ${bestLabel} ${evalPhrase(before, user).replace(/^you are\b/, "you would have been").replace(/^the position is\b/, "the position would have been")} ${evalParen(before)}.`;
      b.add("best_eval", `${k}.best_eval`, keep, { ply: p, best: bestLabel, eval: formatEval(before) }, [bestSan]);
      if (!isMateEval(before)) {
        b.add("engine_choice", `${k}.engine_kept`, `The engine preferred ${bestLabel}, which kept ${evalPhrase(before, user).replace(/^you are\b/, "you").replace(/^the position is\b/, "the position")} ${evalParen(before)}.`, { ply: p, best: bestLabel, eval: formatEval(before) }, [bestSan]);
      }
    }
  } else if (bestSan && bestSan === san && name !== "BEST") {
    b.add("engine_choice", `${k}.engine`, `${label} was also the engine's choice.`, { ply: p, best: label, played: label }, [san]);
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
    b.add("left_hanging", `${k}.hang.${sq}`, `${label} left ${pieceText} hanging: it is attacked by ${listWords(attackers)} ${tail}.`, { ply: p, square: sq }, [san]);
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
function boardEffects(t: TurnCtx, fen: string, uci: string, label: string, key: string, mover: Who): void {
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
  const targets = forkTargets(after, m.to);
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
  // A pin the move makes (absolute, or to the queen).
  const pin = pinsIn(after).find((x) => x.pinner === m.to && (x.absolute || pieceAt(after, x.behind)?.type === "q"));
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
  opts: { key: string; kind: "best" | "reply" | "game" | "whatif"; eval: number | null; intro: (quoted: string) => string; by: Who; anchorLabel?: string },
): void {
  const { b, user } = t;
  const sans = sanLine(fen, uciLine.slice(0, 12));
  if (sans.length === 0) return;
  let steps = lineSteps(fen, sans, user, absPlyOf(fen));
  // A game continuation that stops right after a capture (the segment or the game ends there) is quoted up to the
  // move before it: a quote never stops after a capture another known line answers (V14).
  if (opts.kind === "game") while (steps.length > 1 && steps[steps.length - 1]!.captured) steps = steps.slice(0, -1);
  if (opts.kind === "game" && steps.length < 2) return;
  const start = materialBalance(fen, user);
  const full = quote(steps);
  const evalTail = opts.eval !== null && !isMateEval(opts.eval) && opts.kind !== "game" ? `, about ${evalNumber(opts.eval)}` : "";
  const last = steps[steps.length - 1]!;
  // A line that ends in mate says so in the same sentence (no second sentence repeating the moves).
  const fullText = steps[steps.length - 1]!.mate ? `${opts.intro(full)}, which ends in checkmate.` : `${opts.intro(full)}${evalTail}.`;
  if (t.quotable && !t.quotable(fullText)) return;
  b.add("line", `${opts.key}.line`, fullText, { kind: opts.kind, plies: steps.length, eval: opts.eval === null ? null : formatEval(opts.eval) }, steps.map((s) => s.san));
  // Only kings and pawns left at the end of a line that took pieces off: a pawn ending.
  const endBoard = new Chess(fen);
  for (const st of steps) endBoard.move(st.san);
  const left = endBoard.board().flat().filter((x) => x && x.type !== "k" && x.type !== "p").length;
  const startPieces = new Chess(fen).board().flat().filter((x) => x && x.type !== "k" && x.type !== "p").length;
  if (left === 0 && startPieces > 0) b.add("line_trade", `${opts.key}.pawn_ending`, `After ${full} it is a pawn ending.`, {}, steps.map((s) => s.san));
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
  // Material after each prefix that changes it, and the whole line.
  const changes = steps.some((s) => s.balance !== start);
  if (changes) {
    for (const cut of materialCuts(steps, start)) {
      const part = steps.slice(0, cut);
      const end = part[part.length - 1]!;
      // A quote that ends on a capture the other side can still answer is not a settled count (the stored line may
      // simply stop there): no material claim for it.
      if (end.captured && cut === steps.length && endAttacked(fen, part)) continue;
      const q = quote(part);
      const key = `${opts.key}.mat.${cut}`;
      // The balance at the end of the quote (the position's own balance is the `material` claim: a line that costs you a
      // pawn can still end "a pawn up").
      const lead = pick(key, [`Along ${q}`, `After ${q}`]);
      const text = `${lead} ${balanceWords(end.balance, key)}.`;
      if (t.quotable && !t.quotable(text)) continue;
      b.add("line_material", key, text, { plies: cut, balance: end.balance }, part.map((s) => s.san));
      const traded = tradedTypes(part, user);
      if (traded.length > 0 && cut === steps.length) {
        b.add("line_trade", `${opts.key}.trade`, `Along ${q} the ${listWords(traded.map((x) => PLURAL[x]))} ${traded.length === 1 && traded[0] !== "q" ? "are" : "are"} traded.`, { traded: traded.map((x) => PIECE[x]) }, part.map((s) => s.san));
      }
    }
  } else if (steps.length >= 2) {
    b.add("line_material", `${opts.key}.mat.level`, `Along ${full} material stays as it was.`, { plies: steps.length, balance: start }, steps.map((s) => s.san));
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
      b.add("attack_defence", key, text, { square: sq, attackers: attackers, defenders: guards, pinnedDefenders: pinned, where: pos.where });
      count++;
      // Not after the engine's own move: a piece it puts en prise is a tactic the line answers, not a loose piece.
      // Nor for the piece that has just captured (the exchange is still on: "hanging" would read as a mistake).
      if (attackers.length > 0 && isHanging(pos.fen, sq) && !pos.where.startsWith("best") && !pos.goodMove && pos.tookOn !== sq) {
        b.add("hanging", `${key}.hanging`, `${lead}${subject} is hanging.`, { square: sq, where: pos.where });
      }
    }
  }
}

/** Pins in the positions in play (absolute, or to the queen). */
function pinClaims(t: TurnCtx, positions: readonly { where: string; label: string | null; fen: string }[]): void {
  const { b, user } = t;
  for (const pos of positions) {
    for (const x of pinsIn(pos.fen)) {
      if (!(x.absolute || pieceAt(pos.fen, x.behind)?.type === "q")) continue;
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
  if (e !== undefined) {
    const mate = mateWords(e, user, false);
    b.add("position_eval", "pos.eval", mate ? `${lead}${mate}.` : `${lead}${evalPhrase(e, user)}: the engine rates it ${evalNumber(e)}.`, { eval: formatEval(e), band: evalBand(e, user) });
  }
  const bal = materialBalance(fen, user);
  b.add("material", "pos.material", bal === 0 ? `${lead}material is level.` : `${lead}you are ${pawnsWorth(bal)} ${bal > 0 ? "up" : "down"}.`, { balance: bal });
  const best = sanLine(fen, linePv(input, ply).slice(0, 1))[0];
  if (best) {
    const label = `${moveLabel(ply, input.startPly)}${best}`;
    b.add("engine_choice", "pos.best", stm === user ? `Your best move here is ${label}.` : `Your opponent's best move here is ${label}.`, { best: label, side: stm === user ? "you" : "your opponent" }, [best]);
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
  // Grouped by the piece that would be lost: "the rook on b8 and the queen on c6 attack your pawn on b7".
  const byVictim = new Map<string, { from: string[]; san: string }>();
  for (const m of flipped.moves({ verbose: true })) {
    const probe = new Chess(flippedFen);
    probe.move(m.san);
    if (!m.captured || probe.isCheckmate()) continue;
    const gain = exchangeGainFast(flippedFen, `${m.from}${m.to}${m.promotion ?? ""}`);
    if (gain === null || gain <= 0 || !isHanging(fen, m.to)) continue;
    const v = byVictim.get(m.to) ?? { from: [], san: m.san };
    if (!v.from.includes(m.from)) v.from.push(m.from);
    byVictim.set(m.to, v);
  }
  for (const [to, v] of [...byVictim.entries()].slice(0, 3)) {
    const victim = pieceRef(fen, to, user);
    const attackers = listWords(v.from.map((f, i) => (i === 0 ? pieceRef(fen, f, user) : theRef(fen, f, user))));
    b.add("threat", `threat.${to}`, `${attackers} ${v.from.length === 1 ? "attacks" : "attack"} ${victim}, and ${victim} is hanging.`, { by: owner, move: v.san, attackers: v.from });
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
  const targets = named.length ? named : hangingOf(fen, user);
  for (const sq of targets.slice(0, 1)) {
    const moves = c.moves({ square: sq as Square, verbose: true });
    const safe: Move[] = [];
    const unsafe: Move[] = [];
    const engineMove = linePv(input, ply)[0] ?? "";
    const hangingBefore = new Set(hangingOf(fen, stm));
    for (const m of moves) {
      const after = m.after;
      const attacked = attackersOf(after, m.to, stm === "w" ? "b" : "w").length > 0;
      const isEngine = `${m.from}${m.to}${m.promotion ?? ""}` === engineMove;
      // Safe = the piece does not hang there AND it leaves no other piece of yours newly hanging (the engine's own move
      // counts as safe: its line has the answer to what static counting would call loose).
      const leaves = hangingOf(after, stm).filter((x) => x !== m.to && !hangingBefore.has(x));
      if ((attacked && isHanging(after, m.to)) || (!isEngine && leaves.length > 0)) unsafe.push(m);
      else safe.push(m);
    }
    safe.sort((a, b) => Number(`${b.from}${b.to}` === engineMove.slice(0, 4)) - Number(`${a.from}${a.to}` === engineMove.slice(0, 4)));
    for (const m of safe.slice(0, 4)) {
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
    if (moves.length > 0 && safe.length === 0) {
      b.add("safe_move", `safe.${sq}.none`, `Every move of ${pieceRef(fen, sq, user)} leaves it hanging.`, { square: sq });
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
      b.add("question_move", `${key}.played`, `In this game the move at that point was ${t.plyText(p)}.`, { played: t.plyText(p) }, [played]);
    }
  }
}

/* ------------------------------------------------------------------------------------------------------------ */
/* What-if                                                                                                      */
/* ------------------------------------------------------------------------------------------------------------ */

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
      b.add("whatif_reply", "whatif.reply", `After ${label} ${replier} best reply is ${replyLabel}.`, { move: label, reply: replyLabel }, [m.san, reply]);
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
    b.add("whatif_eval", "whatif.eval", mate ? `After ${label} ${mate}.` : `After ${label} ${evalPhrase(w.eval, user).replace(/^you are\b/, "you would be").replace(/^the position is\b/, "the position would be")} ${evalParen(w.eval)}.`, { move: label, eval: formatEval(w.eval) }, [m.san]);
  }
  // What the board shows about the move itself.
  const fx = new Builder("turn");
  boardEffects({ ...t, b: fx }, w.fen, w.uci, label, "whatif.fx", moverWho);
  for (const x of fx.claims) b.add(x.kind === "capture" || x.kind === "gives_check" ? "whatif_board" : x.kind, x.key, x.text, x.params, x.moves);
  const takers = attackersOf(m.after, m.to, m.color === "w" ? "b" : "w");
  if (takers.length > 0 && !new Chess(m.after).isCheckmate()) {
    b.add("whatif_board", "whatif.takers", `After ${label}, ${pieceRef(m.after, m.to, user)} can be taken by ${listWords(takers.map((s) => pieceRef(m.after, s, user)))}.`, { square: m.to }, [m.san]);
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
    { kind: "play", fen: w.fen, uci: [w.uci], evalAfter: w.eval },
    ...(w.replyPv && w.replyPv.length > 0 ? [{ kind: "play" as const, fen: w.fen, uci: [w.uci, ...w.replyPv], evalAfter: w.eval }] : []),
  ];
}

/** The verifier scope of a game turn with its what-if, as the pipeline builds it (the backstop's scope). */
export function gameTurnScope(input: CoachGameInput, turn: CatalogueTurn, canary: string | null = null, extra: readonly { fen: string; uci: string[] }[] = []): VerifyScope {
  const r = replayOf(input);
  const ply = Math.max(0, Math.min(turn.ply, r.san.length));
  const asked = r.fens[ply] as string;
  const w = turn.whatIf;
  const toolResults: ToolResultInput[] = [];
  let whatIf = null as { uci: string; replyPv: readonly string[]; eval: number | null } | null;
  if (w && w.kind === "legal") {
    if (w.fen === asked) whatIf = { uci: w.uci, replyPv: w.replyPv ?? [], eval: w.eval };
    else toolResults.push(...whatIfTools(w));
  }
  for (const l of extra) toolResults.push({ kind: "play", fen: l.fen, uci: l.uci, evalAfter: null });
  return buildVerifyScope(input, { ply, question: turn.question, whatIf }, { toolResults, canary });
}

/** The game claims alone (the cached block of a game thread): ids g1 … */
export function buildGameClaims(input: CoachGameInput): Claim[] {
  const b = new Builder("game");
  gameClaims(input, b);
  return b.claims;
}

/** The whole catalogue of one game turn. */
export function buildGameCatalogue(input: CoachGameInput, turn: CatalogueTurn, opts: { canary?: string | null } = {}): Catalogue {
  const r = replayOf(input);
  const n = r.san.length;
  const ply = Math.max(0, Math.min(turn.ply, n));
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
    input,
    user,
    ply,
    n,
    fen,
    b,
    question: turn.question.text,
    who: (p) => (moverAt(p, r.startMover) === user ? "you" : "your opponent"),
    plyText: (p) => `${moveLabel(p, input.startPly)}${r.san[p]}`,
  };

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
      eval: input.evals[ply] ?? null,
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
          eval: input.evals[ply - 1] ?? null,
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
      lineClaims(t, fen, cont, { key: `line.game.${ply}`, kind: "game", eval: null, by: t.who(ply), intro: (q) => `The game went on ${q}` });
    }
  }
  if (ply > 0 && ply - 1 < n) {
    // The last move with its answer in the game (what the last move ran into).
    const cont = r.uci.slice(ply - 1, quietEnd(ply - 1, 4));
    if (cont.length >= 2) lineClaims(t, r.fens[ply - 1] as string, cont, { key: `line.game.${ply - 1}`, kind: "game", eval: null, by: t.who(ply - 1), intro: (q) => `The game went ${q}` });
  }

  // The board: pins, attackers and defenders of the pieces in play, threats, safe squares.
  const positions = inPlay(t);
  pinClaims(t, positions);
  squareClaims(t, positions);
  threatClaims(t);
  safeMoveClaims(t);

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
  turn: { question: { kind: QuestionKind; text: string }; askedFen: string; userColor: Color; whatIf?: CatalogueWhatIf | null },
  opts: { canary?: string | null } = {},
): Catalogue {
  const b = new Builder("game");
  const games = input.recentGames.slice(0, 5);
  games.forEach((g, i) => {
    const r = replayOf(g);
    const name = ORDINAL[i] as string;
    const keyBase = `recent.${g.ref}`;
    const ending = endingSentence(g.endMethod, g.result);
    const resultWord = g.result === "win" ? "won" : g.result === "loss" ? "lost" : g.result === "draw" ? "drew" : null;
    if (resultWord) {
      const how = ending && endingKindOf(g.endMethod) ? `: ${ending.charAt(0).toLowerCase()}${ending.slice(1).replace(/\.$/, "")}` : "";
      b.add("recent_game", `${keyBase}.result`, `You ${resultWord} ${name}${how}.`, { ref: g.ref, result: g.result });
    }
    const opening = cleanOpening(g.opening);
    if (opening) b.add("recent_opening", `${keyBase}.opening`, `${name.charAt(0).toUpperCase()}${name.slice(1)} was a ${opening.name}${opening.eco ? ` (${opening.eco})` : ""}.`, { ref: g.ref, opening: opening.name });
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
      b.add("decisive", `${keyBase}.decisive`, `In ${name}, ${label} decided the game.`, { ref: g.ref, ply: k }, [r.san[k] as string]);
    }
  });
  const w = input.weakness;
  const safe = (s: string) => /^[\w À-ÿ'’,.:()/%-]{1,80}$/.test(s);
  if (w && w.top.length > 0) {
    const top = w.top.slice(0, 3).filter((x) => safe(x.theme) && safe(x.rateWords));
    if (top[0]) {
      const lead = w.preliminary ? "From your games so far, your most common mistake" : w.naming;
      // (the naming is P6's own phrase; the verifier reads it as a name: `labels`)
      b.add("weakness", "weakness.top", `${lead} is ${top[0].theme.toLowerCase()}: ${top[0].rateWords}.`, { theme: top[0].theme, preliminary: w.preliminary });
    }
    for (const [i, x] of top.slice(1).entries()) b.add("weakness", `weakness.${i + 2}`, `Another theme in your games is ${x.theme.toLowerCase()}: ${x.rateWords}.`, { theme: x.theme });
    if (top.length > 0) b.add("study", "study.themes", `Practise these themes this week: ${listWords(top.map((x) => x.theme.toLowerCase()))}.`, { themes: top.map((x) => x.theme) });
    const plan = (w.weekPlan ?? []).filter((x) => safe(x.label)).slice(0, 4);
    if (plan.length > 0) b.add("week_plan", "study.week_plan", `Your plan for this week: ${listWords(plan.map((x) => x.label.charAt(0).toLowerCase() + x.label.slice(1)))}.`, { steps: plan.map((x) => x.label) });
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
  const labels = [...(input.weakness ? [input.weakness.naming, "your most common mistake"] : []), ...(input.weakness?.top.map((x) => x.theme) ?? []), ...(input.weakness?.weekPlan?.map((x) => x.label) ?? []), ...(input.bank?.topTheme ? [input.bank.topTheme] : [])];
  const scope = buildGeneralScope(input, turn.askedFen, turn.userColor, { toolResults, canary: opts.canary ?? null });
  return { scope: "general", claims: [...b.claims, ...tb.claims], verifyScope: { ...scope, labels } };
}

/**
 * A typed what-if (whatif.ts) and the engine's answer to it as the catalogue reads it: illegal → its reason; legal →
 * the move with the engine's line (`engine` undefined or null: the engine did not answer). None → null.
 */
export function catalogueWhatIf(typed: TypedWhatIf, engine: { replyPv: readonly string[]; eval: number | null } | null | undefined): CatalogueWhatIf | null {
  if (typed.kind === "none") return null;
  if (typed.kind === "illegal") return { kind: "illegal", san: typed.san, text: typed.text };
  return { kind: "legal", fen: typed.fen, uci: typed.uci, anchor: typed.anchor, replyPv: engine ? engine.replyPv : null, eval: engine ? engine.eval : null };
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

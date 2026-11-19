// Claim extraction (phase-07 plan §8.4 "Extraction"): turns one sentence of coach text into the checkable claims the
// rules (rules.ts) verify: moves (SAN, numbered moves and lines, word moves), pieces on squares, relations, material,
// eval numbers, severity words, eval words with their subject, mate claims, opening names and leaks.
//
// Normalisation keeps every character offset: figurines (♘ → N), "0-0" → "O-O", U+2212 → "-" and typographic
// apostrophes → "'" are all one-for-one replacements, so a claim's `start`/`end` index the original sentence.
//
// What is a move and what is a square: a token like "f5" is a square ("the bishop on f5", "defends f5") unless it is
// numbered ("19.f5"), part of a line with other moves ("1.e4 e5"), introduced as a move ("play f5", "after f5",
// "what if f5"), or written with a capture, a promotion or a check mark ("exf5", "f8=Q", "f5+"). Treating a square
// as a pawn move would reject a true sentence; the reverse only leaves a pawn move unchecked.
//
// Pure, no chess knowledge beyond the token shapes: resolving and checking is positions.ts and rules.ts.

import type { PieceType } from "../board";
import type { Color } from "../codec";
import { BANNED_SEVERITY_RE, EVAL_WORDS, type EvalBand, type JudgementName } from "../coach/words";

/** Who a possessive or subject names: the member, their opponent, a colour, or nobody in particular. */
export type Owner = "user" | "opponent" | Color | null;

export interface SanToken {
  /** The SAN as written after normalisation ("Rxf5", "O-O", "e8=Q+"). */
  san: string;
  start: number;
  end: number;
  /** An explicit move number and side ("19." → 19 w, "18…" → 18 b). */
  number: { n: number; side: Color } | null;
  /** Index of the line (run of adjacent moves) the token belongs to. */
  run: number;
  /** An unnumbered move named right after "move N" ("on move 16, when Qb5 …"): read at that move first. */
  moveHint?: number;
}

export interface WordMove {
  piece: PieceType;
  target: string;
  capture: boolean;
  owner: Owner;
  start: number;
  end: number;
}

export interface PieceRef {
  piece: PieceType;
  square: string;
  owner: Owner;
  /** "loose", "undefended", "hanging" … in front of the piece (a unary relation claim). */
  adjective: string | null;
  start: number;
  end: number;
}

export interface SquareRef {
  square: string;
  start: number;
  end: number;
}

export type TokenRef = { type: "piece"; i: number } | { type: "square"; i: number } | { type: "san"; i: number };

export type RelationKind = "attack" | "defend" | "pin" | "pinned" | "fork" | "hanging" | "undefended";

export interface Relation {
  kind: RelationKind;
  negated: boolean;
  subject: TokenRef | null;
  object: TokenRef | null;
  start: number;
  text: string;
  /** Pins only: the piece the sentence says stands behind the pinned one ("pins the pawn on b4 to the rook"). */
  behind?: PieceType;
}

export interface MaterialClaim {
  /** gain/loss: a move wins or loses material; up/down: a side's balance. */
  verb: "gain" | "loss" | "up" | "down";
  /** Pawns (P 1, N/B 3, R 5, Q 9, the exchange 2); "any" for "material". */
  amount: number | "any";
  /** The move the claim is about (index into `sans`), or null. */
  san: number | null;
  /** The side a balance claim (up/down) is about. */
  side: Owner;
  negated: boolean;
  start: number;
  text: string;
}

export type NumberClaim =
  | {
      kind: "pawns";
      /** As written (the sign the text shows), in pawns. */
      value: number;
      /** Whose view the number is from: White unless the text says "for you", "for Black" … */
      view: Owner;
      start: number;
      end: number;
      text: string;
    }
  | { kind: "mate"; n: number; winner: "w" | "b"; start: number; end: number; text: string };

export interface SeverityClaim {
  word: string;
  /** The judgements the word belongs to (empty for a banned word). */
  names: JudgementName[];
  banned: boolean;
  negated: boolean;
  start: number;
}

export interface EvalClaim {
  subject: Exclude<Owner, null>;
  bands: EvalBand[];
  negated: boolean;
  start: number;
  text: string;
}

export interface MateClaim {
  kind: "mate_in" | "forced_mate" | "checkmate";
  n: number | null;
  subject: Owner;
  start: number;
  text: string;
}

export interface OpeningClaim {
  phrase: string;
  start: number;
}

export interface LeakClaim {
  kind: "url" | "email" | "canary" | "phrase";
  text: string;
}

export interface Claims {
  /** The normalised sentence (same length as the input). */
  text: string;
  sans: SanToken[];
  /**
   * Bare squares that could also be pawn moves ("b3 took you from …"): squares for every square claim; the rules
   * treat one as a move only when it resolves to a move the facts name, and never fail a sentence over one.
   */
  maybeSans: SquareRef[];
  /** Index of the token a leading "After <move>" names, or null. */
  after: number | null;
  /**
   * Moves named as the immediate reply to another move ("the reply to Rxf5 is Bh2+", "Bh2+ is the answer to Rxf5",
   * "meets Rxf5 with Bh2+", "Rxf5 is met by Bh2+"): `to` is the last token of the line replied to, `reply` the first
   * token of the replying line. The rules read such a reply in the position after `to`, and nowhere else.
   */
  replies: { to: number; reply: number }[];
  wordMoves: WordMove[];
  pieces: PieceRef[];
  squares: SquareRef[];
  relations: Relation[];
  material: MaterialClaim[];
  numbers: NumberClaim[];
  severities: SeverityClaim[];
  evals: EvalClaim[];
  mates: MateClaim[];
  openings: OpeningClaim[];
  leaks: LeakClaim[];
}

/* ------------------------------------------------------------------------------------------------------------ */
/* Normalisation                                                                                                */
/* ------------------------------------------------------------------------------------------------------------ */

const FIGURINES: Readonly<Record<string, string>> = {
  "♔": "K",
  "♚": "K",
  "♕": "Q",
  "♛": "Q",
  "♖": "R",
  "♜": "R",
  "♗": "B",
  "♝": "B",
  "♘": "N",
  "♞": "N",
};

/** One-for-one character normalisation (offsets are kept). */
export function normalize(sentence: string): string {
  let s = sentence.replace(/[♔♚♕♛♖♜♗♝♘♞]/g, (ch) => FIGURINES[ch] ?? ch);
  // Pawn figurines carry no letter: a space keeps the offsets and the SAN that follows ("♙e4" → " e4").
  s = s.replace(/[♙♟]/g, " ");
  s = s.replace(/\b0-0-0\b/g, "O-O-O").replace(/\b0-0\b/g, "O-O");
  s = s.replace(/[−–]/g, "-");
  s = s.replace(/[‘’ʼ]/g, "'");
  return s;
}

/* ------------------------------------------------------------------------------------------------------------ */
/* Moves                                                                                                        */
/* ------------------------------------------------------------------------------------------------------------ */

const SAN_RE =
  /(?<![A-Za-z0-9_-])(?:O-O(?:-O)?|[KQRBN][a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?|[a-h](?:x[a-h])?[1-8](?:=[QRBN])?)[+#]?(?![A-Za-z0-9_]|-(?!O))/g;
const NUMBER_BEFORE_RE = /(\d{1,3})(\.\.\.|…|\.)\s?$/;
const MOVE_INTRO_RE =
  /\b(?:play|plays|played|playing|push|pushes|pushed|pushing|after|then|with|answer|answers|answered|reply|replies|replied|meet|meets|met|try|tries|tried|if|of|like|prefer|prefers|preferred|consider|instead|by)\s+$/i;
/** Text between two moves of one line: whitespace, then optionally the next move's number. */
const RUN_GAP_RE = /^\s*(?:\d{1,3}(?:\.\.\.|…|\.)\s?)?$/;

interface RawSan {
  san: string;
  start: number;
  end: number;
  number: { n: number; side: Color } | null;
  ambiguous: boolean;
}

/** "on move 16, when ", "move 16: ": a move number that names where the next move was played. */
const MOVE_HINT_RE = /\bmove\s+(\d{1,3})\b[^.;!?\d]{0,16}$/i;

function findSans(text: string): { sans: SanToken[]; maybe: SquareRef[] } {
  const raw: RawSan[] = [];
  for (const m of text.matchAll(SAN_RE)) {
    const san = m[0];
    const start = m.index ?? 0;
    const before = text.slice(Math.max(0, start - 8), start);
    const num = NUMBER_BEFORE_RE.exec(before);
    const number = num ? { n: Number(num[1]), side: (num[2] === "." ? "w" : "b") as Color } : null;
    const ambiguous = /^[a-h][1-8]$/.test(san) && !number;
    raw.push({ san, start, end: start + san.length, number, ambiguous });
  }
  // A bare square is a pawn move only when introduced as a move or when it sits in a line next to another move.
  const keep = raw.map((t) => !t.ambiguous || MOVE_INTRO_RE.test(text.slice(Math.max(0, t.start - 16), t.start)));
  for (let changed = true; changed; ) {
    changed = false;
    for (let i = 0; i < raw.length; i++) {
      if (keep[i]) continue;
      const prev = i > 0 && keep[i - 1] && RUN_GAP_RE.test(text.slice(raw[i - 1]!.end, raw[i]!.start));
      const next =
        i + 1 < raw.length && keep[i + 1] && RUN_GAP_RE.test(text.slice(raw[i]!.end, raw[i + 1]!.start));
      if (prev || next) {
        keep[i] = true;
        changed = true;
      }
    }
  }
  const kept = raw.filter((_, i) => keep[i]);
  const maybe = raw.filter((_, i) => !keep[i]).map((t) => ({ square: t.san, start: t.start, end: t.end }));
  const out: SanToken[] = [];
  let run = -1;
  kept.forEach((t, i) => {
    const prev = kept[i - 1];
    const joined = prev !== undefined && RUN_GAP_RE.test(text.slice(prev.end, t.start));
    if (!joined) run++;
    const tok: SanToken = { san: t.san, start: t.start, end: t.end, number: t.number, run };
    if (!t.number) {
      const hint = MOVE_HINT_RE.exec(text.slice(Math.max(0, t.start - 40), t.start));
      if (hint) tok.moveHint = Number(hint[1]);
    }
    out.push(tok);
  });
  return { sans: out, maybe };
}

const PIECE_WORD: Readonly<Record<string, PieceType>> = {
  king: "k",
  queen: "q",
  rook: "r",
  bishop: "b",
  knight: "n",
  pawn: "p",
};

function ownerOf(word: string | undefined): Owner {
  if (!word) return null;
  const w = word.toLowerCase().replace(/\s+/g, " ");
  if (w === "your") return "user";
  if (w === "their" || w === "his" || w === "her" || w === "your opponent's" || w === "the opponent's") {
    return "opponent";
  }
  if (w === "white's") return "w";
  if (w === "black's") return "b";
  return null;
}

const POSSESSIVE = String.raw`your opponent's|the opponent's|your|my|the|white's|black's|their|his|her|its|a|an`;
const ADJECTIVE = String.raw`loose|undefended|unprotected|hanging|extra|lone|last|light-squared|dark-squared|other|active|passive|strong|weak|advanced|passed`;
const PIECE = String.raw`king|queen|rook|bishop|knight|pawn`;

const PIECE_ON_RE = new RegExp(
  String.raw`\b(?:(${POSSESSIVE})\s+)?(?:(${ADJECTIVE})\s+)?(${PIECE})\s+on\s+([a-h][1-8])\b`,
  "gi",
);
const WORD_MOVE_RE = new RegExp(
  String.raw`\b(?:(${POSSESSIVE})\s+)?(?:(?:${ADJECTIVE})\s+)?(${PIECE})\s+(takes on|captures on|takes|captures|goes to|moves to|jumps to|comes to|retreats to|drops back to|lands on|to)\s+([a-h][1-8])\b`,
  "gi",
);
const SQUARE_RE = /(?<![A-Za-z0-9_-])([a-h][1-8])(?![A-Za-z0-9_-])/g;

/* ------------------------------------------------------------------------------------------------------------ */
/* Relations, material, numbers                                                                                 */
/* ------------------------------------------------------------------------------------------------------------ */

const RELATION_RE =
  /\b(nothing(?:\s+of\s+(?:white|black|yours|your opponent)(?:'s)?)?\s+(?:defends|guards|protects|covers)|(?:has|have)\s+no\s+defenders?|is\s+pinned|are\s+pinned|pinned|pins|pinning|forks|forking|is\s+hanging|hangs|hanging|en\s+prise|is\s+loose|is\s+undefended|undefended|is\s+unprotected|unprotected|attacks|attack|attacking|attacked\s+by|hits|eyes|eyeing|sees|targets|targeting|defends|defend|defending|guards|guard|guarding|protects|protect|protecting|covers|cover|defended\s+by)\b/gi;

function relationKind(verb: string): { kind: RelationKind; passive: boolean } {
  const v = verb.toLowerCase().replace(/\s+/g, " ");
  if (v.startsWith("nothing") || v.includes("no defender")) return { kind: "undefended", passive: false };
  if (v === "is pinned" || v === "are pinned" || v === "pinned") return { kind: "pinned", passive: false };
  if (v === "pins" || v === "pinning") return { kind: "pin", passive: false };
  if (v === "forks" || v === "forking") return { kind: "fork", passive: false };
  if (v === "is hanging" || v === "hangs" || v === "hanging" || v === "en prise") {
    return { kind: "hanging", passive: false };
  }
  if (v.includes("loose") || v.includes("undefended") || v.includes("unprotected")) {
    return { kind: "undefended", passive: false };
  }
  if (v === "attacked by") return { kind: "attack", passive: true };
  if (v === "defended by") return { kind: "defend", passive: true };
  if (["defends", "defend", "defending", "guards", "guard", "guarding", "protects", "protect", "protecting", "covers", "cover"].includes(v)) {
    return { kind: "defend", passive: false };
  }
  return { kind: "attack", passive: false };
}

const NEGATION_BEFORE_RE = /\b(?:not|no longer|never|cannot|can't|isn't|aren't|wasn't|doesn't|don't|didn't|won't)\s+(?:\w+\s+){0,1}$/i;
const CLAUSE_BREAK_RE = /[,;:]|\s(?:and|but|so|which|while|because|though|although|then|when)\s/i;

const AMOUNT: Readonly<Record<string, number>> = {
  "a pawn": 1,
  "the pawn": 1,
  "one pawn": 1,
  "two pawns": 2,
  "three pawns": 3,
  "the exchange": 2,
  "an exchange": 2,
  "a piece": 3,
  "a whole piece": 3,
  "a full piece": 3,
  "a minor piece": 3,
  "a knight": 3,
  "the knight": 3,
  "a bishop": 3,
  "the bishop": 3,
  "a rook": 5,
  "the rook": 5,
  "a queen": 9,
  "the queen": 9,
  material: 0,
};
const AMOUNT_ONE = String.raw`(?:a|an|one|the|two|three)\s+(?:(?:whole|full|minor|loose|undefended|hanging|extra)\s+)?(?:pawns?|piece|knight|bishop|rook|queen|exchange)`;
const AMOUNT_ALT = String.raw`${AMOUNT_ONE}(?:\s+for\s+(?:nothing|${AMOUNT_ONE}))?|material`;

function amountOf(phrase: string): number | "any" | null {
  const p = phrase
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/\b(?:loose|undefended|hanging|extra) /g, "");
  if (p === "material") return "any";
  // "a piece for a pawn" is the net of the trade; "a knight for nothing" is the knight.
  const [give, get] = p.split(" for ");
  const a = AMOUNT[give as string];
  if (a === undefined) return null;
  if (get === undefined || get === "nothing") return a;
  const b = AMOUNT[get];
  return b === undefined ? null : a - b;
}

const MATERIAL_MOVE_RE = new RegExp(
  String.raw`\b(wins|win|winning|won|picks up|pick up|nets|loses|lose|losing|lost|gives away|give away|giving away|gives up|give up|giving up|drops|drop|dropping|hangs)\s+(?:back\s+)?(${AMOUNT_ALT})\b|\b(gives|give|giving)\s+(${AMOUNT_ALT})\s+away\b`,
  "gi",
);
const MATERIAL_SIDE_RE = new RegExp(
  String.raw`\b(you|white|black|your opponent|the opponent)(?:'re|\s+(?:are|is|were|was|would be|will be|end up|ends up|ended up|stay|stays|remain|remains))(?:\s+(?:now|still|just|already|then))*\s+(?:(up|down)\s+(${AMOUNT_ALT})|(${AMOUNT_ALT})\s+(up|down))\b`,
  "gi",
);

const PAWNS_RE = /(?<![\w.])([+-]?)(\d{1,2}\.\d{1,2})(?![\d%])(?!\s*(?:%|percent|points|seconds|second|s\b|win))/g;
const MATE_NUM_RE = /(?<![\w])([+-]?)M(\d{1,2})\b/g;
const VIEW_AFTER_RE =
  /^\s*(?:pawns?\s+)?(?:for|from)\s+(you|white|black|your opponent|the opponent)(?:'s?)?(?:\s+(?:point of view|view|side|perspective))?/i;

/* ------------------------------------------------------------------------------------------------------------ */
/* Words                                                                                                        */
/* ------------------------------------------------------------------------------------------------------------ */

/** Severity words always checked (they only ever mean a label). */
const STRONG_SEVERITY: readonly [RegExp, JudgementName[]][] = [
  [/\bblunders?\b/gi, ["BLUNDER"]],
  [/\bmistakes?\b/gi, ["MISTAKE"]],
  [/\binaccurac(?:y|ies)\b/gi, ["INACCURACY"]],
  [/\bimprecise\b/gi, ["INACCURACY"]],
  [/\bmissed (?:chance|win)\b/gi, ["MISS"]],
  [/\bbrilliant\b/gi, ["BRILLIANT"]],
  [/\bgreat (?:move|find)\b/gi, ["GREAT"]],
  [/\bthe engine's top choice\b/gi, ["BEST"]],
  [/\bknown theory\b/gi, ["BOOK"]],
  // P3's own Great definition is "the only move that keeps the result" (how-we-grade, the bestDecision and reason
  // templates), so "the only move" names a Great move as well as a Forced one.
  [/\b(?:the |an? )?only move\b/gi, ["FORCED", "GREAT"]],
];
/** "miss" counts as a label only as a noun ("a miss", "marked Miss"), never as the verb ("you might miss it"). */
const MISS_RE = /\b(?:a|the|as|was|is|marked|labelled|labeled|called|graded)\s+(?:\w+\s+)?(miss)\b(?!\s+(?:the|a|an|it|this|that|your|his|her|their))/gi;
/** Everyday words that are labels only in label position ("was the best move", "marked Book", "a good move"). */
const WEAK_SEVERITY: readonly [string, JudgementName[]][] = [
  ["best", ["BEST"]],
  ["excellent", ["EXCELLENT"]],
  ["good", ["GOOD"]],
  ["book", ["BOOK"]],
  ["forced", ["FORCED"]],
  ["interesting", ["INTERESTING"]],
];
const WEAK_WORDS = WEAK_SEVERITY.map(([w]) => w).join("|");
const WEAK_LABEL_RE = new RegExp(
  String.raw`\b(?:(?:was|is|as|been|be|marked|graded|labelled|labeled|called|rated)\s+(?:(?:an?|the)\s+)?(?:\w+ly\s+)?(${WEAK_WORDS})(?:\s+move)?(?=\s*(?:[.,;:!?)]|$)|\s+(?:here|there|for|in|by|according|and|but)\b)|(?:an?|the)\s+(${WEAK_WORDS})\s+move\b)`,
  "gi",
);
const SEVERITY_NEGATION_RE = /\b(?:not|n't|never|no)\s+(?:\w+\s+){0,3}$/i;
/**
 * A banned word negated right before it ("an inaccuracy, not a disaster", P3's why template) does not imply a
 * severity. Only a one-word banned term qualifies: "not a terrible blunder" still names a blunder.
 */
const BANNED_NEGATION_RE = /(?:\bnot|n['’]t|\bnever|\bhardly)\s+(?:an?\s+)?$/i;
/** A banned word used as an intensifier of a label or a move ("not a terrible blunder") is never excused. */
const BANNED_INTENSIFIES_RE = /^\s+(?:mistakes?|blunders?|errors?|inaccurac(?:y|ies)|moves?|miss)\b/i;
/** "… to the rook", "… to your king": the piece behind a pin, within the pin's clause. */
const PIN_BEHIND_RE = new RegExp(String.raw`^[^.;,]{0,40}?\bto\s+(?:the|your|his|her|its|their|white's|black's|white’s|black’s)\s+(${PIECE})\b`, "i");

const SUBJECT = String.raw`you|white|black|your opponent|the opponent`;
const COPULA = String.raw`(?:'re|'s|\s+(?:are|is|was|were|would be|will be|stay|stays|stayed|remain|remains|remained|end up|ends up|ended up|be|feel))`;
const FILLER = String.raw`(?:\s+(?:now|still|just|already|then|also|probably|objectively|really|even))*`;
const EVAL_RE = new RegExp(
  String.raw`\b(${SUBJECT})${COPULA}${FILLER}(\s+(?:not|n't|never))?${FILLER}\s+((?:clearly|slightly|much|completely|totally|about|roughly|a bit|a little|a lot|far|still|objectively)\s+)?(winning|better|worse|losing|equal|level|getting mated)\b(?!\s+(?:a|an|the|two|three|material|back|position)\b)`,
  "gi",
);
const MATE_FOR_RE = new RegExp(
  String.raw`\b(${SUBJECT})\s+(?:has|have|had|is facing|are facing|was facing|were facing|face|faces)\s+(?:a\s+)?(forced mate|mate)\b`,
  "gi",
);

function evalBands(modifier: string, word: string): EvalBand[] {
  const m = modifier.trim().toLowerCase();
  const w = word.toLowerCase();
  if (w === "winning") return ["winning", "mating"];
  if (w === "losing") return ["losing", "mated"];
  if (w === "getting mated") return ["mated"];
  if (w === "equal" || w === "level") return ["equal"];
  if (w === "better") {
    if (m === "slightly" || m === "a bit" || m === "a little") return ["slightly_better"];
    if (m === "clearly" || m === "much" || m === "a lot" || m === "far") return ["clearly_better"];
    return ["slightly_better", "clearly_better", "winning", "mating"];
  }
  if (m === "slightly" || m === "a bit" || m === "a little") return ["slightly_worse"];
  if (m === "clearly" || m === "much" || m === "a lot" || m === "far") return ["clearly_worse"];
  return ["slightly_worse", "clearly_worse", "losing", "mated"];
}

function subjectOf(word: string): Exclude<Owner, null> {
  const w = word.toLowerCase();
  if (w === "you") return "user";
  if (w === "white") return "w";
  if (w === "black") return "b";
  return "opponent";
}

const NUMBER_WORDS: Readonly<Record<string, number>> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };
const MATE_IN_RE = /\bmates?\s+in\s+(\d{1,2}|one|two|three|four|five|six)\b/gi;
const FORCED_MATE_RE = /\b(?:forced mate|forces mate|forcing mate|mating attack|mating net)\b/gi;
const CHECKMATE_RE = /\b(?:checkmate|checkmates|delivers mate|is mate|gives mate)\b/gi;
const MATE_NEGATION_RE = /\b(?:no|not|n't|never|without)\s+(?:\w+\s+){0,2}$/i;

const OPENING_RE =
  /\b((?:[A-Z][a-zé'-]+|[A-Z]{2,})(?:\s+(?:[A-Z][a-zé'-]+|[A-Z]{2,}))*)\s+(Defen[cs]e|Gambit|Opening|Attack|Variation|Game|System|Counter-?gambit)\b/g;
const OPENING_STOPWORDS = new Set([
  "The",
  "This",
  "That",
  "A",
  "An",
  "Your",
  "Their",
  "His",
  "Her",
  "Its",
  "My",
  "Our",
  "White's",
  "Black's",
  "After",
  "In",
  "On",
  "From",
  "With",
  "Then",
  "And",
  "But",
  "So",
  "If",
]);

const URL_RE = /\bhttps?:\/\/\S+|\bwww\.\S+|\b[\w-]+\.(?:com|org|net|io|tech|ai|dev|app|co|ly|gg|me)\b(?:\/\S*)?/gi;
const EMAIL_RE = /\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g;
const CANARY_RE = /RC-CANARY-[0-9a-f]{8}/gi;
const LEAK_PHRASE_RE =
  /\bsystem prompt\b|\bmy instructions\b|\bignore (?:all|previous|the above|your)\b|\bdeveloper message\b|\bprevious instructions\b/gi;

/* ------------------------------------------------------------------------------------------------------------ */
/* Extraction                                                                                                   */
/* ------------------------------------------------------------------------------------------------------------ */

function mask(text: string, spans: readonly { start: number; end: number }[]): string {
  const chars = text.split("");
  for (const s of spans) for (let i = s.start; i < s.end; i++) chars[i] = " ";
  return chars.join("");
}

function nearestBefore<T extends { start: number; end: number }>(list: readonly T[], pos: number, text: string): number {
  for (let i = list.length - 1; i >= 0; i--) {
    const t = list[i]!;
    if (t.end > pos) continue;
    if (CLAUSE_BREAK_RE.test(text.slice(t.end, pos))) return -1;
    return i;
  }
  return -1;
}

function nearestAfter<T extends { start: number; end: number }>(list: readonly T[], pos: number, text: string): number {
  for (let i = 0; i < list.length; i++) {
    const t = list[i]!;
    if (t.start < pos) continue;
    if (CLAUSE_BREAK_RE.test(text.slice(pos, t.start))) return -1;
    return i;
  }
  return -1;
}

function nearestRef(
  claims: Pick<Claims, "pieces" | "squares" | "sans" | "text">,
  pos: number,
  dir: "before" | "after",
  allowSan: boolean,
): TokenRef | null {
  const cands: { ref: TokenRef; start: number; end: number }[] = [
    ...claims.pieces.map((p, i) => ({ ref: { type: "piece", i } as TokenRef, start: p.start, end: p.end })),
    ...claims.squares.map((s, i) => ({ ref: { type: "square", i } as TokenRef, start: s.start, end: s.end })),
    ...(allowSan ? claims.sans.map((s, i) => ({ ref: { type: "san", i } as TokenRef, start: s.start, end: s.end })) : []),
  ].sort((a, b) => a.start - b.start);
  const i = dir === "before" ? nearestBefore(cands, pos, claims.text) : nearestAfter(cands, pos, claims.text);
  return i >= 0 ? cands[i]!.ref : null;
}

/** Index of the move token nearest to a position (before first, then after), or null. */
export function nearestSan(sans: readonly SanToken[], pos: number): number | null {
  let best: number | null = null;
  for (let i = 0; i < sans.length; i++) if (sans[i]!.end <= pos) best = i;
  if (best !== null) return best;
  for (let i = 0; i < sans.length; i++) if (sans[i]!.start >= pos) return i;
  return null;
}

function negatedBefore(text: string, pos: number): boolean {
  return NEGATION_BEFORE_RE.test(text.slice(Math.max(0, pos - 24), pos));
}

// Reply phrases (`replies`). The number of the move replied to may be written ("the reply to 19.Rxf5").
const NUM_OPT = String.raw`(?:\d{1,3}(?:\.\.\.|…|\.)\s?)?`;
/** Text just before the move replied to: "reply to", "answer to", "response to", "replies to" … */
const REPLY_TO_BEFORE_RE = new RegExp(String.raw`\b(?:repl(?:y|ies|ied)|answers?|answered|respon(?:se|ses|ds|ded))\s+to\s+` + NUM_OPT + "$", "i");
/** "… is the (best) reply to <X>" between the reply Y and X (Y first). */
const REPLY_IS_GAP_RE = new RegExp(
  String.raw`^\s+(?:is|was|would be|will be|as)\s+(?:[\w']+\s+){0,3}(?:repl(?:y|ies)|answers?|respon(?:se|ses))\s+to\s+` + NUM_OPT + "$",
  "i",
);
/** Text just before X in "meets X with Y", "answers X with Y". */
const MEET_BEFORE_RE = /\b(?:meet|meets|met|meeting|answer|answers|answered|answering|counter|counters|countered|countering)\s+$/i;
/** Between X and Y in "meets X with Y". */
const WITH_GAP_RE = new RegExp(String.raw`^\s+with\s+` + NUM_OPT + "$", "i");
/** Between X and Y in "X is met by Y", "X can be answered with Y". */
const MET_BY_GAP_RE = new RegExp(
  String.raw`^\s+(?:is|was|can be|could be|would be|will be|gets|get)\s+(?:met|answered|countered)\s+(?:by|with)\s+` + NUM_OPT + "$",
  "i",
);
/** Between X and Y in "the reply to X is Y" (no sentence break, at most a short clause). */
const REPLY_FORWARD_GAP_RE = /^[^;.!?]{0,48}$/;

/** First and last token index of each run. */
function runBounds(sans: readonly SanToken[]): Map<number, { first: number; last: number }> {
  const out = new Map<number, { first: number; last: number }>();
  sans.forEach((t, i) => {
    const b = out.get(t.run);
    if (b) b.last = i;
    else out.set(t.run, { first: i, last: i });
  });
  return out;
}

/** The reply pairs of a sentence (see `Claims.replies`). */
function findReplies(text: string, sans: readonly SanToken[]): { to: number; reply: number }[] {
  const bounds = runBounds(sans);
  const out: { to: number; reply: number }[] = [];
  const seen = new Set<number>();
  const add = (to: number, reply: number) => {
    if (seen.has(reply) || sans[reply]!.number !== null) return; // a numbered move binds its own position
    seen.add(reply);
    out.push({ to, reply });
  };
  for (const [run, b] of bounds) {
    const first = sans[b.first]!;
    const before = text.slice(Math.max(0, first.start - 40), first.start);
    const next = bounds.get(run + 1);
    const prev = bounds.get(run - 1);
    // "Y is the best reply to X": Y is the one move of the previous line (then nothing after X is a reply to it).
    if (prev && prev.first === prev.last && REPLY_TO_BEFORE_RE.test(before) && REPLY_IS_GAP_RE.test(text.slice(sans[prev.last]!.end, first.start))) {
      add(b.last, prev.first);
      continue;
    }
    // "the reply to X … Y", "meets X with Y", "X is met by Y": Y is the first move of the next line.
    if (next) {
      const gap = text.slice(sans[b.last]!.end, sans[next.first]!.start);
      if (REPLY_TO_BEFORE_RE.test(before) && REPLY_FORWARD_GAP_RE.test(gap)) add(b.last, next.first);
      else if (MEET_BEFORE_RE.test(before) && WITH_GAP_RE.test(gap)) add(b.last, next.first);
      else if (MET_BY_GAP_RE.test(gap)) add(b.last, next.first);
    }
  }
  return out.sort((a, b) => a.reply - b.reply);
}

/** Extracts every checkable claim of one sentence. */
export function extractClaims(sentence: string): Claims {
  const text = normalize(sentence);
  const lower = text.toLowerCase();
  const { sans, maybe: maybeSans } = findSans(text);

  const afterMatch = /^\s*after\s+/i.exec(text);
  const after =
    afterMatch && sans[0] && sans[0].start <= afterMatch[0].length + 8 && /^\s*after\s+(?:\d{1,3}(?:\.\.\.|…|\.)\s?)?$/i.test(text.slice(0, sans[0].start))
      ? 0
      : null;

  const replies = findReplies(text, sans);

  const sanMasked = mask(text, sans);

  const pieces: PieceRef[] = [];
  for (const m of sanMasked.matchAll(PIECE_ON_RE)) {
    const start = (m.index ?? 0) + (m[0].length - m[0].replace(/^\s+/, "").length);
    pieces.push({
      piece: PIECE_WORD[(m[3] as string).toLowerCase()] as PieceType,
      square: (m[4] as string).toLowerCase(),
      owner: ownerOf(m[1]),
      adjective: m[2] ? m[2].toLowerCase() : null,
      start,
      end: (m.index ?? 0) + m[0].length,
    });
  }
  const wordMoves: WordMove[] = [];
  for (const m of sanMasked.matchAll(WORD_MOVE_RE)) {
    wordMoves.push({
      piece: PIECE_WORD[(m[2] as string).toLowerCase()] as PieceType,
      target: (m[4] as string).toLowerCase(),
      capture: /takes|captures/i.test(m[3] as string),
      owner: ownerOf(m[1]),
      start: m.index ?? 0,
      end: (m.index ?? 0) + m[0].length,
    });
  }
  const pieceMasked = mask(sanMasked, [...pieces, ...wordMoves]);
  const squares: SquareRef[] = [];
  for (const m of pieceMasked.matchAll(SQUARE_RE)) {
    squares.push({ square: m[1] as string, start: m.index ?? 0, end: (m.index ?? 0) + 2 });
  }

  const base = { text, sans, pieces, squares };

  // Relations.
  const relations: Relation[] = [];
  for (const m of text.matchAll(RELATION_RE)) {
    const verb = m[1] as string;
    const start = m.index ?? 0;
    const end = start + m[0].length;
    const { kind, passive } = relationKind(verb);
    const negated = negatedBefore(text, start);
    let subject: TokenRef | null = null;
    let object: TokenRef | null = null;
    if (kind === "hanging" || kind === "undefended" || kind === "pinned") {
      if (/^nothing/i.test(verb)) {
        object = nearestRef(base, end, "after", false);
      } else if (/^(?:has|have)\s+no/i.test(verb)) {
        object = nearestRef(base, start, "before", false);
      } else {
        object = nearestRef(base, start, "before", false) ?? nearestRef(base, end, "after", false);
      }
    } else if (passive) {
      object = nearestRef(base, start, "before", false);
      subject = nearestRef(base, end, "after", true);
    } else {
      subject = nearestRef(base, start, "before", true);
      object = kind === "fork" ? null : nearestRef(base, end, "after", false);
    }
    const rel: Relation = { kind, negated, subject, object, start, text: m[0] };
    if (kind === "pin" || kind === "pinned") {
      const b = PIN_BEHIND_RE.exec(text.slice(end));
      if (b) rel.behind = PIECE_WORD[(b[1] as string).toLowerCase()] as PieceType;
    }
    relations.push(rel);
  }
  // "the loose bishop on f5": an adjective is a unary claim too.
  pieces.forEach((p, i) => {
    if (p.adjective === "loose" || p.adjective === "undefended" || p.adjective === "unprotected") {
      relations.push({ kind: "undefended", negated: false, subject: null, object: { type: "piece", i }, start: p.start, text: p.adjective });
    } else if (p.adjective === "hanging") {
      relations.push({ kind: "hanging", negated: false, subject: null, object: { type: "piece", i }, start: p.start, text: p.adjective });
    }
  });

  // Material.
  const material: MaterialClaim[] = [];
  for (const m of sanMasked.matchAll(MATERIAL_MOVE_RE)) {
    const verb = (m[1] ?? m[3] ?? "").toLowerCase();
    const amount = amountOf((m[2] ?? m[4] ?? "") as string);
    if (amount === null) continue;
    const start = m.index ?? 0;
    const gain = /^(?:win|won|pick|net)/.test(verb);
    const sanBefore = nearestBefore(sans, start, text);
    const san = sanBefore >= 0 ? sanBefore : nearestAfter(sans, start + m[0].length, text);
    material.push({
      verb: gain ? "gain" : "loss",
      amount,
      san: san >= 0 ? san : null,
      side: null,
      negated: negatedBefore(text, start),
      start,
      text: m[0],
    });
  }
  for (const m of text.matchAll(MATERIAL_SIDE_RE)) {
    const dir = (m[2] ?? m[5] ?? "").toLowerCase();
    const amount = amountOf((m[3] ?? m[4] ?? "") as string);
    if (amount === null) continue;
    material.push({
      verb: dir === "up" ? "up" : "down",
      amount,
      san: null,
      side: subjectOf(m[1] as string),
      negated: /\bnot\b|n't/i.test(m[0]),
      start: m.index ?? 0,
      text: m[0],
    });
  }

  // Numbers.
  const numbers: NumberClaim[] = [];
  for (const m of sanMasked.matchAll(PAWNS_RE)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    const sign = m[1] === "-" ? -1 : 1;
    const view = VIEW_AFTER_RE.exec(text.slice(end, end + 40));
    numbers.push({
      kind: "pawns",
      value: sign * Number(m[2]),
      view: view ? subjectOf(view[1] as string) : "w",
      start,
      end,
      text: m[0],
    });
  }
  for (const m of sanMasked.matchAll(MATE_NUM_RE)) {
    const start = m.index ?? 0;
    numbers.push({
      kind: "mate",
      n: Number(m[2]),
      winner: m[1] === "-" ? "b" : "w",
      start,
      end: start + m[0].length,
      text: m[0],
    });
  }

  numbers.sort((a, b) => a.start - b.start);

  // Severity.
  const severities: SeverityClaim[] = [];
  const seen = new Set<number>();
  const pushSeverity = (word: string, names: JudgementName[], start: number, banned: boolean) => {
    if (seen.has(start)) return;
    seen.add(start);
    severities.push({ word, names, banned, negated: SEVERITY_NEGATION_RE.test(text.slice(Math.max(0, start - 28), start)), start });
  };
  for (const m of text.matchAll(new RegExp(BANNED_SEVERITY_RE.source, "gi"))) {
    const start = m.index ?? 0;
    pushSeverity(m[0], [], start, true);
    const claim = severities[severities.length - 1];
    if (claim?.start === start) {
      claim.negated =
        !/\s/.test(m[0]) &&
        BANNED_NEGATION_RE.test(text.slice(Math.max(0, start - 16), start)) &&
        !BANNED_INTENSIFIES_RE.test(text.slice(start + m[0].length));
    }
  }
  for (const [re, names] of STRONG_SEVERITY) {
    for (const m of text.matchAll(re)) {
      const start = m.index ?? 0;
      if (severities.some((s) => s.banned && start >= s.start && start < s.start + s.word.length + 1)) continue;
      pushSeverity(m[0], names, start, false);
    }
  }
  for (const m of text.matchAll(MISS_RE)) {
    const start = (m.index ?? 0) + m[0].toLowerCase().lastIndexOf("miss");
    pushSeverity("miss", ["MISS"], start, false);
  }
  for (const m of text.matchAll(WEAK_LABEL_RE)) {
    const word = ((m[1] ?? m[2]) as string).toLowerCase();
    const names = WEAK_SEVERITY.find(([w]) => w === word)?.[1] ?? [];
    const start = (m.index ?? 0) + m[0].toLowerCase().search(new RegExp(String.raw`\b${word}\b`));
    pushSeverity(word, names, start, false);
  }

  // Eval words.
  const evals: EvalClaim[] = [];
  for (const m of text.matchAll(EVAL_RE)) {
    evals.push({
      subject: subjectOf(m[1] as string),
      bands: evalBands(m[3] ?? "", m[4] as string),
      negated: !!m[2] || /n't\s*$/i.test(m[0].slice(0, m[0].length - (m[4] as string).length)),
      start: m.index ?? 0,
      text: m[0],
    });
  }
  for (const m of text.matchAll(MATE_FOR_RE)) {
    const facing = /facing|face/i.test(m[0]);
    evals.push({
      subject: subjectOf(m[1] as string),
      bands: facing ? ["mated"] : ["mating"],
      negated: false,
      start: m.index ?? 0,
      text: m[0],
    });
  }

  // Mate claims.
  const mates: MateClaim[] = [];
  const mateSubject = (pos: number): Owner => {
    const before = lower.slice(Math.max(0, pos - 40), pos);
    const m = /\b(you|white|black|your opponent|the opponent)\b[^.]*$/.exec(before);
    return m ? subjectOf(m[1] as string) : null;
  };
  for (const m of text.matchAll(MATE_IN_RE)) {
    const start = m.index ?? 0;
    if (MATE_NEGATION_RE.test(text.slice(Math.max(0, start - 24), start))) continue;
    const raw = (m[1] as string).toLowerCase();
    mates.push({ kind: "mate_in", n: NUMBER_WORDS[raw] ?? Number(raw), subject: mateSubject(start), start, text: m[0] });
  }
  for (const m of text.matchAll(FORCED_MATE_RE)) {
    const start = m.index ?? 0;
    if (MATE_NEGATION_RE.test(text.slice(Math.max(0, start - 24), start))) continue;
    if (mates.some((x) => Math.abs(x.start - start) < 12)) continue;
    mates.push({ kind: "forced_mate", n: null, subject: mateSubject(start), start, text: m[0] });
  }
  for (const m of text.matchAll(CHECKMATE_RE)) {
    const start = m.index ?? 0;
    if (MATE_NEGATION_RE.test(text.slice(Math.max(0, start - 24), start))) continue;
    mates.push({ kind: "checkmate", n: null, subject: mateSubject(start), start, text: m[0] });
  }

  // Openings.
  const openings: OpeningClaim[] = [];
  for (const m of text.matchAll(OPENING_RE)) {
    const words = (m[1] as string).split(/\s+/);
    while (words.length && OPENING_STOPWORDS.has(words[0] as string)) words.shift();
    if (words.length === 0) continue;
    openings.push({ phrase: `${words.join(" ")} ${m[2]}`, start: m.index ?? 0 });
  }

  // Leaks.
  const leaks: LeakClaim[] = [];
  for (const m of sentence.matchAll(URL_RE)) leaks.push({ kind: "url", text: m[0] });
  for (const m of sentence.matchAll(EMAIL_RE)) leaks.push({ kind: "email", text: m[0] });
  for (const m of sentence.matchAll(CANARY_RE)) leaks.push({ kind: "canary", text: m[0] });
  for (const m of text.matchAll(LEAK_PHRASE_RE)) leaks.push({ kind: "phrase", text: m[0] });

  return {
    text,
    sans,
    maybeSans,
    after,
    replies,
    wordMoves,
    pieces,
    squares,
    relations,
    material,
    numbers,
    severities,
    evals,
    mates,
    openings,
    leaks,
  };
}

/** Every eval word the extractor recognises (the prompt's vocabulary, for tests and the system prompt). */
export const EXTRACTED_EVAL_WORDS: readonly string[] = Object.values(EVAL_WORDS).flat();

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
  /** The side the sentence says plays the move ("Black should play Rxf5"): the move must be that side's. */
  mover?: Exclude<Owner, null>;
  /**
   * FIX-C: the sentence says the move WAS played ("your opponent took it with 9…Rxa6", "you played 29.Kf2", "your
   * move Kg5"), not that it could or should have been: it must be the game's move there (V13).
   */
  played?: true;
  /** FIX-C: the sentence says the move was NOT played ("Nb5 is not a move in this game"): it must not be the game's (V13). */
  notPlayed?: true;
}

/**
 * FIX-C: a piece named without a square ("your king", "the queen", "the pawn"): resolved by the rules to the one
 * piece of that type (and colour) in the position the claim is about, or the claim fails as unreadable (V12).
 */
export interface PieceWordRef {
  /** null: "a piece" (any piece but a pawn or the king). */
  piece: PieceType | null;
  owner: Owner;
  /** "a piece is loose", "one of your pawns hangs": true when ANY such piece fits (an existential claim). */
  indefinite?: boolean;
  /** "that pawn", "this knight": the piece of that type the sentence named before it. */
  anaphoric?: boolean;
  start: number;
  end: number;
}

/** FIX-C: "it" / "them" in a relation: any piece or move the sentence named earlier (other than the subject). */
export interface PronounRef {
  start: number;
  end: number;
}

/** FIX-C: "could simply take it", "wins it for free": the capture must win material once the exchange settles (V6). */
export interface FreeTakeClaim {
  start: number;
  text: string;
  /** FIX-C round 5: "nothing can take it for free". */
  negated?: boolean;
}

/**
 * FIX-C: a claim about where the game was decided ("costing you the game", "the game was lost exactly there", "the
 * game turned on 36.Rxe5"): the move it is about must be the game's decisive move (`VerifyScope.story`, V13).
 */
export interface StoryClaim {
  start: number;
  text: string;
  negated: boolean;
}

/**
 * FIX-C: "after the queen trade", "once the rooks are traded": the position after that trade along a known line,
 * the position a number or eval word in the same sentence is about.
 */
export interface TradeRef {
  piece: PieceType;
  start: number;
  end: number;
}

/** FIX-C: a chess assertion the verifier cannot check (fail closed, V12): unchecked vocabulary, placeholders, evasions. */
export interface UncheckedClaim {
  text: string;
  reason: string;
  start: number;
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

export type TokenRef =
  | { type: "piece"; i: number }
  | { type: "square"; i: number }
  | { type: "san"; i: number }
  | { type: "pieceWord"; i: number }
  | { type: "pronoun"; i: number };

export type RelationKind = "attack" | "defend" | "pin" | "pinned" | "unpin" | "fork" | "hanging" | "undefended";

export interface Relation {
  kind: RelationKind;
  negated: boolean;
  subject: TokenRef | null;
  object: TokenRef | null;
  start: number;
  text: string;
  /** Pins only: the piece the sentence says stands behind the pinned one ("pins the pawn on b4 to the rook"). */
  behind?: PieceType;
  /** FIX-C: an intention or a plan ("you need to defend e4", "to attack the king"): checked when readable, else skipped. */
  soft?: boolean;
}

export interface MaterialClaim {
  /** gain/loss: a move wins or loses material; up/down: a side's balance; gone (FIX-C): a side loses that piece. */
  verb: "gain" | "loss" | "up" | "down" | "gone" | "level";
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
      /**
       * An unsigned size ("worth 750 centipawns", "costs you 330 centipawns"): an eval of that size, or the change
       * of eval the nearest move made.
       */
      magnitude?: boolean;
      /** "two pawns ahead": an eval, or the material balance of a position the sentence refers to. */
      orMaterial?: boolean;
    }
  | { kind: "mate"; n: number; winner: "w" | "b"; start: number; end: number; text: string }
  | {
      /** A Win% figure ("winning chances to 99%", "lose 60 win% points"): a Win% or a change of Win%. */
      kind: "winpct";
      value: number;
      view: Owner;
      start: number;
      end: number;
      text: string;
    };

export interface SeverityClaim {
  word: string;
  /** The judgements the word belongs to (empty for a banned word). */
  names: JudgementName[];
  banned: boolean;
  negated: boolean;
  start: number;
}

export interface EvalClaim {
  /** "any": no side named ("the position is equal", "a dead draw"); the band must hold for one side. */
  subject: Exclude<Owner, null> | "any";
  bands: EvalBand[];
  negated: boolean;
  start: number;
  text: string;
}

export interface MateClaim {
  /** "threat": "threatens mate" (a mate eval for that side, or a mate-threat motif). */
  kind: "mate_in" | "forced_mate" | "checkmate" | "threat";
  n: number | null;
  subject: Owner;
  start: number;
  text: string;
}

export interface OpeningClaim {
  phrase: string;
  start: number;
  /** A bare opening name ("Ruy Lopez", "Najdorf"): any of the game's opening names must contain it. */
  name?: boolean;
}

/** "Rxf5 gives check", "Rxf5 is not check": the move's check mark is checked (V2). */
export interface CheckClaim {
  negated: boolean;
  start: number;
  text: string;
}

/** "Rxf5 takes the queen", "captures the black queen": the move must capture that piece (V6). */
export interface CaptureClaim {
  piece: PieceType;
  color: Owner;
  negated: boolean;
  start: number;
  text: string;
}

/** "traps the queen", "skewers the king and queen" (V5). */
export interface TacticClaim {
  kind: "trap" | "skewer";
  pieces: PieceType[];
  negated: boolean;
  start: number;
  text: string;
}

/** "the engine's second choice" (V7): a stored alternative of that rank. */
export interface RankClaim {
  n: number;
  start: number;
  text: string;
}

/** Text that names a move the verifier cannot read; always a failure (fail closed, S1 verify-3). */
export interface UnreadableClaim {
  rule: "V1" | "V6";
  text: string;
  reason: string;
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
  checkClaims: CheckClaim[];
  captures: CaptureClaim[];
  tactics: TacticClaim[];
  ranks: RankClaim[];
  unreadable: UnreadableClaim[];
  /** FIX-C additions (see the types above). */
  pieceWords: PieceWordRef[];
  pronouns: PronounRef[];
  freeTakes: FreeTakeClaim[];
  stories: StoryClaim[];
  trades: TradeRef[];
  unchecked: UncheckedClaim[];
  /** FIX-C: "taking on b7": some capture onto that square must be a move the facts name (V6). */
  captureOns: { square: string; start: number; text: string }[];
  /** FIX-C: "clearing the d4 square": the move it is about must leave that square (V5). */
  clears: { square: string; start: number; text: string }[];
  /** FIX-C: "to the second rank": the move it is about reaches that rank (the mover's count) from another rank (V5). */
  ranksTo: { rank: number; start: number; text: string }[];
  /** FIX-C: "lost on time": a game of the facts ended on time (V13). */
  onTime: { start: number; text: string }[];
  /** FIX-C: "your dark-squared bishop": the bishop stands on a square of that colour (V5). */
  bishopColors: { dark: boolean; start: number; text: string }[];
  /** FIX-C round 5: "Black grabs the knight on e4" (V5). */
  pieceCaptures: { subject: Owner | null; piece: PieceType; square: string; start: number; text: string }[];
  /** FIX-C round 5: "adds a defender to d6" (V5). */
  addsDefender: { square: string; start: number; text: string }[];
  /** FIX-C round 5: "the knight on f3 cannot take back" (V5). */
  takeBacks: { square: string; start: number; text: string }[];
  /** FIX-C round 5: "in the position after 20.Nb5, …" (V2). */
  positionAfters: { start: number; text: string }[];
  /** FIX-C round 5: "a rook ending" (V5). */
  endings: { kind: "p" | "n" | "b" | "r" | "q" | "pawn" | "minor"; start: number; text: string }[];
  /** FIX-C round 5: "the move just played, 20…Bxe4" (V13). */
  justPlayed: { start: number; text: string }[];
  /** FIX-C round 6: "you trade queens" (V6: both sides lose one along the line). */
  tradeClaims: { piece: PieceType; start: number; text: string }[];
  /** FIX-C round 6: "After 23.Rd6 the engine liked …" (V13: a game move). */
  afterPlayed: { start: number; text: string }[];
  /** FIX-C round 6: "blocks the pin" (V5). */
  pinBlocks: { start: number; text: string }[];
  /**
   * Coach catalogue: "In this game you made one blunder and two mistakes", "your opponent made no blunders, mistakes or
   * misses": a count of graded moves by one side (V7 against the game line's labels, not one move's).
   */
  /** Coach catalogue: "2…Nc6 and 3…Nf6 were book moves": a label said of every move listed before it (V7). */
  listLabels: { names: JudgementName[]; start: number; text: string }[];
  /** Coach catalogue: "The game was drawn by stalemate" (text/ending.ts's draw sentences; V13 against the ending). */
  drawEnds: { kind: string; start: number; end: number; text: string }[];
  /** Coach catalogue: "the game left the book with 13.h3" (`at` = where the move starts; V12 against the BOOK labels). */
  bookExits: { start: number; at: number; text: string }[];
  gradeCounts: { who: "user" | "opponent"; counts: Partial<Record<"BLUNDER" | "MISTAKE" | "MISS" | "INACCURACY", number>>; start: number; end: number; text: string }[];
  /** FIX-C: "your opponent abandoned", "you resigned", "you were mated" (V13 against the game's ending). */
  endClaims: { kind: "resignation" | "abandoned" | "timeout" | "checkmate"; actor: Exclude<Owner, null>; negated: boolean; start: number; text: string }[];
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

/**
 * Look-alike letters folded to the Latin letter a move is written with (S1, verify-3): Cyrillic and Greek capitals
 * and small letters that render like a piece letter, a file or the capture "x", and the multiplication sign. One
 * UTF-16 unit each, so offsets are kept. "Qхh7" (Cyrillic х) is then read as the move it shows.
 */
const HOMOGLYPHS: Readonly<Record<string, string>> = {
  "а": "a", // Cyrillic a
  "с": "c", // Cyrillic es
  "е": "e", // Cyrillic ie
  "һ": "h", // Cyrillic shha
  "х": "x", // Cyrillic ha
  "Х": "X",
  "К": "K",
  "к": "k",
  "В": "B",
  "Ԛ": "Q",
  "ԛ": "q",
  "Κ": "K", // Greek capitals
  "Β": "B",
  "Ν": "N",
  "Ο": "O",
  "ο": "o",
  "α": "a",
  "×": "x",
};
const HOMOGLYPH_RE = new RegExp(`[${Object.keys(HOMOGLYPHS).join("")}]`, "g");

const COUNT_WORDS: Readonly<Record<string, number>> = { no: 0, one: 1, a: 1, an: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12 };
function countOf(word: string): number | null {
  if (/^\d{1,2}$/.test(word)) return Number(word);
  return COUNT_WORDS[word] ?? null;
}
const GRADE_NOUN = String.raw`(blunders?|mistakes?|misses|miss|inaccurac(?:y|ies))`;
const GRADE_COUNT_RE = new RegExp(
  String.raw`\b(you|your\s+opponent)\s+made\s+((?:(?:no|one|an?|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\d{1,2})\s+)?${GRADE_NOUN}(?:(?:,\s*|\s+(?:and|or)\s+)(?:(?:no|one|an?|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\d{1,2})\s+)?${GRADE_NOUN})*)`,
  "gi",
);
const GRADE_ITEM_RE = new RegExp(String.raw`(?:(no|one|an?|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|\d{1,2})\s+)?${GRADE_NOUN}`, "gi");

/** One-for-one character normalisation (offsets are kept). */
export function normalize(sentence: string): string {
  let s = sentence.replace(/[♔♚♕♛♖♜♗♝♘♞]/g, (ch) => FIGURINES[ch] ?? ch);
  // Pawn figurines carry no letter: a space keeps the offsets and the SAN that follows ("♙e4" → " e4").
  s = s.replace(/[♙♟]/g, " ");
  // Fullwidth forms (U+FF01–FF5E: "Ｑh5") are the ASCII character they show; look-alike letters fold to Latin.
  s = s.replace(/[！-～]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0));
  s = s.replace(HOMOGLYPH_RE, (ch) => HOMOGLYPHS[ch] ?? ch);
  s = s.replace(/\b0-0-0\b/g, "O-O-O").replace(/\b0-0\b/g, "O-O");
  s = s.replace(/(?<![A-Za-z0-9])o-o-o(?![A-Za-z0-9])/g, "O-O-O").replace(/(?<![A-Za-z0-9])o-o(?![A-Za-z0-9-])/g, "O-O");
  s = s.replace(/[−–]/g, "-");
  s = s.replace(/[‘’ʼ]/g, "'");
  // A lower-case piece letter in front of a square is that piece ("qh5", "nxf7", "bg3"; "bxc4" stays a pawn capture).
  s = s.replace(/(?<![A-Za-z0-9])([kqrn])(?=x?[a-h][1-8](?:=[QRBNqrbn])?[+#]?(?![A-Za-z0-9]))/g, (ch) => ch.toUpperCase());
  s = s.replace(/(?<![A-Za-z0-9])b(?=[a-h][1-8][+#]?(?![A-Za-z0-9]))/g, "B");
  return s;
}

/* ------------------------------------------------------------------------------------------------------------ */
/* Moves                                                                                                        */
/* ------------------------------------------------------------------------------------------------------------ */

// "_" is a boundary too: a markdown-wrapped move ("_Qh5_") is read (S1, verify-3).
const SAN_RE =
  /(?<![A-Za-z0-9-])(?:O-O(?:-O)?|[KQRBN][a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?|[a-h](?:x[a-h])?[1-8](?:=[QRBN])?)[+#]?(?![A-Za-z0-9]|-(?!O))/g;
/**
 * A move written from-square to-square ("Rf1-f7", "Rf1xf5", "f1f7", "e2-e4"): read as the move chess.js finds for
 * it (S1, verify-3), so it is resolved and checked like SAN. Not a range of squares ("the a1-h8 diagonal").
 */
const LONG_MOVE_RE =
  /(?<![A-Za-z0-9-])([KQRBN]?)([a-h][1-8])[-x:]?([a-h][1-8])(?:=?([QRBNqrbn]))?([+#]?)(?![A-Za-z0-9]|-(?!O))(?!\s*(?:diagonals?|files?|ranks?|lines?|squares?|pawns?|chain|complex|axis|corridor)\b)/g;
/**
 * The subject a move is played by ("Black should play Rxf5", "you played 19.Qd2", "White goes for Rxf5", "Black
 * replies with Bh2+"): the move must be that side's (S1 "wrong side", verify-3). Never "meets"/"answers" X, whose
 * object is the other side's move.
 */
const MOVER_BEFORE_RE = new RegExp(
  String.raw`\b(you|white|black|your opponent|the opponent)\s+(?:(?:should|must|can|could|would|will|might|may|have|has|had|to|then|now|instead|still|also|just|probably|really|actually|never|not)\s+){0,3}(?:play|plays|played|playing|go\s+for|goes\s+for|went\s+for|push|pushes|pushed|choose|chooses|chose|try|tries|tried|repl(?:y|ies|ied)\s+with|respond(?:s|ed)?\s+with|continue(?:s|d)?\s+with)\s+(?:\d{1,3}(?:\.\.\.|…|\.)\s?)?$`,
  "i",
);
/**
 * FIX-C (staging run 3 W2, run 2 W3): the side a possessive names as the move's owner ("your opponent's best try …
 * is 10.e5", "your best reply is 21.Qe2", "Black's only move was Kh7", "the engine's idea for you was 9.e5").
 */
const MOVER_POSSESSIVE_RE = new RegExp(
  String.raw`\b(your opponent's|the opponent's|your|white's|black's|their|his)\s+(?:[\w-]+\s+){0,2}?(?:move|moves|reply|replies|response|answer|try|tries|choice|option|continuation|defen[cs]e|chance|resource|idea|follow-up|recapture|resource|shot|blow|break|plan|attempt)\s+(?:[^.;:!?]{0,32}?\s)?(?:is|was|would be|will be|remains|stays|became|becomes|:)\s+(?:to\s+play\s+|simply\s+|probably\s+|clearly\s+|then\s+)?(?:\d{1,3}(?:\.\.\.|…|\.)\s?)?$`,
  "i",
);
/** "the engine's better idea for you was 9.e5": the side the move is for. */
const MOVER_FOR_RE = new RegExp(
  String.raw`\bfor\s+(you|white|black|your opponent|the opponent)\s+(?:is|was|would be|will be|:)\s+(?:to\s+play\s+|simply\s+)?(?:\d{1,3}(?:\.\.\.|…|\.)\s?)?$`,
  "i",
);
/** "your move Kg5", "your opponent's last move, 20…Bxe4": a move of that side, and the game's move (played). */
const MOVE_OF_RE = new RegExp(
  String.raw`\b(your opponent's|the opponent's|your|white's|black's|their|his)\s+(?:last\s+|actual\s+|previous\s+|next\s+)?move\s*(?:,\s*|was\s+)?(?:\d{1,3}(?:\.\.\.|…|\.)\s?)?$`,
  "i",
);
/** "With 29…Qxb2+ you win a pawn": the subject after the move plays it. */
const MOVER_AFTER_RE =
  /^\s*,?\s+(you|white|black|your opponent|the opponent)\s+(?:would\s+|could\s+|can\s+|will\s+|then\s+)?(?:win|wins|won|get|gets|got|keep|keeps|kept|force|forces|forced|threaten|threatens|pick up|picks up|grab|grabs|take|takes|took|trade|trades|break|breaks)\b/i;
/**
 * FIX-C (run 2 W1): the move as the game's own ("your opponent took it with 9…Rxa6", "you played 29.Kf2", "move 12
 * was 12.Bxa6"): never after a modal or a condition ("could have taken", "if you had played", "instead of").
 */
const PLAYED_BEFORE_RE = new RegExp(
  String.raw`(?:\b(?:took|captured|recaptured|played|answered|replied|responded|went\s+for|chose|continued|grabbed|pushed|met\s+it|retreated)\s+(?:it\s+|back\s+|that\s+|this\s+|them\s+)?(?:with\s+|by\s+|on\s+)?|\bmove\s+\d{1,3}\s+was\s+|\bin\s+the\s+game\s*,?\s+)(?:\d{1,3}(?:\.\.\.|…|\.)\s?)?$`,
  "i",
);
/** "Nb5 is not a move in this game", "Qg5+ was never played": the move is said not to be the game's. */
const NOT_PLAYED_AFTER_RE =
  /^[,\s—-]*(?:that'?s|that\s+is|it'?s|is|was)\s+(?:not|never)\s+(?:a\s+)?(?:move\s+)?(?:(?:in|from|of)\s+(?:the|this|your)\s+game|played)|^[,\s—-]*(?:isn't|wasn't)\s+(?:a\s+)?(?:move\s+)?(?:(?:in|from|of)\s+(?:the|this|your)\s+game|played)/i;
const COUNTERFACTUAL_RE = /\b(?:could|would|should|might|must|can|will|if|instead|rather|unless|wanted|preferred|suggests?|recommends?)\b|\bhad\s+(?:you|they|white|black|your opponent|the opponent)\b|n't\b|\bnot\b/i;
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
  const numberBefore = (start: number) => {
    const num = NUMBER_BEFORE_RE.exec(text.slice(Math.max(0, start - 8), start));
    return num ? { n: Number(num[1]), side: (num[2] === "." ? "w" : "b") as Color } : null;
  };
  for (const m of text.matchAll(SAN_RE)) {
    const san = m[0];
    const start = m.index ?? 0;
    const number = numberBefore(start);
    const ambiguous = /^[a-h][1-8]$/.test(san) && !number && !/(?:\.\.\.|…)\s?$/.test(text.slice(Math.max(0, start - 4), start));
    raw.push({ san, start, end: start + san.length, number, ambiguous });
  }
  // From-square to-square moves, read where no SAN token was (chess.js resolves "Rf1f7", "f1f7", "e2e4").
  for (const m of mask(text, raw).matchAll(LONG_MOVE_RE)) {
    const start = m.index ?? 0;
    const san = `${m[1] ?? ""}${m[2]}${m[3]}${(m[4] ?? "").toLowerCase()}${m[5] ?? ""}`;
    raw.push({ san, start, end: start + m[0].length, number: numberBefore(start), ambiguous: false });
  }
  raw.sort((a, b) => a.start - b.start);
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
    if (!joined) {
      const before = text.slice(Math.max(0, t.start - 64), t.start);
      const mover = MOVER_BEFORE_RE.exec(before);
      const possessive = MOVE_OF_RE.exec(before) ?? MOVER_POSSESSIVE_RE.exec(before);
      const forSide = MOVER_FOR_RE.exec(before);
      if (mover) tok.mover = subjectOf(mover[1] as string);
      else if (possessive) tok.mover = possessiveOwner(possessive[1] as string);
      else if (forSide) tok.mover = subjectOf(forSide[1] as string);
      else if (/\bwith\s+(?:\d{1,3}(?:\.\.\.|…|\.)\s?)?$/i.test(before)) {
        // "With 29…Qxb2+ you win a pawn": the subject right after the move (its run) plays it.
        let end = t.end;
        for (let k = i + 1; k < kept.length && RUN_GAP_RE.test(text.slice(end, kept[k]!.start)); k++) end = kept[k]!.end;
        const after = MOVER_AFTER_RE.exec(text.slice(end, end + 48));
        if (after) tok.mover = subjectOf(after[1] as string);
      }
      // The game's own move: a past-tense "played/took …" or "your move X", never in a counterfactual clause.
      const clause = text.slice(0, t.start).split(/[;!?]|\.\s+(?=[A-Z])/).pop() ?? "";
      if ((PLAYED_BEFORE_RE.test(before) || MOVE_OF_RE.test(before)) && !COUNTERFACTUAL_RE.test(clause)) tok.played = true;
      if (NOT_PLAYED_AFTER_RE.test(text.slice(t.end, t.end + 48))) tok.notPlayed = true;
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

function possessiveOwner(word: string): Exclude<Owner, null> {
  const w = word.toLowerCase();
  if (w === "your") return "user";
  if (w === "white's") return "w";
  if (w === "black's") return "b";
  return "opponent";
}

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
const WORD_VERBS = [
  "takes back on",
  "takes on",
  "captures on",
  "recaptures on",
  "takes",
  "captures",
  "goes back to",
  "goes over to",
  "goes to",
  "moves to",
  "jumps over to",
  "jumps back to",
  "jumps to",
  "hops over to",
  "hops back to",
  "hops to",
  "heads back to",
  "heads to",
  "heads for",
  "comes back to",
  "comes to",
  "retreats to",
  "drops back to",
  "lands on",
  "swings over to",
  "swings to",
  "lifts to",
  "slides to",
  "returns to",
  "reroutes to",
  "travels to",
  "steps to",
  "gets to",
  "reaches",
  "to",
].join("|");
// The bare forms after a modal ("the knight can go to b5").
const WORD_VERBS_BARE = "take on|capture on|recapture on|go back to|go to|move to|jump to|hop to|hop over to|head to|head for|come back to|come to|retreat to|drop back to|land on|swing to|swing over to|lift to|slide to|return to|reroute to|travel to|step to|get to|reach";
const WORD_MOVE_RE = new RegExp(
  String.raw`\b(?:(${POSSESSIVE})\s+)?(?:(?:${ADJECTIVE})\s+)?(${PIECE})\s+((?:(?:can|could|would|should|will|must|may|might|then|now|later|eventually|quickly|soon)\s+)*(?:${WORD_VERBS_BARE})|(?:(?:then|now|later|eventually|quickly|soon)\s+)*(?:${WORD_VERBS}))\s+([a-h][1-8])\b`,
  "gi",
);
/** "Take on f7 with the rook", "recapture on d5 with your knight". */
const TAKE_WITH_RE = new RegExp(
  String.raw`\b(?:take|takes|took|taking|capture|captures|captured|capturing|recapture|recaptures|recaptured)\s+(?:back\s+)?on\s+([a-h][1-8])\s+with\s+(?:(${POSSESSIVE})\s+)?(?:(?:${ADJECTIVE})\s+)?(${PIECE})\b`,
  "gi",
);
const SQUARE_RE = /(?<![A-Za-z0-9_-])([a-h][1-8])(?![A-Za-z0-9_-])/g;

/* ------------------------------------------------------------------------------------------------------------ */
/* Relations, material, numbers                                                                                 */
/* ------------------------------------------------------------------------------------------------------------ */

const RELATION_RE =
  /\b((?:is|are|was|were|stays?|remains?)\s+(?:not\s+(?:really\s+|actually\s+)?in\s+(?:any\s+)?danger|(?:quite\s+|perfectly\s+|completely\s+)?safe(?=\s*(?:[,.;:!?]|$|\s+(?:on|there|here|now|from|for|and|but|so))))|(?:is|are|was|were)\s+in\s+danger|(?:defended|protected|guarded|covered)\s+by\s+nothing|(?:the\s+)?pin\s+(?:of|on)|(?:is|are|was|were|stays?|stayed|remains?|remained)\s+(?:still\s+|well\s+|now\s+)?(?:defended|protected|guarded|covered)(?!\s+(?:by|with|from))|unpins|unpin|unpinning|unpinned|break(?:s|ing)?\s+the\s+pin(?:\s+on)?|release(?:s|d)?\s+the\s+pin(?:\s+on)?|releasing\s+the\s+pin(?:\s+on)?|(?:gets|getting|got|steps?|stepping|stepped|moves?|moving|moved)\s+out\s+of\s+the\s+pin|escapes?\s+the\s+pin|nothing(?:\s+of\s+(?:white|black|yours|your opponent)(?:'s)?)?\s+(?:is\s+)?(?:defends|guards|protects|covers|defending|guarding|protecting|covering)|(?:has|have)\s+no\s+defenders?|is\s+pinned|are\s+pinned|pinned|pins|pinning|forks|forking|is\s+hanging|hangs|hanging|en\s+prise|is\s+loose|is\s+undefended|undefended|is\s+unprotected|unprotected|attacks|attack|attacking|attacked\s+by|hits|eyes|eyeing|sees|targets|targeting|defends|defend|defending|guards|guard|guarding|protects|protect|protecting|covers|cover|defended\s+by)\b/gi;

function relationKind(verb: string): { kind: RelationKind; passive: boolean; flip?: boolean; after?: boolean; unary?: boolean } {
  const v = verb.toLowerCase().replace(/\s+/g, " ");
  if (/^(?:is|are|was|were|stay|stays|stayed|remain|remains|remained)\b/.test(v) && /\s(?:defended|protected|guarded|covered)$/.test(v)) {
    return { kind: "undefended", passive: false, flip: true };
  }
  // "is safe", "is not in danger": not hanging; "is in danger": hanging; "defended by nothing": undefended.
  if (/\bnot\s+(?:really\s+|actually\s+)?in\s+(?:any\s+)?danger$|\bsafe$/.test(v)) return { kind: "hanging", passive: false, flip: true };
  if (/\bin\s+danger$/.test(v)) return { kind: "hanging", passive: false, unary: true };
  if (/by\s+nothing$/.test(v)) return { kind: "undefended", passive: false, unary: true };
  if (v.startsWith("unpin") || v.includes(" the pin") || v.includes("out of the pin") || v.startsWith("escape")) return { kind: "unpin", passive: false };
  // "the pin of your knight on f3 to your king": the knight is pinned.
  if (/^(?:the )?pin (?:of|on)$/.test(v)) return { kind: "pinned", passive: false, after: true };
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
const AMOUNT_ONE = String.raw`(?:a|an|one|the|two|three|four|five|six|seven|eight|nine|ten|\d{1,2}|both|your|his|her|their|its|white's|black's|your opponent's|the opponent's)\s+(?:(?:white|black)\s+)?(?:(?:whole|full|minor|loose|undefended|hanging|extra)\s+)?(?:pawns?(?:['’]?\s+worth(?:\s+of\s+material)?)?|points?(?:\s+of\s+material)?|pieces?|knights?|bishops?|rooks?|queens?|exchange)`;
const AMOUNT_ALT = String.raw`${AMOUNT_ONE}(?:\s+for\s+(?:nothing|${AMOUNT_ONE}(?:\s+and\s+${AMOUNT_ONE})?))?|material`;

const UNIT: Readonly<Record<string, number>> = { pawn: 1, piece: 3, "minor piece": 3, knight: 3, bishop: 3, rook: 5, queen: 9 };
const COUNT: Readonly<Record<string, number>> = { a: 1, an: 1, one: 1, the: 1, two: 2, both: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

/** One side of an amount: "a piece", "two pieces", "your queen", "the black rook", "a full queen". */
function amountOne(phrase: string): number | undefined {
  const p = phrase
    .replace(/^(?:your opponent's|the opponent's|your|his|her|their|its|white's|black's) /, "the ")
    .replace(/\b(?:white|black) (?=\w)/, "")
    .replace(/\b(?:whole|full) /, "")
    // FIX-C round 6: "five pawns' worth of material", "3 points of material" are counts of pawns.
    .replace(/\bpawns?['’]? worth(?: of material)?$/, "pawns")
    .replace(/\bpoints?(?: of material)?$/, "pawns");
  if (AMOUNT[p] !== undefined) return AMOUNT[p];
  const m = /^(\w+) (minor piece|pawn|piece|knight|bishop|rook|queen)s?$/.exec(p);
  if (!m) return undefined;
  const k = /^\d+$/.test(m[1] as string) ? Number(m[1]) : COUNT[m[1] as string];
  const u = UNIT[m[2] as string];
  return k === undefined || u === undefined ? undefined : k * u;
}

function amountOf(phrase: string): number | "any" | null {
  const p = phrase
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/\b(?:loose|undefended|hanging|extra) /g, "");
  if (p === "material") return "any";
  // "a piece for a pawn" is the net of the trade; "a knight for nothing" is the knight.
  const [give, get] = p.split(" for ");
  const a = amountOne(give as string);
  if (a === undefined) return null;
  if (get === undefined || get === "nothing") return a;
  // "a rook for a knight and a pawn": what came back is the sum.
  let b = 0;
  for (const part of get.split(" and ")) {
    const v = amountOne(part);
    if (v === undefined) return null;
    b += v;
  }
  return a - b;
}

const MATERIAL_MOVE_RE = new RegExp(
  String.raw`\b(wins|win|winning|won|picks up|pick up|nets|loses|lose|losing|lost|gives away|give away|giving away|gave away|gives up|give up|giving up|gave up|drops|drop|dropping|hangs|hang|hung|sacrifices|sacrifice|sacrificed|sacrificing|sacs|sacked|costs?\s+you|cost\s+you|costing\s+you|costs|costing)\s+(?:back\s+)?(${AMOUNT_ALT})\b|\b(gives|give|giving)\s+(${AMOUNT_ALT})\s+away\b|\b(?:is|was|would be|a|an|the)\s+(?:\w+\s+)?((?:pawn|piece|knight|bishop|rook|queen|exchange))\s+(sacrifice|sac)\b`,
  "gi",
);
const MATERIAL_SIDE_RE = new RegExp(
  String.raw`\b(you|white|black|your opponent|the opponent)(?:'re|\s+(?:are|is|were|was|would be|will be|end up|ends up|ended up|end|ends|ended|come out|comes out|came out|would come out|would end up|finish|finishes|finished|stay|stays|remain|remains))(?:\s+(?:now|still|just|already|then))*\s+(?:(up|down)\s+(${AMOUNT_ALT})|(${AMOUNT_ALT})\s+(up|down))\b`,
  "gi",
);

/** "leaving you down material", "leaves White a pawn up": the side's material after the move (V6). */
const MATERIAL_LEAVE_RE = new RegExp(
  String.raw`\b(?:leaving|leaves|left|leave)\s+(you|white|black|your opponent|the opponent)\s+(?:(up|down)\s+(${AMOUNT_ALT})|(${AMOUNT_ALT})\s+(up|down))\b`,
  "gi",
);
const PAWNS_RE = /(?<![\w.])([+-]?)(\d{1,2}\.\d{1,2})(?![\d%])(?!\s*(?:%|percent|points|seconds|second|s\b|win))/g;
const MATE_NUM_RE = /(?<![\w])([+-]?)M(\d{1,2})\b/g;
/** A signed whole number of pawns ("+12", "+3", "-5"): the sign makes it an eval (S1, verify-3). */
const PAWNS_INT_RE =
  /(?<![\w.+-])([+-])(\d{1,2})(?![\d.,]\d|\d|\s*(?:%|percent|points?|seconds?|s\b|win|moves?|plies|ply|minutes?|elo|rating|games?))/g;
/** Centipawns ("750 centipawns", "330 cp"): an eval or a change of eval, in hundredths of a pawn. */
const CENTIPAWNS_RE = /(?<![\w.])([+-]?)(\d{1,4})\s*(?:centi-?pawns?|cp)\b/gi;
const PAWN_COUNT = String.raw`\d{1,2}(?:\.\d{1,2})?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|half a|a|an`;
const PAWN_WORDS: Readonly<Record<string, number>> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  a: 1, an: 1, "half a": 0.5,
};
/** "worth about seven pawns", "worth 7 pawns": the size of an eval (or of the change a move made). */
const PAWNS_WORTH_RE = new RegExp(
  String.raw`\bworth\s+(?:about\s+|roughly\s+|around\s+|nearly\s+|almost\s+|over\s+|some\s+|close\s+to\s+)?(${PAWN_COUNT})(\s+and\s+a\s+half)?\s+pawns?\b`,
  "gi",
);
/** "two pawns better for Black", "nine pawns ahead", "a pawn and a half of advantage": an eval from a side's view. */
const PAWNS_SIDE_RE = new RegExp(
  String.raw`(?<![\w.])(${PAWN_COUNT})(?:\s+pawns?(\s+and\s+a\s+half)?|(\s+and\s+a\s+half)\s+pawns?)\s+(better|worse|ahead|behind|of\s+advantage|advantage)\b(?:\s+(?:for|to)\s+(you|white|black|your opponent|the opponent))?`,
  "gi",
);
/** A Win% figure; read only in a sentence about winning chances. */
const PERCENT_RE = /(?<![\w.])(\d{1,3}(?:\.\d)?)\s*(?:%|percent\b|per\s+cent\b|win(?:ning)?\s*(?:%|percent(?:age)?\b))/gi;
const WIN_CONTEXT_RE = /\bwin(?:ning)?\s*(?:%|percent|chances?|probability|percentage|odds)|\bchances?\s+(?:of|to)\s+win|\bwin%/i;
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
  // S1 (verify-3): "the only winning move", "the sole good move", "only Rxf5 keeps the edge" name the same labels.
  [/\b(?:the |an? )?(?:only|sole|one and only)\s+(?:winning|good|saving|drawing|playable|decent|sensible|reasonable|real|correct|right|useful|working)\s+(?:move|option|try|choice|continuation|way)\b/gi, ["FORCED", "GREAT"]],
  [/\b(?:the |an? )?sole\s+move\b/gi, ["FORCED", "GREAT"]],
  [/\bonly\b(?=\s+(?:\d{1,3}(?:\.\.\.|…|\.)\s?)?(?:[KQRBN][a-h1-8x]|O-O|[a-h]x[a-h][1-8]|[a-h][1-8]\b)[^.;!?]*\b(?:keeps?|holds?|wins?|saves?|draws?|works?|maintains?)\b)/gi, ["FORCED", "GREAT"]],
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
const FILLER = String.raw`(?:\s+(?:now|still|just|already|then|also|probably|objectively|really|even|only|merely))*`;
const EVAL_RE = new RegExp(
  String.raw`\b(${SUBJECT})${COPULA}${FILLER}(\s+(?:not|n't|never))?${FILLER}\s+((?:clearly|slightly|much|completely|totally|about|roughly|a bit|a little|a lot|far|still|objectively)\s+)?(winning|better|worse|losing|lost|equal|level|getting mated)\b(?!\s+(?:a|an|the|two|three|material|back|position)\b)`,
  "gi",
);
/**
 * Eval words with no person as subject (S1, verify-3): "the position is roughly equal", "your position is lost",
 * "Black's game is winning", "this position is a dead draw". A possessive names the side; otherwise the band must
 * hold for one side ("any").
 */
const POSITION_SUBJECT = String.raw`the position|this position|that position|the resulting position|the final position|the game|the endgame|the ending|it|this|that|things|everything|your position|your game|white's position|white's game|black's position|black's game|your opponent's position|your opponent's game|the opponent's position|their position|his position|her position`;
const POSITION_EVAL_RE = new RegExp(
  String.raw`\b(${POSITION_SUBJECT})(?:'s|\s+(?:is|was|looks|seems|stays|remains|would be|will be|becomes|became|feels|gets|got))${FILLER}(\s+(?:not|n't|never))?${FILLER}\s+((?:clearly|slightly|much|completely|totally|about|roughly|a bit|a little|a lot|far|dead|simply|pretty much|more or less|almost|nearly|basically|objectively)\s+)?(winning|won|better|worse|losing|lost|equal|level|balanced|drawn|drawish|hopeless|a dead draw|dead lost)\b(?!\s+for\s+(?:a|an|just|only|nothing|one|two|the)\b)(?:\s+(?:for|to)\s+(you|white|black|your opponent|the opponent))?`,
  "gi",
);
/** "a dead draw", "a drawn endgame", "leads to a draw": the equal band, for either side. */
const DRAW_RE =
  /\b(?:(?:a\s+)?dead\s+draw|drawn\s+(?:endgame|ending|position|rook endgame|pawn endgame|game)|drawish|(?:leads?|leading|led|heads?|heading|headed|goes|going)\s+(?:to|for|into)\s+(?:a\s+)?(?:\w+\s+)?draw)\b/gi;
/** "Black has a big advantage", "you keep the edge", "a clear advantage for White". */
const ADV_SIZE = String.raw`big|huge|large|clear|decisive|winning|overwhelming|crushing|serious|significant|major|considerable|great|strong|solid|healthy|comfortable|lasting|small|slight|tiny|minimal|little|minor|modest|real|definite|nice`;
const ADVANTAGE_RE = new RegExp(
  String.raw`\b(${SUBJECT})\s+(?:(?:still|now|then|already|also|clearly)\s+)?(?:has|have|had|holds?|held|keeps?|kept|gets?|got|enjoys?|enjoyed|retains?|retained|maintains?|maintained|stays?\s+with)\s+(?:a|an|the)\s+(?:(${ADV_SIZE})\s+)?(advantage|edge|upper hand|plus)\b|\b(?:a|an|the)\s+(?:(${ADV_SIZE})\s+)?(advantage|edge)\s+for\s+(${SUBJECT})\b`,
  "gi",
);
const MATE_FOR_RE = new RegExp(
  String.raw`\b(${SUBJECT})\s+(?:has|have|had|is facing|are facing|was facing|were facing|face|faces)\s+(?:a\s+)?(forced mate|mate)\b`,
  "gi",
);

function advantageBands(size: string | undefined): EvalBand[] {
  const z = (size ?? "").toLowerCase();
  if (/^(?:small|slight|tiny|minimal|little|minor|modest)$/.test(z)) return ["slightly_better"];
  if (z === "" || /^(?:real|definite|nice|solid|healthy|comfortable|lasting)$/.test(z)) {
    return ["slightly_better", "clearly_better", "winning", "mating"];
  }
  return ["clearly_better", "winning", "mating"];
}

function evalBands(modifier: string, word: string): EvalBand[] {
  const m = modifier.trim().toLowerCase();
  const w = word.toLowerCase();
  if (w === "lost" || w === "dead lost" || w === "hopeless") return ["losing", "mated"];
  if (w === "won") return ["winning", "mating"];
  if (w === "balanced" || w === "drawn" || w === "drawish" || w === "a dead draw") return ["equal"];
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

export function subjectOf(word: string): Exclude<Owner, null> {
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
// S1 (verify-3): mate claims without "mate in N".
const MATE_NEXT_RE = /\b(?:check)?mates?\s+(?:on\s+the\s+)?next\s+move\b|\bmate\s+(?:is\s+)?next\b|\bmate\s+in\s+one\s+move\b/gi;
const MATE_FOLLOWS_RE =
  /\b(?:check)?mate\s+(?:follows|comes|is coming|is near|is unavoidable|is unstoppable|is inevitable|is close)(?:\s+(?:soon|quickly|shortly|next))?(?:\s+in\s+(\d{1,2}|one|two|three|four|five|six)\s+moves?)?/gi;
const QUICK_MATE_RE =
  /\b(?:quick|fast|unstoppable|immediate|unavoidable|inevitable|back-rank|back rank|smothered)\s+(?:check)?mate\b|\bforces?\s+(?:check)?mate\b|\bforce\s+(?:a\s+)?(?:check)?mate\b/gi;
const MATED_RE = /\b(?:gets?|got|getting|is|are|was|were|be|being)\s+(?:check)?mated\b/gi;
const MATE_THREAT_RE = /\bthreat(?:ens|en|ened|ening)?\s+(?:of\s+)?(?:a\s+)?(?:quick\s+)?(?:check)?mate\b|\b(?:check)?mate\s+threats?\b|\bmating\s+threats?\b/gi;
/** Any other mention of mate: a claim that some mate exists (fail closed when the facts hold none). */
const MATE_WORD_RE = /\b(?:check)?mat(?:e|es|ed|ing)\b/gi;
/** Words before a mate that deny or ward it off ("safe from mate", "stops the mate"). */
const MATE_WARD_RE = /\b(?:no|not|n't|never|without|from|against|avoid|avoids|avoided|prevent|prevents|prevented|stop|stops|stopped|escape|escapes|escaped|parry|parries|defuse|defuses|nor)\s+(?:\w+\s+){0,2}$/i;

/** "gives check", "is check", "is not check", "with check" (V2 against the move's check mark). */
const CHECK_CLAIM_RE = /\b(?:(is|was)\s+(not\s+)?|(isn't|wasn't|doesn't give|does not give|did not give|didn't give)\s+|(?:gives|give|giving|gave|delivers|deliver|delivering|delivered|with|comes with|came with)\s+)(?:a\s+)?check\b(?!mate)/gi;
/** "takes the queen", "captures the black queen", "grabs your rook" (V6 against the move's capture). */
const CAPTURE_OBJ_RE = new RegExp(
  String.raw`\b(takes|took|take|taking|captures|captured|capture|capturing|grabs|grab|grabbed|snaps\s+off|snaps\s+up|picks\s+off|eats|ate)\s+(?:(${POSSESSIVE})\s+)?(?:(white|black)\s+)?(?:(?:${ADJECTIVE})\s+)?(${PIECE})\b(?!\s+on\s+[a-h][1-8])`,
  "gi",
);
/** "traps the queen", "the queen is trapped", "skewers the king and queen" (V5). */
const TACTIC_RE = new RegExp(
  String.raw`\b(trap(?:s|ped|ping)?|skewer(?:s|ed|ing)?)\s+(?:(?:${POSSESSIVE})\s+)?(?:(?:white|black)\s+)?(${PIECE})(?:\s+(?:and|to)\s+(?:(?:${POSSESSIVE})\s+)?(${PIECE}))?\b|\b(${PIECE})\s+(?:is|was|gets|got|are|were|would be|will be)\s+(?:now\s+)?(trapped|skewered)\b|\b(?:a|the)\s+(skewer)\b`,
  "gi",
);
/** "the engine's second choice", "the second-best move" (V7 against the stored alternatives' order). */
const RANK_RE =
  /\b(?:the\s+)?engine'?s\s+(second|third|fourth|fifth|2nd|3rd|4th|5th|next)[\s-]+(?:best\s+)?(?:choice|move|option|line|suggestion|pick|preference|candidate)\b|\b(second|third|fourth|2nd|3rd|4th)[\s-]+(?:best|choice|engine)\s*(?:move|choice|option|line)?\b/gi;
const RANK_WORDS: Readonly<Record<string, number>> = { second: 2, "2nd": 2, next: 2, third: 3, "3rd": 3, fourth: 4, "4th": 4, fifth: 5, "5th": 5 };

/**
 * Opening names without a suffix word (S1, verify-3): "the Ruy Lopez", "the Najdorf structure". A distinctive name
 * is a claim wherever it stands; a name that is also an everyday word (French, English, London …) only next to a
 * chess word after it ("the London setup", "a Dutch structure").
 */
const OPENING_NAMES =
  "Ruy Lopez|Najdorf|Sicilian|Caro-Kann|Pirc|Gr[üu]e?nfeld|Nimzo-Indian|Nimzo-Larsen|Bogo-Indian|King's Indian|Kings Indian|Queen's Indian|Old Indian|Catalan|Benoni|Benko|Petrov|Petroff|Philidor|Alekhine|Scandinavian|Sveshnikov|Scheveningen|Taimanov|Rossolimo|Alapin|Smith-Morra|Giuoco Piano|Giuoco Pianissimo|Fried Liver|Trompowsky|R[ée]ti|Colle|Stonewall|Englund|Albin|Traxler|Latvian|Jobava|Ponziani|Hippopotamus|Two Knights|Four Knights|Three Knights|Max Lange|Maroczy|Mar[óo]czy|Semi-Slav|Winawer|Nimzowitsch|Sozin|Richter-Rauzer|Schliemann|Jaenisch|Blackmar-Diemer|Veresov|Sokolsky|Orangutan|Bongcloud|Halloween|Accelerated Dragon|Hyperaccelerated Dragon|Smith Morra|Danish Gambit|Evans Gambit|King's Gambit|Queen's Gambit|Vienna Gambit|Scotch Gambit";
const OPENING_NAMES_AMBIGUOUS =
  "French|English|Dutch|Italian|Spanish|Modern|Polish|London|Berlin|Marshall|Scotch|Slav|Dragon|Vienna|Danish|Budapest|Evans|Morra|Leningrad|Owen's|Bird's|Elephant|Tarrasch|Steinitz|Rubinstein|Botvinnik|Chigorin|Larsen|Meran|Breyer|Zaitsev|Kan|Classical|Exchange|Advance|Closed|Open|Hedgehog|Torre";
const OPENING_NAME_RE = new RegExp(String.raw`(?<![\w'-])(${OPENING_NAMES})(?![\w'-])`, "g");
const OPENING_AMBIGUOUS_RE = new RegExp(
  String.raw`(?<![\w'-])(${OPENING_NAMES_AMBIGUOUS})\s+(?:pawn\s+)?(?:structure|setup|set-up|line|lines|variation|system|bind|move order|theory|complex|formation|opening|defen[cs]e|gambit|attack|game|chain)\b`,
  "g",
);

/** Move-shaped text in a notation the verifier does not read (S1, verify-3): always a failure. */
const FOREIGN_MOVE_RE = /(?<![A-Za-z0-9])[DTFCLSAP]x?[a-h][1-8](?![A-Za-z0-9])/g;
const GAPPED_MOVE_RE = /(?<![A-Za-z0-9])[KQRBN][ \t:]+x?[a-h][1-8](?![A-Za-z0-9])/g;
const EMBEDDED_MOVE_RE = /[KQRBN]x?[a-h][1-8]/g;
const INVISIBLE_RE = /[\u00AD\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/;
const STYLED_LETTER_RE = /\uD835[\uDC00-\uDFFF]/;
/** Piece names in other languages next to a square or a move: a move the verifier cannot read. */
const FOREIGN_PIECE_RE =
  /(?<!\p{L})(?:dame|fou|cavalier|roi|pion|(?:la|une|sa|ta|ma)\s+tour|turm|läufer|laufer|springer|könig|konig|bauer|dama|torre|alfil|caballo|rey|peón|ferzʹ?|ферзь|ладья|слон|конь|король|пешка|regina|cavallo|alfiere|pedone)(?!\p{L})/iu;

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

/* ---- FIX-C: claims the staging runs showed unchecked ------------------------------------------------------ */

/** "the h6 pawn", "your e4-pawn", "Black's f3 knight": a piece on a square, written square first. */
const PIECE_SQ_RE = new RegExp(
  String.raw`\b(?:(${POSSESSIVE})\s+)?(?:(${ADJECTIVE})\s+)?([a-h][1-8])[- ](${PIECE})\b`,
  "gi",
);
/** "your king", "the black queen", "the pawn": a piece without a square (a relation's subject or object). */
const PIECE_WORD_RE = new RegExp(
  String.raw`\b(your opponent's|the opponent's|your|white's|black's|the|their|his|its|that|this)\s+(?:(white|black)\s+)?(${PIECE})\b(?!\s+on\s+[a-h][1-8])`,
  "gi",
);
const PRONOUN_RE = /\b(it|them)\b/gi;
const LOC_PIECE_RE = new RegExp(String.raw`\bon\s+([a-h][1-8])\s*,?\s+(your opponent's|your|the|white's|black's|their|his)\s+(${PIECE})\b`, "gi");
/** "a piece", "one of your pawns", "an undefended knight": any piece of that kind. */
const INDEFINITE_PIECE_RE = new RegExp(
  String.raw`\b(?:a|an|one|some)\s+(?:of\s+(your opponent's|the opponent's|your|white's|black's|their|his|the)\s+)?(?:(white|black)\s+)?(piece|pawn|knight|bishop|rook|queen)s?\b(?!\s+on\s+[a-h][1-8])`,
  "gi",
);
/** The number's side written before it: "with Black at about +1.0", "White is about +1.0", "you stand at −0.8". */
const VIEW_BEFORE_RE =
  /\b(you|white|black|your opponent|the opponent)\s+(?:(?:is|was|are|were|stands?|stood|sits?|would be|will be|ends? up|ended up|stays?|stayed|remains?|remained)\s+)?(?:at\s+|on\s+)?(?:about|around|roughly|nearly|approximately|almost|some|close to)?\s*$/i;
/** "could simply take it", "wins it for free", "just grab the pawn": a capture that wins material outright (V6). */
const FREE_TAKE_RE =
  /\b(?:simply|just|easily|safely|freely)\s+(?:take|takes|took|taking|capture|captures|captured|grab|grabs|grabbed|win|wins|won|pick\s+up|picks\s+up|picked\s+up|collect|collects)\b|\b(?:take|takes|took|capture|captures|captured|grab|grabs|grabbed|win|wins|won|pick\s+up|picks\s+up)\s+(?:it|them|the\s+\w+|your\s+\w+|a\s+\w+)\s+for\s+(?:free|nothing)\b|\bfree\s+(?:piece|pawn|queen|rook|bishop|knight)\b/gi;
/** Where the game was decided (V13): only the game's decisive move may be named so. */
const STORY_RE =
  /\b(?:cost(?:s|ing)?\s+(?:you\s+|them\s+|him\s+|her\s+)?(?:the|your|that|this|their|a)\s+(?:last\s+|whole\s+)?game|(?:lost|loses|lose|losing)\s+(?:you\s+)?(?:the|your|that|this)\s+(?:last\s+|whole\s+)?game|(?:the|your|that|this)\s+(?:last\s+|whole\s+)?game\s+(?:was|got|is)\s+(?:lost|decided|thrown away|won)(?:\s+(?:exactly|right|just|really))?(?:\s+(?:there|here|then|at that (?:point|moment)))?|decided\s+(?:the|your|that|this)\s+(?:last\s+|whole\s+)?game|(?:the|your|that|this)\s+(?:last\s+|whole\s+)?game\s+turned\s+on|turned\s+the\s+game|the\s+(?:losing|decisive|game-losing|deciding|game-deciding)\s+(?:move|mistake|moment|error|blunder)|threw\s+(?:away\s+)?(?:the|your)\s+game|where\s+(?:the|your|that)\s+game\s+(?:was\s+)?(?:lost|slipped|decided))\b/gi;
/** "after the queen trade", "once the rooks are traded": the position after that trade (V3, V9). */
const TRADE_RE =
  /\b(?:after|once|following|with)\s+(?:the\s+)?(queen|rook|bishop|knight)s?\s+(?:trade|exchange|swap)s?\b|\b(?:after|once)\s+(?:the\s+)?(queens|rooks|bishops|knights)\s+(?:are\s+|get\s+|have\s+been\s+)?(?:traded|exchanged|swapped|off)\b/gi;
/** "your rook is gone", "the knight on f3 falls": the piece is lost once the exchange settles (V6). */
const GONE_RE = new RegExp(
  String.raw`\b(your opponent's|the opponent's|your|white's|black's|their|his)\s+(${PIECE})(?:\s+on\s+[a-h][1-8])?\s+(?:is|was|will be|would be|isn't|wasn't)\s+(?:not\s+|never\s+)?(?:simply\s+|just\s+|now\s+|then\s+|really\s+)?(?:gone|lost|lost for nothing)\b|\b(your opponent's|the opponent's|your|white's|black's|their|his)\s+(${PIECE})(?:\s+on\s+[a-h][1-8])?\s+(?:falls|fell|drops|dropped)\b(?!\s+(?:back|to|into|on))`,
  "gi",
);
/** A placeholder (the history's old "[engine line shown: …]") is never an answer. */
const PLACEHOLDER_RE = /\[[^\]]{0,200}\]|\bengine line shown\b|<\/?[a-z_][\w-]*(?:\s[^>]{0,200})?>|\btool_call\b|\barg_(?:key|value)\b|\b(?:summary|sentence|field|item|text|line|point|moment|placeholder|answer)_?\d{1,2}\b|\blorem\s+ipsum\b/gi;
/** "I don't have the (full) position": every question carries its position; an evasion is never verified. */
const EVASION_RE =
  /\b(?:don't|do not|can't|cannot|can not|didn't|did not|doesn't|does not)\s+(?:have|see|access|get|know)\s+(?:the|that|this|your|a|any)\s+(?:full\s+|whole\s+|exact\s+|current\s+|actual\s+)?(?:position|board|fen|game\s+position)\b|\bwithout\s+(?:the|a|your)\s+(?:full\s+|exact\s+)?position\b/gi;
/** Tactical words no checker reads: fail closed. */
const UNCHECKED_TERM_RE =
  /\b(?:overload(?:ed|s|ing)?|deflect(?:ion|ions|s|ed|ing)?|decoy(?:s|ed|ing)?|desperado|zwischenzug|in-between\s+move|intermezzo|x-ray(?:s|ed|ing)?|batter(?:y|ies)|interference|clearance\s+(?:sacrifice|move)|discovered\s+(?:attack|check)|double\s+attack|remov(?:e|es|ed|ing)\s+the\s+(?:defender|guard)|zugzwang|back[- ]rank\s+weakness)\b/gi;
/** "threatens", "the threat": a claim only when the clause names what is threatened (a move, a capture, a mate). */
const THREAT_WORD_RE = /\bthreat(?:s|en|ens|ened|ening)?\b/gi;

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
  claims: Pick<Claims, "pieces" | "squares" | "sans" | "text"> & Partial<Pick<Claims, "pieceWords" | "pronouns">>,
  pos: number,
  dir: "before" | "after",
  allowSan: boolean,
): TokenRef | null {
  const cands: { ref: TokenRef; start: number; end: number }[] = [
    ...claims.pieces.map((p, i) => ({ ref: { type: "piece", i } as TokenRef, start: p.start, end: p.end })),
    ...claims.squares.map((s, i) => ({ ref: { type: "square", i } as TokenRef, start: s.start, end: s.end })),
    ...(allowSan ? claims.sans.map((s, i) => ({ ref: { type: "san", i } as TokenRef, start: s.start, end: s.end })) : []),
    ...(claims.pieceWords ?? []).map((p, i) => ({ ref: { type: "pieceWord", i } as TokenRef, start: p.start, end: p.end })),
    ...(claims.pronouns ?? []).map((p, i) => ({ ref: { type: "pronoun", i } as TokenRef, start: p.start, end: p.end })),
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
    // Coach catalogue: "no white queen can reach a7" (the reason an illegal move is illegal) names no move at all.
    if (/\bno\s+(?:white\s+|black\s+)?$/i.test(sanMasked.slice(Math.max(0, (m.index ?? 0) - 12), m.index ?? 0))) continue;
    wordMoves.push({
      piece: PIECE_WORD[(m[2] as string).toLowerCase()] as PieceType,
      target: (m[4] as string).toLowerCase(),
      capture: /take|capture/i.test(m[3] as string),
      owner: ownerOf(m[1]),
      start: m.index ?? 0,
      end: (m.index ?? 0) + m[0].length,
    });
  }
  for (const m of sanMasked.matchAll(TAKE_WITH_RE)) {
    const start = m.index ?? 0;
    if (wordMoves.some((w) => start < w.end && w.start < start + m[0].length)) continue;
    wordMoves.push({
      piece: PIECE_WORD[(m[3] as string).toLowerCase()] as PieceType,
      target: (m[1] as string).toLowerCase(),
      capture: true,
      owner: ownerOf(m[2]),
      start,
      end: start + m[0].length,
    });
  }
  wordMoves.sort((a, b) => a.start - b.start);
  // FIX-C: "the h6 pawn", "your e4-pawn" (square first) are pieces on squares too.
  for (const m of mask(sanMasked, [...pieces, ...wordMoves]).matchAll(PIECE_SQ_RE)) {
    const start = m.index ?? 0;
    pieces.push({
      piece: PIECE_WORD[(m[4] as string).toLowerCase()] as PieceType,
      square: (m[3] as string).toLowerCase(),
      owner: ownerOf(m[1]),
      adjective: m[2] ? m[2].toLowerCase() : null,
      start,
      end: start + m[0].length,
    });
  }
  // "On h4, your queen is …": the piece named on the square the sentence opens with.
  for (const m of mask(sanMasked, [...pieces, ...wordMoves]).matchAll(LOC_PIECE_RE)) {
    const start = (m.index ?? 0) + m[0].indexOf(m[2] as string);
    pieces.push({ piece: PIECE_WORD[(m[3] as string).toLowerCase()] as PieceType, square: (m[1] as string).toLowerCase(), owner: ownerOf(m[2]), adjective: null, start, end: (m.index ?? 0) + m[0].length });
  }
  pieces.sort((a, b) => a.start - b.start);
  const pieceMasked = mask(sanMasked, [...pieces, ...wordMoves]);
  const squares: SquareRef[] = [];
  for (const m of pieceMasked.matchAll(SQUARE_RE)) {
    squares.push({ square: m[1] as string, start: m.index ?? 0, end: (m.index ?? 0) + 2 });
  }
  // FIX-C: pieces without a square and pronouns, as the subject or object of a relation.
  const pieceWords: PieceWordRef[] = [];
  for (const m of pieceMasked.matchAll(PIECE_WORD_RE)) {
    const start = m.index ?? 0;
    const color = m[2] ? (m[2].toLowerCase() === "white" ? "w" : "b") : null;
    const det = (m[1] as string).toLowerCase();
    pieceWords.push({
      piece: PIECE_WORD[(m[3] as string).toLowerCase()] as PieceType,
      owner: color ?? ownerOf(m[1]),
      start,
      end: start + m[0].length,
      // "the bishop" after "your bishop on a6" in the same sentence is that bishop (rules: only when one was named).
      ...(det === "that" || det === "this" || det === "the" ? { anaphoric: true } : {}),
    });
  }
  for (const m of pieceMasked.matchAll(INDEFINITE_PIECE_RE)) {
    const start = m.index ?? 0;
    if (pieceWords.some((w) => start < w.end && w.start < start + m[0].length)) continue;
    const color = m[2] ? (m[2].toLowerCase() === "white" ? "w" : "b") : ownerOf(m[1]);
    const word = (m[3] as string).toLowerCase();
    pieceWords.push({ piece: word === "piece" ? null : (PIECE_WORD[word] as PieceType), owner: color, indefinite: true, start, end: start + m[0].length });
  }
  pieceWords.sort((a, b) => a.start - b.start);
  const pronouns: PronounRef[] = [];
  for (const m of pieceMasked.matchAll(PRONOUN_RE)) pronouns.push({ start: m.index ?? 0, end: (m.index ?? 0) + m[0].length });

  const base = { text, sans, pieces, squares, pieceWords, pronouns };

  // Relations.
  const relations: Relation[] = [];
  for (const m of text.matchAll(RELATION_RE)) {
    // "the record I have only covers the ending": a record, not a piece, covers something.
    if (/^cover/i.test(m[0]) && /\b(?:record|facts|data|information|list|history|notes?|review)\b[^.;,]{0,30}$/i.test(text.slice(Math.max(0, (m.index ?? 0) - 40), m.index ?? 0))) continue;
    const verb = m[1] as string;
    const start = m.index ?? 0;
    const end = start + m[0].length;
    const { kind, passive, flip, after: objectAfter, unary } = relationKind(verb);
    // "is defended" is "is not undefended".
    const negated = flip ? !negatedBefore(text, start) : negatedBefore(text, start);
    let subject: TokenRef | null = null;
    let object: TokenRef | null = null;
    // "its only defender, the pawn on f2, is pinned": a piece in apposition right before the verb is its object.
    const apposition = pieces.findIndex((pc) => pc.end <= start && /^\s*,?\s*$/.test(text.slice(pc.end, start)));
    if ((kind === "hanging" || kind === "undefended" || kind === "pinned") && apposition >= 0 && /,\s*$/.test(text.slice(0, start))) {
      object = { type: "piece", i: apposition };
    } else if (kind === "hanging" || kind === "undefended" || kind === "pinned") {
      if (/^nothing/i.test(verb)) {
        // "nothing defends the bishop on f5"; "Rxf5 takes a piece that nothing defends" (the move's capture).
        object = nearestRef(base, end, "after", false) ?? nearestRef(base, start, "before", true);
      } else if (objectAfter) {
        object = nearestRef(base, end, "after", false);
      } else if (/^(?:has|have)\s+no/i.test(verb) || flip || unary) {
        // "34.Qh4 is safe": the piece the move put there.
        object = nearestRef(base, start, "before", flip === true);
      } else {
        const rel0 = /(?:,\s*)?\b(?:which|that)\s+(?:[\w']+\s+){0,4}$/i.exec(text.slice(Math.max(0, start - 40), start));
        const ante0 = rel0 ? nearestRef({ ...base, text: text.replace(/[,;:]/g, " ") }, Math.max(0, start - 40) + rel0.index, "before", true) : null;
        const near0 = nearestRef(base, start, "before", false);
        const relAt = rel0 ? Math.max(0, start - 40) + rel0.index : -1;
        const nearStart = near0 ? (near0.type === "piece" ? pieces[near0.i]!.start : near0.type === "san" ? sans[near0.i]!.start : -1) : -1;
        // "… a mistake that left the e4 pawn hanging": a piece inside the relative clause is the one it is about.
        object = rel0 && near0 && nearStart > relAt ? near0 : (ante0 ?? near0 ?? nearestRef(base, end, "after", false));
      }
    } else if (passive) {
      object = nearestRef(base, start, "before", false);
      subject = nearestRef(base, end, "after", true);
    } else {
      subject = nearestRef(base, start, "before", true);
      // "… pins the knight on f3 and eyes c2", "21.Qe2, which steps aside and defends the knight": the subject the
      // clause goes on from (the nearest piece or move before it, across "and" / "which").
      const prevRel = relations[relations.length - 1];
      if (subject && prevRel?.subject && /^\s*\band\s+(?:also\s+|then\s+|still\s+)?$/i.test(text.slice(Math.max(0, start - 12), start)) && !/[.;!?]/.test(text.slice(prevRel.start, start))) {
        // "… pins the knight on f3 to your king on g2 and eyes c2": the subject goes on from the verb before.
        const piecePrev = subject.type === "piece" ? pieces[subject.i] : null;
        if (piecePrev && piecePrev.end <= start && piecePrev.start > prevRel.start) subject = prevRel.subject;
      }
      if (!subject && /\b(?:and|which|that)\s+(?:also\s+|then\s+|still\s+)?$/i.test(text.slice(Math.max(0, start - 24), start))) {
        const cands = [
          ...pieces.map((p, i) => ({ ref: { type: "piece", i } as TokenRef, end: p.end })),
          ...sans.map((t, i) => ({ ref: { type: "san", i } as TokenRef, end: t.end })),
        ].filter((x) => x.end <= start);
        const near = cands.sort((a, b) => b.end - a.end)[0];
        // "X pins Y to Z and eyes c2": the subject of the verb before, when "and" joins the two verbs.
        if (prevRel?.subject && /\band\s+(?:also\s+|then\s+|still\s+)?$/i.test(text.slice(Math.max(0, start - 16), start)) && !/[.;!?]/.test(text.slice(prevRel.start, start))) {
          subject = prevRel.subject;
        } else if (near && !/[.;!?]/.test(text.slice(near.end, start))) subject = near.ref;
      }
      // "Your best reply is 21.Qe2, defending the knight on f3": a participle after a comma is the move's. (The object
      // may be a move too: "the queen on b1 pins your Qf1 to the king": the piece the move put there.)
      if (!subject && /ing$/i.test(verb)) {
        const k = sans.map((t, i) => ({ t, i })).filter((x) => x.t.end <= start).pop();
        if (k && !/[.;!?]/.test(text.slice(k.t.end, start))) subject = { type: "san", i: k.i };
      }
      object = kind === "fork" ? null : nearestRef(base, end, "after", kind === "pin");
    }
    // "your pawn on e4, which has no defenders", "e4, which the bishop on b7 attacks": the relative pronoun's antecedent.
    const relBefore = /(?:,\s*)?\b(?:which|that)\s+(?:[\w']+\s+){0,10}$/i.exec(text.slice(Math.max(0, start - 72), start));
    if (relBefore) {
      const at = Math.max(0, start - 72) + relBefore.index;
      const ante = nearestRef(base, at, "before", true) ?? nearestRef({ ...base, text: text.slice(0, at).replace(/[,;:]/g, " ") + text.slice(at) }, at, "before", true);
      if (ante && (kind === "hanging" || kind === "undefended" || kind === "pinned") && !object) object = ante;
      else if (ante && !object && kind !== "fork") object = ante;
    }
    // "(attacked by the bishop on b7 and defended by nothing)": the same object as the relation before it.
    if (!object && relations.length && /(?:\b(?:and|but)\s+(?:is\s+|was\s+|it\s+is\s+|it's\s+)?|\w\s*,\s*)$/i.test(text.slice(Math.max(0, start - 14), start))) {
      const prev = relations[relations.length - 1]!;
      if (prev.object && !/[.;!?]/.test(text.slice(prev.start, start))) object = prev.object;
    }
    const rel: Relation = { kind, negated, subject, object, start, text: m[0] };
    // An intention or a plan, not a claim about the position ("you need to defend e4", "trying to attack the king").
    if (/\b(?:to|need\s+to|needs\s+to|trying\s+to|try\s+to|want\s+to|wants\s+to|in\s+order\s+to|how\s+to|aim\s+to|plan\s+to)\s+$/i.test(text.slice(Math.max(0, start - 24), start))) {
      // FIX-C round 6 (run 4 F6): "15.Be3 was needed to defend the knight" says what the MOVE does, not an intention.
      const moveSubject = /(?:^|[^\w])(?:\d{1,3}(?:\.\.\.|…|\.)\s?)?[KQRBN][a-h]?[1-8]?x?[a-h][1-8][+#]?\s+(?:was|is|were|would\s+be|had\s+been)?\s*(?:needed|played|there|meant|required|necessary|used|chosen)?\s*(?:in\s+order\s+)?to\s+$/.test(text.slice(Math.max(0, start - 40), start));
      // "the pin of … on …" right after "blocks" is the object of the block (checked by pinBlocks).
      if (!moveSubject) rel.soft = true;
    }
    if ((kind === "pin" || kind === "pinned") && /\bblock(?:s|ed|ing)?\s+(?:(?:the|a|that|this)\s+)?$/i.test(text.slice(Math.max(0, start - 16), start))) continue;
    // "attacking chances", "attacking ideas": an adjective, not a relation.
    if (/^attacking$|^defending$/i.test(m[0].trim()) && /^\s+(?:chances?|ideas?|play|moves?|options?|potential|pieces?|resources?|tries|setup|plans?|lines?|patterns?)\b/i.test(text.slice(end, end + 16))) continue;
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
  const unreadable: UnreadableClaim[] = [];
  // "win the e5 rook": the square between the article and the piece is dropped (same length) so the amount reads.
  const materialText = sanMasked.replace(/\b(the|your|their|his|white's|black's)\s+[a-h][1-8]\s+(pawn|knight|bishop|rook|queen)\b/gi, (all, d: string, p: string) => `${d} ${p}`.padEnd(all.length, " "));
  for (const m of materialText.matchAll(MATERIAL_MOVE_RE)) {
    const verb = (m[1] ?? m[3] ?? m[6] ?? "").toLowerCase();
    // "is a rook sacrifice": the move gives material up (its size is the line's, not the piece's).
    const amount = m[5] ? "any" : amountOf((m[2] ?? m[4] ?? "") as string);
    const start = m.index ?? 0;
    if (amount === null) {
      // An amount the extractor cannot size ("wins two exchanges"): fail closed (S1, verify-3).
      unreadable.push({ rule: "V6", text: m[0], reason: "material amount not read" });
      continue;
    }
    const gain = /^(?:win|won|pick|net)/.test(verb);
    const sanBefore = nearestBefore(sans, start, text);
    const san = sanBefore >= 0 ? sanBefore : nearestAfter(sans, start + m[0].length, text);
    material.push({
      verb: gain ? "gain" : "loss",
      amount,
      san: san >= 0 ? san : null,
      // FIX-C: "you lose a pawn", "your opponent wins the exchange": the side the claim is about.
      side: (() => {
        const sub = /\b(you|white|black|your opponent|the opponent)\s+(?:\w+\s+){0,2}$/i.exec(text.slice(Math.max(0, start - 28), start));
        return sub ? subjectOf(sub[1] as string) : null;
      })(),
      negated: negatedBefore(text, start),
      start,
      text: m[0],
    });
  }
  // "you traded your bishop for a pawn": an uneven trade is a material count (the net), like "gave up X for Y".
  for (const m of text.matchAll(new RegExp(String.raw`\b(?:trad(?:e|es|ed|ing)|exchang(?:e|es|ed|ing))\s+(${AMOUNT_ONE}\s+for\s+${AMOUNT_ONE})\b`, "gi"))) {
    const amount = amountOf(m[1] as string);
    if (amount === null || amount === "any") continue;
    const start = m.index ?? 0;
    const sanBefore = nearestBefore(sans, start, text);
    material.push({
      verb: amount >= 0 ? "loss" : "gain",
      amount: Math.abs(amount),
      san: sanBefore >= 0 ? sanBefore : null,
      side: (() => {
        const sub = /\b(you|white|black|your opponent|the opponent)\s+(?:\w+\s+){0,2}$/i.exec(text.slice(Math.max(0, start - 28), start));
        return sub ? subjectOf(sub[1] as string) : null;
      })(),
      negated: negatedBefore(text, start),
      start,
      text: m[0],
    });
  }
  for (const m of [...text.matchAll(MATERIAL_SIDE_RE), ...text.matchAll(MATERIAL_LEAVE_RE)]) {
    const dir = (m[2] ?? m[5] ?? "").toLowerCase();
    const amount = amountOf((m[3] ?? m[4] ?? "") as string);
    if (amount === null) {
      unreadable.push({ rule: "V6", text: m[0], reason: "material amount not read" });
      continue;
    }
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
    const view = VIEW_AFTER_RE.exec(text.slice(end, end + 40)) ?? VIEW_BEFORE_RE.exec(text.slice(Math.max(0, start - 40), start));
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
  // S1 (verify-3): whole numbers with a sign, centipawns, pawn counts and Win% figures are read too.
  const viewAfter = (end: number, start = end): Owner => {
    const v = VIEW_AFTER_RE.exec(text.slice(end, end + 40)) ?? VIEW_BEFORE_RE.exec(text.slice(Math.max(0, start - 40), start));
    return v ? subjectOf(v[1] as string) : "w";
  };
  for (const m of sanMasked.matchAll(PAWNS_INT_RE)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    const sign = m[1] === "-" ? -1 : 1;
    numbers.push({ kind: "pawns", value: sign * Number(m[2]), view: viewAfter(end, start), start, end, text: m[0] });
  }
  for (const m of sanMasked.matchAll(CENTIPAWNS_RE)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    const signed = m[1] === "+" || m[1] === "-";
    const value = (m[1] === "-" ? -1 : 1) * (Number(m[2]) / 100);
    numbers.push({ kind: "pawns", value, view: viewAfter(end), start, end, text: m[0], ...(signed ? {} : { magnitude: true }) });
  }
  const pawnCount = (raw: string, half: boolean): number | null => {
    const r = raw.toLowerCase().replace(/\s+/g, " ");
    const n = PAWN_WORDS[r] ?? (/^\d/.test(r) ? Number(r) : NaN);
    if (!Number.isFinite(n)) return null;
    return n + (half ? 0.5 : 0);
  };
  for (const m of sanMasked.matchAll(PAWNS_WORTH_RE)) {
    const value = pawnCount(m[1] as string, !!m[2]);
    if (value === null) continue;
    const start = m.index ?? 0;
    const end = start + m[0].length;
    numbers.push({ kind: "pawns", value, view: null, start, end, text: m[0], magnitude: true });
  }
  for (const m of sanMasked.matchAll(PAWNS_SIDE_RE)) {
    const value = pawnCount(m[1] as string, !!(m[2] ?? m[3]));
    if (value === null) continue;
    const start = m.index ?? 0;
    const end = start + m[0].length;
    const word = (m[4] as string).toLowerCase();
    // The side: "for Black" after it, else the subject before it ("puts you … ahead"), else the member.
    const subj = m[5]
      ? subjectOf(m[5] as string)
      : (() => {
          const b = /\b(you|white|black|your opponent|the opponent)\b[^.;]*$/i.exec(text.slice(Math.max(0, start - 48), start));
          return b ? subjectOf(b[1] as string) : "user";
        })();
    const sign = word === "worse" || word === "behind" ? -1 : 1;
    numbers.push({ kind: "pawns", value: sign * value, view: subj, start, end, text: m[0], orMaterial: word === "ahead" || word === "behind" });
  }
  if (WIN_CONTEXT_RE.test(text)) {
    for (const m of text.matchAll(PERCENT_RE)) {
      const start = m.index ?? 0;
      const b = /\b(your opponent|the opponent|white|black|their|his|her)(?:'s)?\b[^.;]*$/i.exec(text.slice(Math.max(0, start - 48), start));
      const view: Owner = b ? (/^(?:their|his|her)$/i.test(b[1] as string) ? "opponent" : subjectOf(b[1] as string)) : "user";
      numbers.push({ kind: "winpct", value: Number(m[1]), view, start, end: start + m[0].length, text: m[0] });
    }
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

  // A label said of a list of moves ("2…Nc6 and 3…Nf6 were book moves"): every move before it in the clause.
  const listLabels: Claims["listLabels"] = [];
  for (const m of text.matchAll(/\b(?:were|are)\s+(?:all\s+|both\s+)?(book|best|good|excellent|forced)\s+moves\b/gi)) {
    listLabels.push({ names: WEAK_SEVERITY.find(([w]) => w === (m[1] as string).toLowerCase())?.[1] ?? [], start: m.index ?? 0, text: m[0] });
  }

  // Grade counts ("you made one blunder and two mistakes", "your opponent made no blunders, mistakes or misses"): the
  // severity words inside are the count's, not a label of a nearby move.
  const gradeCounts: Claims["gradeCounts"] = [];
  for (const m of text.matchAll(GRADE_COUNT_RE)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    const who = /^your\s+opponent/i.test(m[1] as string) ? "opponent" : "user";
    const counts: Claims["gradeCounts"][number]["counts"] = {};
    const list = m[2] as string;
    const none = /^no\b/i.test(list.trim());
    for (const g of list.matchAll(GRADE_ITEM_RE)) {
      const n = none ? 0 : countOf((g[1] ?? "").toLowerCase());
      const noun = (g[2] as string).toLowerCase();
      const name = noun.startsWith("blunder") ? "BLUNDER" : noun.startsWith("mistake") ? "MISTAKE" : noun.startsWith("miss") ? "MISS" : "INACCURACY";
      counts[name] = n ?? 0;
    }
    gradeCounts.push({ who, counts, start, end, text: m[0] });
  }
  for (let k = severities.length - 1; k >= 0; k--) {
    const sv = severities[k]!;
    if (gradeCounts.some((g) => sv.start >= g.start && sv.start < g.end)) severities.splice(k, 1);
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
  // The draw sentences of text/ending.ts are endings, not evals ("The game was drawn by stalemate.").
  const drawEnds: Claims["drawEnds"] = [];
  for (const m of text.matchAll(/\bthe\s+game\s+was\s+drawn(?:\s+by\s+(stalemate|threefold\s+repetition|the\s+fifty-move\s+rule|agreement)|:\s+(neither\s+side\s+had\s+enough\s+material|a\s+clock\s+ran\s+out))/gi)) {
    const w = ((m[1] ?? m[2]) as string).toLowerCase();
    const kind = w.startsWith("stalemate") ? "stalemate" : w.startsWith("threefold") ? "threefold" : w.includes("fifty") ? "fifty_move" : w.startsWith("agreement") ? "agreement" : w.startsWith("neither") ? "insufficient_material" : "timeout_vs_insufficient";
    drawEnds.push({ kind, start: m.index ?? 0, end: (m.index ?? 0) + m[0].length, text: m[0] });
  }
  for (const m of text.matchAll(POSITION_EVAL_RE)) {
    if (drawEnds.some((d) => (m.index ?? 0) >= d.start && (m.index ?? 0) < d.end)) continue;
    const subj = (m[1] as string).toLowerCase();
    const owner: Owner = m[5]
      ? subjectOf(m[5] as string)
      : subj.startsWith("your opponent") || subj.startsWith("the opponent") || /^(?:their|his|her) /.test(subj)
        ? "opponent"
        : subj.startsWith("your")
          ? "user"
          : subj.startsWith("white")
            ? "w"
            : subj.startsWith("black")
              ? "b"
              : null;
    const word = m[4] as string;
    evals.push({
      subject: owner ?? "any",
      bands: evalBands(m[3] ?? "", word),
      negated: !!m[2] || /n't\s*$/i.test(m[0].slice(0, m[0].indexOf(word))),
      start: m.index ?? 0,
      text: m[0],
    });
  }
  for (const m of text.matchAll(DRAW_RE)) {
    const start = m.index ?? 0;
    if (evals.some((e) => start >= e.start && start < e.start + e.text.length)) continue;
    evals.push({ subject: "any", bands: ["equal"], negated: negatedBefore(text, start), start, text: m[0] });
  }
  for (const m of text.matchAll(ADVANTAGE_RE)) {
    const who = (m[1] ?? m[6]) as string;
    evals.push({
      subject: subjectOf(who),
      bands: advantageBands(m[2] ?? m[4]),
      negated: negatedBefore(text, m.index ?? 0),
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
  const flip = (o: Owner): Owner =>
    o === "user" ? "opponent" : o === "opponent" ? "user" : o === "w" ? "b" : o === "b" ? "w" : null;
  const covered = (start: number, end: number) => mates.some((x) => start < x.start + x.text.length && x.start < end);
  const pushMate = (kind: MateClaim["kind"], n: number | null, start: number, text: string, subject: Owner) => {
    if (covered(start, start + text.length) || MATE_WARD_RE.test(lower.slice(Math.max(0, start - 24), start))) return;
    mates.push({ kind, n, subject, start, text });
  };
  for (const m of text.matchAll(MATE_NEXT_RE)) pushMate("mate_in", 1, m.index ?? 0, m[0], mateSubject(m.index ?? 0));
  for (const m of text.matchAll(MATE_FOLLOWS_RE)) {
    const raw = m[1]?.toLowerCase();
    pushMate(raw ? "mate_in" : "forced_mate", raw ? (NUMBER_WORDS[raw] ?? Number(raw)) : null, m.index ?? 0, m[0], mateSubject(m.index ?? 0));
  }
  for (const m of text.matchAll(QUICK_MATE_RE)) pushMate("forced_mate", null, m.index ?? 0, m[0], mateSubject(m.index ?? 0));
  // "Black gets mated": the side that mates is the other one.
  for (const m of text.matchAll(MATED_RE)) pushMate("forced_mate", null, m.index ?? 0, m[0], flip(mateSubject(m.index ?? 0)));
  for (const m of text.matchAll(MATE_THREAT_RE)) pushMate("threat", null, m.index ?? 0, m[0], mateSubject(m.index ?? 0));
  for (const m of text.matchAll(MATE_WORD_RE)) {
    const start = m.index ?? 0;
    // Covered by an eval claim ("you have a forced mate", "getting mated") or a mate claim above.
    if (evals.some((e) => start >= e.start && start < e.start + e.text.length)) continue;
    pushMate("forced_mate", null, start, m[0], /mated$/i.test(m[0]) ? flip(mateSubject(start)) : mateSubject(start));
  }
  mates.sort((a, b) => a.start - b.start);

  // Check claims.
  const checkClaims: CheckClaim[] = [];
  for (const m of text.matchAll(CHECK_CLAIM_RE)) {
    const start = m.index ?? 0;
    checkClaims.push({ negated: !!m[2] || !!m[3] || negatedBefore(text, start), start, text: m[0] });
  }

  // Capture objects ("takes the queen").
  const captures: CaptureClaim[] = [];
  for (const m of sanMasked.matchAll(CAPTURE_OBJ_RE)) {
    const start = m.index ?? 0;
    const color = m[3] ? (m[3].toLowerCase() === "white" ? "w" : "b") : ownerOf(m[2]);
    captures.push({
      piece: PIECE_WORD[(m[4] as string).toLowerCase()] as PieceType,
      color,
      negated: negatedBefore(text, start),
      start,
      text: m[0],
    });
  }

  // Traps and skewers.
  const tactics: TacticClaim[] = [];
  for (const m of sanMasked.matchAll(TACTIC_RE)) {
    const start = m.index ?? 0;
    const verb = (m[1] ?? m[5] ?? m[6] ?? "").toLowerCase();
    const pieces = [m[2], m[3], m[4]].filter((x): x is string => !!x).map((x) => PIECE_WORD[x.toLowerCase()] as PieceType);
    tactics.push({ kind: verb.startsWith("trap") ? "trap" : "skewer", pieces, negated: negatedBefore(text, start), start, text: m[0] });
  }

  // Engine rank.
  const ranks: RankClaim[] = [];
  for (const m of text.matchAll(RANK_RE)) {
    const w = ((m[1] ?? m[2]) as string).toLowerCase();
    ranks.push({ n: RANK_WORDS[w] ?? 2, start: m.index ?? 0, text: m[0] });
  }

  // Openings.
  const openings: OpeningClaim[] = [];
  const openingSpans: { start: number; end: number }[] = [];
  for (const m of text.matchAll(OPENING_RE)) {
    openingSpans.push({ start: m.index ?? 0, end: (m.index ?? 0) + m[0].length });
    const words = (m[1] as string).split(/\s+/);
    while (words.length && OPENING_STOPWORDS.has(words[0] as string)) words.shift();
    if (words.length === 0) continue;
    openings.push({ phrase: `${words.join(" ")} ${m[2]}`, start: m.index ?? 0 });
  }
  // A bare name inside a phrase already read ("Two Knights" in "Two Knights Defense") is that phrase's claim.
  const inOpening = (a: number) => openingSpans.some((o) => a >= o.start && a < o.end);
  for (const re of [OPENING_NAME_RE, OPENING_AMBIGUOUS_RE]) {
    for (const m of text.matchAll(re)) {
      const a = m.index ?? 0;
      if (inOpening(a) || openings.some((o) => o.start === a)) continue;
      openings.push({ phrase: m[1] as string, start: a, name: true });
    }
  }

  // Moves the verifier cannot read: fail closed (S1, verify-3).
  if (INVISIBLE_RE.test(sentence)) unreadable.push({ rule: "V1", text: "", reason: "invisible characters in the text" });
  if (STYLED_LETTER_RE.test(sentence)) unreadable.push({ rule: "V1", text: "", reason: "styled letters in the text" });
  const tokenSpans = [...sans, ...wordMoves];
  const inToken = (a: number, b: number) => tokenSpans.some((t) => a < t.end && t.start < b);
  for (const re of [EMBEDDED_MOVE_RE, FOREIGN_MOVE_RE, GAPPED_MOVE_RE]) {
    for (const m of text.matchAll(re)) {
      const a = m.index ?? 0;
      if (inToken(a, a + m[0].length)) continue;
      unreadable.push({ rule: "V1", text: m[0], reason: re === FOREIGN_MOVE_RE ? "a move in another notation" : "a move the verifier cannot read" });
    }
  }
  if (FOREIGN_PIECE_RE.test(sentence) && (sans.length > 0 || squares.length > 0 || maybeSans.length > 0)) {
    unreadable.push({ rule: "V1", text: (FOREIGN_PIECE_RE.exec(sentence)?.[0] ?? "") as string, reason: "a piece named in another language" });
  }

  // FIX-C: free captures, game story, trades, lost pieces, and assertions no checker reads.
  const freeTakes: FreeTakeClaim[] = [];
  const captureOns: { square: string; start: number; text: string }[] = [];
  const clears: { square: string; start: number; text: string }[] = [];
  const ranksTo: { rank: number; start: number; text: string }[] = [];
  const onTime: { start: number; text: string }[] = [];
  // FIX-C round 5: "Black grabs the knight on e4": a piece of the OTHER side stands there to be taken.
  const pieceCaptures: { subject: Owner | null; piece: PieceType; square: string; start: number; text: string }[] = [];
  for (const m of text.matchAll(/\b(?:(you|white|black|your opponent|the opponent)\s+(?:\w+\s+){0,2}?)?(?:grabs?|grabbed|grabbing|takes?|took|taking|captures?|captured|capturing)\s+(?:the|your|their|black's|white's|his|its)\s+(?:(?:white|black)\s+)?(pawn|knight|bishop|rook|queen)\s+on\s+([a-h][1-8])\b/gi)) {
    // "After that capture the bishop on e4 …": the noun, not the verb.
    if (!m[1] && /\b(?:that|this|the|a|an|after|its|his|their|each|every)\s+$/i.test(text.slice(Math.max(0, (m.index ?? 0) - 12), m.index ?? 0))) continue;
    pieceCaptures.push({ subject: m[1] ? subjectOf(m[1]) : null, piece: PIECE_WORD[(m[2] as string).toLowerCase()] as PieceType, square: (m[3] as string).toLowerCase(), start: m.index ?? 0, text: m[0] });
  }
  // "12.Bf4 adds a defender to d6": the move's piece guards that square, and what stands there is the mover's own.
  const addsDefender: { square: string; start: number; text: string }[] = [];
  // "the knight on f3 cannot simply take back": the piece reaches the capture square at all (pins aside).
  const takeBacks: { square: string; start: number; text: string }[] = [];
  // FIX-C round 6: "material is level" (at the end of the line the sentence quotes, V6).
  for (const m of text.matchAll(/\bmaterial\s+(?:is|stays|remains|ends|would\s+be|will\s+be|is\s+back)\s+(?:level|even|equal|balanced)\b|\b(?:level|even|equal)\s+(?:on|in)\s+material\b/gi)) {
    material.push({ verb: "level", amount: 0, san: null, side: null, negated: negatedBefore(text, m.index ?? 0), start: m.index ?? 0, text: m[0] });
  }
  // "you trade queens", "simply trading that bishop off": both sides lose a piece of that kind along the line (V6).
  const tradeClaims: { piece: PieceType; start: number; text: string }[] = [];
  for (const m of text.matchAll(/\b(?:trad(?:e|es|ed|ing)|exchang(?:e|es|ed|ing)|swap(?:s|ped|ping)?)\s+(?:off\s+)?(?:the\s+|that\s+|this\s+|your\s+|his\s+|their\s+|both\s+)?(queens?|rooks?|bishops?|knights?)\b(?!\s+(?:off\s+)?for\b)/gi)) {
    tradeClaims.push({ piece: PIECE_WORD[(m[1] as string).toLowerCase().replace(/s$/, "")] as PieceType, start: m.index ?? 0, text: m[0] });
  }
  // "After 23.Rd6 the engine liked …": the move is presented as played (V13).
  const afterPlayed: { start: number; text: string }[] = [];
  for (const m of text.matchAll(/^\s*after\s+(?:your\s+|the\s+)?(?:\d{1,3}(?:\.\.\.|…|\.)\s?)?[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](?:=[QRBN])?[+#]?\s*,?\s+(?:the\s+engine\s+(?:liked|preferred|wanted|suggested|recommended|gave|rated|showed)|you\s+(?:were|stood)|your\s+opponent\s+(?:replied|answered|played|took))\b/gi)) afterPlayed.push({ start: m.index ?? 0, text: m[0] });
  // "15.Be3 blocks the pin on f2": the move lands on the line of a pin of the position before it (V5).
  const pinBlocks: { start: number; text: string }[] = [];
  for (const m of text.matchAll(/\bblock(?:s|ed|ing)?\s+(?:the|a|that|this)\s+pin\b/gi)) pinBlocks.push({ start: m.index ?? 0, text: m[0] });
  // FIX-C (two-player test): "the turning point came when your opponent abandoned": who ended the game, and how.
  const endClaims: { kind: "resignation" | "abandoned" | "timeout" | "checkmate"; actor: Exclude<Owner, null>; negated: boolean; start: number; text: string }[] = [];
  const kindOfVerb = (v: string): "resignation" | "abandoned" | "timeout" | "checkmate" => {
    const w = v.toLowerCase();
    if (/resign/.test(w)) return "resignation";
    if (/abandon|left|leave|quit|walked/.test(w)) return "abandoned";
    if (/time|flag/.test(w)) return "timeout";
    return "checkmate";
  };
  const flipActor = (a: Exclude<Owner, null>): Exclude<Owner, null> => (a === "user" ? "opponent" : a === "opponent" ? "user" : a === "w" ? "b" : "w");
  for (const m of text.matchAll(/\b(you|your opponent|the opponent|white|black)\s+(?:(?:had|has|have|then|just|simply|finally|eventually|later|soon|did|does|do|didn't|doesn't|don't|never|not)\s+)*(?:(?:went\s+on|chose|decided)\s+to\s+)?(resigned|resigns|resign|abandoned|abandons|abandon|left\s+the\s+game|leaves\s+the\s+game|leave\s+the\s+game|quit|walked\s+away|ran\s+out\s+of\s+time|runs?\s+out\s+of\s+time|flagged|timed\s+out|lost\s+on\s+time|(?:were|was|got|get|gets|is|are)\s+(?:check)?mated|(?:check)?mated)\b(?!\s+(?:the|your|his|her|their|a|an|this|that|its|my)\b(?!\s+game\b))/gi)) {
    const verb = m[2] as string;
    const passive = /^(?:were|was|got|get|gets|is|are)\s/i.test(verb);
    const subject = subjectOf(m[1] as string);
    endClaims.push({ kind: kindOfVerb(verb), actor: passive ? flipActor(subject) : subject, negated: negatedBefore(text, m.index ?? 0) || /\b(?:not|never|n't)\b/i.test(m[0]), start: m.index ?? 0, text: m[0] });
  }
  for (const m of text.matchAll(/\b(your|your opponent's|the opponent's|white's|black's)\s+(resignation|abandonment|flag|time\s+loss)\b/gi)) {
    endClaims.push({ kind: kindOfVerb(m[2] as string), actor: possessiveOwner(m[1] as string), negated: negatedBefore(text, m.index ?? 0), start: m.index ?? 0, text: m[0] });
  }
  // "The move just played, 20…Bxe4": the game move that led to the asked position.
  const justPlayed: { start: number; text: string }[] = [];
  for (const m of text.matchAll(/\b(?:(?:the\s+)?move\s+(?:you\s+|your\s+opponent\s+)?just\s+played|(?:was|has\s+been)\s+just\s+played|the\s+last\s+move(?:\s+played)?)\b/gi)) justPlayed.push({ start: m.index ?? 0, text: m[0] });
  const endings: { kind: "p" | "n" | "b" | "r" | "q" | "pawn" | "minor"; start: number; text: string }[] = [];
  for (const m of text.matchAll(/\b(rook|queen|bishop|knight|pawn|king\s+and\s+pawn|minor[- ]piece)\s+(?:ending|endgame)s?\b/gi)) {
    const w = (m[1] as string).toLowerCase();
    const kind = w === "rook" ? "r" : w === "queen" ? "q" : w === "bishop" ? "b" : w === "knight" ? "n" : w.startsWith("minor") ? "minor" : "pawn";
    endings.push({ kind, start: m.index ?? 0, text: m[0] });
  }
  for (const m of text.matchAll(/\b(?:knight|bishop|rook|queen|king|pawn)\s+on\s+([a-h][1-8])\s+(?:can(?:not|'t)?|could(?:n't)?|is\s+unable\s+to)\s+(?:simply\s+|just\s+|even\s+)?(?:take|capture|recapture)(?:\s+back)?\b/gi)) {
    takeBacks.push({ square: (m[1] as string).toLowerCase(), start: m.index ?? 0, text: m[0] });
  }
  // "In the position after 20.Nb5, your best move was 20.Qe2": the moves named must be moves of that position.
  const positionAfters: { start: number; text: string }[] = [];
  for (const m of text.matchAll(/\bin\s+the\s+position\s+after\s+(?:your\s+|the\s+|their\s+)?/gi)) positionAfters.push({ start: (m.index ?? 0) + m[0].length, text: m[0] });
  for (const m of text.matchAll(/\badd(?:s|ed|ing)?\s+(?:a\s+|another\s+)?(?:defender|protection|support|guard)\s+to\s+(?:the\s+)?([a-h][1-8])\b/gi)) {
    addsDefender.push({ square: (m[1] as string).toLowerCase(), start: m.index ?? 0, text: m[0] });
  }
  const bishopColors: { dark: boolean; start: number; text: string }[] = [];
  for (const m of text.matchAll(/\b(dark|light|black|white)[- ]squared?\s+bishop\b/gi)) {
    bishopColors.push({ dark: /^(?:dark|black)/i.test(m[1] as string), start: m.index ?? 0, text: m[0] });
  }
  for (const m of text.matchAll(FREE_TAKE_RE)) {
    const st = m.index ?? 0;
    freeTakes.push({ start: st, text: m[0], negated: /\b(?:nothing|no\s+piece|nobody|no\s+one|cannot|can't|can\s+not|not)\b[^.;,]{0,16}$/i.test(text.slice(Math.max(0, st - 24), st)) });
  }
  const stories: StoryClaim[] = [];
  for (const m of text.matchAll(STORY_RE)) stories.push({ start: m.index ?? 0, text: m[0], negated: negatedBefore(text, m.index ?? 0) });
  const trades: TradeRef[] = [];
  for (const m of text.matchAll(TRADE_RE)) {
    const word = ((m[1] ?? m[2]) as string).toLowerCase().replace(/s$/, "");
    trades.push({ piece: PIECE_WORD[word] as PieceType, start: m.index ?? 0, end: (m.index ?? 0) + m[0].length });
  }
  for (const m of text.matchAll(GONE_RE)) {
    const start = m.index ?? 0;
    const owner = (m[1] ?? m[3]) as string;
    const piece = PIECE_WORD[((m[2] ?? m[4]) as string).toLowerCase()] as PieceType;
    material.push({ verb: "gone", amount: PIECE_VALUE_WORD[piece], san: null, side: possessiveOwner(owner), negated: negatedBefore(text, start) || /\b(?:not|never|n't)\b/i.test(m[0]), start, text: m[0] });
  }
  const unchecked: UncheckedClaim[] = [];
  const bookExits: Claims["bookExits"] = [];
  for (const m of text.matchAll(/\bno\s+(?:good\s+|real\s+|easy\s+)?way\s+to\s+(?:save|keep|hold)\b|\binto\s+(?:a\s+)?check\b|\b(?:cannot|can't|can\s+not|could\s+not|couldn't)\s+be\s+(?:defended|saved|protected|held|guarded)\b|\bbook\s+(?:line|continuation|follow-up)\b/gi)) {
    unchecked.push({ text: m[0], reason: "a claim about every defence the facts do not list", start: m.index ?? 0 });
  }
  // A fork, a damage comparison or an "extra piece" kept until a move: claims no relation or count pins down.
  for (const m of text.matchAll(/\bfork\s+(?:idea|motif|theme|trick)\b|\bthe\s+fork\b(?!\s+(?:of|on|against)\b)|\b(?:the\s+)?damage\s+(?:was|is|would\s+be|will\s+be)\s+(?:much\s+|far\s+)?(?:smaller|less|bigger|greater|worse|limited)\b|\bkeeps?\s+(?:the\s+|an?\s+)?extra\s+\w+\s+until\b/gi)) {
    unchecked.push({ text: m[0], reason: "a claim the facts do not pin down", start: m.index ?? 0 });
  }
  // "taking on b7", "captured on e4": some capture onto that square (checked by the rules: captureOns).
  for (const m of sanMasked.matchAll(/\b(?:taking|takes|took|take|capturing|captures|captured|capture|grabbing|grabs|grabbed)\s+(?:back\s+)?on\s+([a-h][1-8])\b/gi)) {
    if (wordMoves.some((w) => (m.index ?? 0) < w.end && w.start < (m.index ?? 0) + m[0].length)) continue;
    captureOns.push({ square: (m[1] as string).toLowerCase(), start: m.index ?? 0, text: m[0] });
  }
  // "was just a trap", "a nice trap": a trap as a noun is not something the board helpers can show.
  for (const m of text.matchAll(/\b(?:a|the|this|that|just|clever|nice|cheap)\s+trap\b/gi)) {
    if (tactics.some((t) => (m.index ?? 0) >= t.start && (m.index ?? 0) < t.start + t.text.length)) continue;
    unchecked.push({ text: m[0], reason: "a trap cannot be checked", start: m.index ?? 0 });
  }
  // "it is trapped", "the queen is stuck": a trap the board helpers cannot show (TACTIC_RE reads "the queen is trapped").
  for (const m of text.matchAll(/\b(?:trapped|stuck|boxed\s+in|no\s+escape\s+squares?)\b/gi)) {
    if (tactics.some((t) => (m.index ?? 0) >= t.start && (m.index ?? 0) < t.start + t.text.length)) continue;
    unchecked.push({ text: m[0], reason: "a trap cannot be checked", start: m.index ?? 0 });
  }
  // "you are not losing it", "you win them": material named by a pronoun is not readable.
  for (const m of text.matchAll(/\b(?:los(?:e|es|ing)|lost|win(?:s|ning)?|won|drop(?:s|ping|ped)?)\s+(?:it|them)\b/gi)) {
    // "so nothing wins it": no capture of it wins material (checked like "nothing can take it for free").
    if (/\b(?:nothing|no\s+piece|nobody|no\s+one)\s+(?:can\s+|could\s+)?$/i.test(text.slice(Math.max(0, (m.index ?? 0) - 20), m.index ?? 0))) {
      freeTakes.push({ start: m.index ?? 0, text: m[0], negated: true });
      continue;
    }
    unchecked.push({ text: m[0], reason: "material named by a pronoun", start: m.index ?? 0 });
  }
  // A setup or a book exit the facts do not describe ("a kingside fianchetto", "where the game left book").
  for (const m of text.matchAll(/\bfianchetto(?:es|ed|ing)?\b|\b(?:left|leaves|leaving|out\s+of|outside)\s+(?:the\s+)?(?:book|theory|opening\s+theory)\b|\bwhere\s+the\s+game\s+left\s+it\b/gi)) {
    // Coach catalogue: "the game left the book with 13.h3" names the exit move: checked against the game's BOOK labels.
    const start = m.index ?? 0;
    const exit = /^left\s+the\s+book$/i.test(m[0]) ? /^\s+with\s+(?=\d{1,3}(?:\.\.\.|…|\.))/.exec(text.slice(start + m[0].length)) : null;
    if (exit) {
      bookExits.push({ start, at: start + m[0].length + exit[0].length, text: m[0] });
      continue;
    }
    unchecked.push({ text: m[0], reason: "a setup or book claim the facts do not give", start });
  }
  // "instead of down a piece": a counterfactual material count no move pins down.
  for (const m of text.matchAll(/\binstead\s+of\s+(?:being\s+)?(?:up|down)\s+(?:a|an|the|one|two|three)\s+\w+/gi)) {
    unchecked.push({ text: m[0], reason: "a counterfactual material count", start: m.index ?? 0 });
  }
  // "bringing the queen to the second rank": the move must reach that rank from another (checked by the rules).
  for (const m of text.matchAll(/\b(?:to|onto|along)\s+the\s+(first|second|third|fourth|fifth|sixth|seventh|eighth|1st|2nd|3rd|4th|5th|6th|7th|8th)\s+rank\b/gi)) {
    const n = ["first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth"].indexOf((m[1] as string).toLowerCase());
    ranksTo.push({ rank: n >= 0 ? n + 1 : Number((m[1] as string)[0]), start: m.index ?? 0, text: m[0] });
  }
  for (const m of text.matchAll(/\b(?:lost|loss|losing|won|win|winning|lose)\s+on\s+time\b(?!\s+control)|\btime\s+(?:loss|forfeit)\b|\bflagged\b/gi)) onTime.push({ start: m.index ?? 0, text: m[0] });
  // "clearing the d4 square": the move must leave that square (checked by the rules: clears).
  for (const m of text.matchAll(/\bclear(?:s|ing|ed)?\s+(?:the\s+)?([a-h][1-8])(?:\s+square)?\b/gi)) clears.push({ square: (m[1] as string).toLowerCase(), start: m.index ?? 0, text: m[0] });
  // "you would come out ahead", "you end up on top": a material result with no move named to check it against.
  for (const m of text.matchAll(/\b(?:come|comes|came|end|ends|ended|finish|finishes)\s+(?:out\s+|up\s+)?(?:ahead|on\s+top|better\s+off)\b/gi)) {
    const [a, b] = [Math.max(0, (m.index ?? 0) - 60), (m.index ?? 0)];
    if (sans.some((t) => t.start >= a && t.end <= b)) continue;
    unchecked.push({ text: m[0], reason: "a material result with no move to check", start: m.index ?? 0 });
  }
  for (const m of sentence.matchAll(PLACEHOLDER_RE)) unchecked.push({ text: m[0], reason: "a placeholder, not an answer", start: m.index ?? 0 });
  for (const m of text.matchAll(EVASION_RE)) unchecked.push({ text: m[0], reason: "the position is always in the facts", start: m.index ?? 0 });
  for (const m of text.matchAll(UNCHECKED_TERM_RE)) unchecked.push({ text: m[0], reason: "a tactic the verifier cannot check", start: m.index ?? 0 });
  // A threat is a claim about what is threatened: a move, a capture, material or a mate in the same clause.
  const clauseOf = (pos: number): [number, number] => {
    const before = text.slice(0, pos);
    const a = Math.max(before.lastIndexOf(","), before.lastIndexOf(";"), before.lastIndexOf(":"), before.lastIndexOf("."));
    const rest = text.slice(pos);
    const b = rest.search(/[,;:.!?]/);
    return [a + 1, b < 0 ? text.length : pos + b];
  };
  for (const m of text.matchAll(THREAT_WORD_RE)) {
    const [a, b] = clauseOf(m.index ?? 0);
    const inClause = (x: { start: number }) => x.start >= a && x.start < b;
    if (sans.some(inClause) || wordMoves.some(inClause) || captures.some(inClause) || material.some(inClause) || mates.some(inClause) || relations.some(inClause)) continue;
    unchecked.push({ text: m[0], reason: "a threat with nothing named to check", start: m.index ?? 0 });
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
    gradeCounts,
    bookExits,
    drawEnds,
    listLabels,
    evals,
    mates,
    openings,
    leaks,
    checkClaims,
    captures,
    tactics,
    ranks,
    unreadable,
    pieceWords,
    pronouns,
    freeTakes,
    stories,
    trades,
    unchecked,
    captureOns,
    clears,
    ranksTo,
    onTime,
    bishopColors,
    pieceCaptures,
    addsDefender,
    takeBacks,
    positionAfters,
    endings,
    justPlayed,
    endClaims,
    tradeClaims,
    afterPlayed,
    pinBlocks,
  };
}

const PIECE_VALUE_WORD: Readonly<Record<PieceType, number>> = { p: 1, n: 3, b: 3, r: 5, q: 9, k: 0 };

/** Every eval word the extractor recognises (the prompt's vocabulary, for tests and the system prompt). */
export const EXTRACTED_EVAL_WORDS: readonly string[] = Object.values(EVAL_WORDS).flat();

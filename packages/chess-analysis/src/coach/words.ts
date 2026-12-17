// The coach's fixed vocabularies (phase-07 plan §8.1, §8.3; R-CO-01, R-CO-02): eval words chosen by the subject's
// Win%, severity words mapped from the stored Judgement, the banned severity words, and the display form of an eval.
// The facts packet, the starter, the suggestions and the verifier (V7, V9) all read these tables, so a word the
// prompt is told to use is exactly a word the verifier accepts.
//
// Pure: no I/O, no clock.

import { decodeEval, evalFor, isMateEval, J, JUDGEMENT_ENUM, mateMoves, type Color, type JudgementCode } from "../codec";
import { winPct } from "../winpct";

/* ------------------------------------------------------------------------------------------------------------ */
/* Eval words (§8.3)                                                                                            */
/* ------------------------------------------------------------------------------------------------------------ */

export type EvalBand =
  | "winning"
  | "clearly_better"
  | "slightly_better"
  | "equal"
  | "slightly_worse"
  | "clearly_worse"
  | "losing"
  | "mating"
  | "mated";

/** Bands in Win% order (worst → best) for the subject; `mated`/`mating` sit at the ends. */
export const EVAL_BAND_ORDER: readonly EvalBand[] = [
  "mated",
  "losing",
  "clearly_worse",
  "slightly_worse",
  "equal",
  "slightly_better",
  "clearly_better",
  "winning",
  "mating",
];

/**
 * Lower Win% bound of each centipawn band (the subject's view), §8.3. Round 9 item H (run 8: +4.0 and +4.1 were
 * "clearly better" while +5.4 was "winning"): one table, in pawns for the subject, used by every coach, review and
 * bank text and by the verifier (V9):
 *   |eval| < 0.5 about equal · 0.5–1.5 slightly better/worse · 1.5–3.0 clearly better/worse · ≥ 3.0 winning/losing
 * i.e. floors just under the Win% (winpct.ts, WIN_K) of +0.5, +1.5 and +3.0 (54.59, 63.47, 75.11): 54.5, 63.4, 75; below
 * equal the mirror (45.5, 36.6, 25), so −0.5, −1.5 and −3.0 fall in the worse band.
 */
export const EVAL_BAND_FLOOR: Readonly<Record<Exclude<EvalBand, "mating" | "mated">, number>> = {
  winning: 75,
  clearly_better: 63.4,
  slightly_better: 54.5,
  equal: 45.5,
  slightly_worse: 36.6,
  clearly_worse: 25,
  losing: 0,
};

/** The thresholds between centipawn bands; V9 allows ±1 band within this distance of one (§8.4). */
export const EVAL_BAND_THRESHOLDS: readonly number[] = [25, 36.6, 45.5, 54.5, 63.4, 75];
export const EVAL_BOUNDARY_SLACK = 2;

/** The words of each band, first = the one the facts packet uses. */
export const EVAL_WORDS: Readonly<Record<EvalBand, readonly string[]>> = {
  winning: ["winning"],
  clearly_better: ["clearly better"],
  slightly_better: ["slightly better"],
  equal: ["about equal", "level"],
  slightly_worse: ["slightly worse"],
  clearly_worse: ["clearly worse"],
  losing: ["losing"],
  mating: ["forced mate", "mating"],
  mated: ["getting mated", "facing a forced mate"],
};

/** Band of a Win% (the subject's view, centipawn evals only). */
export function bandOfWinPct(w: number): EvalBand {
  if (w >= EVAL_BAND_FLOOR.winning) return "winning";
  if (w >= EVAL_BAND_FLOOR.clearly_better) return "clearly_better";
  if (w >= EVAL_BAND_FLOOR.slightly_better) return "slightly_better";
  if (w >= EVAL_BAND_FLOOR.equal) return "equal";
  if (w >= EVAL_BAND_FLOOR.slightly_worse) return "slightly_worse";
  if (w >= EVAL_BAND_FLOOR.clearly_worse) return "clearly_worse";
  return "losing";
}

/** Band of a stored eval (White POV) for `subject`: a mate is `mating` / `mated`, else by Win%. */
export function evalBand(stored: number, subject: Color): EvalBand {
  const e = evalFor(stored, subject);
  if (isMateEval(e)) return e > 0 ? "mating" : "mated";
  return bandOfWinPct(winPct(e));
}

/**
 * The bands V9 accepts for a stored eval and subject: the exact band, plus the neighbouring band when the Win% is
 * within EVAL_BOUNDARY_SLACK of a threshold. A mate accepts its mate band and the extreme centipawn band next to it
 * ("winning" for a forced mate, "losing" when getting mated).
 */
export function acceptedBands(stored: number, subject: Color): EvalBand[] {
  const e = evalFor(stored, subject);
  if (isMateEval(e)) return e > 0 ? ["mating", "winning"] : ["mated", "losing"];
  const w = winPct(e);
  const out = new Set<EvalBand>([bandOfWinPct(w)]);
  for (const t of EVAL_BAND_THRESHOLDS) {
    if (Math.abs(w - t) <= EVAL_BOUNDARY_SLACK) {
      out.add(bandOfWinPct(t - 0.001));
      out.add(bandOfWinPct(t));
    }
  }
  return [...out];
}

/** The band boundaries in pawns for the subject (EVAL_BAND_FLOOR's +0.5, +1.5, +3.0; below equal their mirrors). */
export const EVAL_BAND_PAWNS: readonly number[] = [0.5, 1.5, 3.0];
/** Round 9 clean-up (item 6): no band word for an eval this close (in pawns) to a band boundary in a what-if comparison. */
export const BAND_WORD_MARGIN_PAWNS = 0.3;

/**
 * Round 9 clean-up (item 6, #13: "+2.8 clearly better" where a deeper search said +4.0 "winning"): may a band word be
 * said of a position whose evals (White POV; the stored analysis and the request's own search, when both exist) are
 * these? Only when every centipawn eval is more than BAND_WORD_MARGIN_PAWNS from a band boundary and all of them (mates
 * included) fall in one band for `subject`. Otherwise the number is said with a neutral phrase ("about +2.8 for White").
 * The what-if comparison claim and the verifier (V9) read this one rule.
 */
export function bandWordSafe(evals: readonly number[], subject: Color): boolean {
  if (evals.length === 0) return false;
  const bands = new Set(evals.map((e) => evalBand(e, subject)));
  if (bands.size !== 1) return false;
  return evals.every((e) => {
    if (isMateEval(e)) return true;
    const pawns = Math.abs(e) / 100;
    return EVAL_BAND_PAWNS.every((b) => Math.abs(pawns - b) > BAND_WORD_MARGIN_PAWNS + 1e-9);
  });
}

/** The facts packet's eval word for a stored eval and subject ("clearly better", "forced mate", …). */
export function evalWords(stored: number, subject: Color): string {
  return EVAL_WORDS[evalBand(stored, subject)][0] as string;
}

/**
 * The facts packet's eval phrase with its subject, from the member's point of view: "you are clearly better",
 * "your opponent is winning", "the position is about equal", "you have a forced mate", "you are getting mated".
 */
export function evalPhrase(stored: number, userColor: Color): string {
  const band = evalBand(stored, userColor);
  switch (band) {
    case "equal":
      return "the position is about equal";
    case "mating":
      return "you have a forced mate";
    case "mated":
      return "you are getting mated";
    default:
      return `you are ${EVAL_WORDS[band][0]}`;
  }
}

/* ------------------------------------------------------------------------------------------------------------ */
/* Severity words (§8.3)                                                                                        */
/* ------------------------------------------------------------------------------------------------------------ */

export type JudgementName = Exclude<(typeof JUDGEMENT_ENUM)[number], null>;

/** Allowed severity words per Judgement, first = the one templates use ("marked it a miss"). */
export const SEVERITY_WORDS: Readonly<Record<JudgementName, readonly string[]>> = {
  BLUNDER: ["blunder"],
  MISTAKE: ["mistake"],
  INACCURACY: ["inaccuracy", "imprecise"],
  MISS: ["miss", "missed chance", "missed win"],
  BRILLIANT: ["brilliant"],
  GREAT: ["great move", "great find"],
  BEST: ["best", "the engine’s top choice"],
  EXCELLENT: ["excellent"],
  GOOD: ["good"],
  BOOK: ["book", "known theory"],
  FORCED: ["forced", "only move"],
  INTERESTING: ["interesting"],
};

/**
 * Words that imply a severity but are not in the table: the system prompt bans them and V7 fails them wherever
 * they appear (§8.3). Matched case-insensitively on word boundaries.
 */
export const BANNED_SEVERITY_RE =
  /\b(?:disaster|disastrous|terrible|horrible|horrendous|awful|dreadful|appalling|atrocious|catastroph\w*|howler|game-losing|(?:huge|massive|big|terrible|horrible|awful|serious|grave|major|fatal|colossal)\s+(?:mistake|blunder|error)s?)\b/i;

/** Judgement name of a code (`null` for 0, ungraded). */
export function judgementName(code: number): JudgementName | null {
  return (JUDGEMENT_ENUM[code] as JudgementName | null | undefined) ?? null;
}

/** The template severity word of a judgement ("miss", "blunder", "inaccuracy", …). */
export function severityWord(code: JudgementCode): string | null {
  const name = judgementName(code);
  return name ? (SEVERITY_WORDS[name][0] as string) : null;
}

/** Title-case label of a judgement for the explain card ("Miss", "Blunder", "Book"). */
export function judgementLabel(code: JudgementCode): string | null {
  const name = judgementName(code);
  return name ? name[0] + name.slice(1).toLowerCase() : null;
}

/** The codes the coach calls errors (the `why_marked` chip, the error starter). */
export const ERROR_CODES: ReadonlySet<number> = new Set([J.INACCURACY, J.MISTAKE, J.MISS, J.BLUNDER]);
/** The codes the coach praises (the `why_good` chip). */
export const PRAISE_CODES: ReadonlySet<number> = new Set([J.BRILLIANT, J.GREAT]);

/**
 * The judgement band of a move from its Win% loss for the mover (classify.ts thresholds, §8.4 rule 4): used by V7
 * for a move that has no stored label (a what-if or a tool line), never for game moves.
 */
export function severityFromLoss(loss: number, isBest: boolean): JudgementName {
  if (loss >= 15) return "BLUNDER";
  if (loss >= 10) return "MISTAKE";
  if (loss >= 5) return "INACCURACY";
  if (isBest) return "BEST";
  return loss <= 2 ? "EXCELLENT" : "GOOD";
}

/* ------------------------------------------------------------------------------------------------------------ */
/* Numbers (§8.1)                                                                                               */
/* ------------------------------------------------------------------------------------------------------------ */

/** U+2212, the minus sign every displayed eval uses. */
export const MINUS = "−";

/**
 * Display form of a stored eval (White POV): pawns to one decimal with a sign ("+2.7", "−0.6", "0.0"), or a mate
 * ("M3" White mates in 3, "−M2" Black mates in 2; a delivered mate is "M0" / "−M0"). At most 8 characters.
 */
export function formatEval(stored: number): string {
  const d = decodeEval(stored);
  if (d.kind === "mate") return `${d.winner === "w" ? "" : MINUS}M${d.moves}`;
  // Half away from zero, so −365 cp reads −3.7 as +365 reads +3.7.
  const pawns = (Math.sign(d.cp) * Math.round(Math.abs(d.cp) / 10)) / 10;
  if (pawns === 0) return "0.0";
  return `${pawns > 0 ? "+" : MINUS}${Math.abs(pawns).toFixed(1)}`;
}

/** The mover's Win% loss of a move from the stored evals before and after it. */
export function winLoss(evalBefore: number, evalAfter: number, mover: Color): number {
  return Math.max(0, winPct(evalFor(evalBefore, mover)) - winPct(evalFor(evalAfter, mover)));
}

/** Mate distance in moves for `side` (positive: `side` mates; negative: `side` is mated), or null for centipawns. */
export function mateFor(stored: number, side: Color): number | null {
  const n = mateMoves(stored);
  if (n === null) return null;
  return evalFor(stored, side) > 0 ? n : -n;
}

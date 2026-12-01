// Opening drill → OPENING card (phase-08 plan D8-10, §8.8 "Card creation and review", §7.3 LRN-3). Server-only
// (`/opening/grade`): FSRS through the package's `fsrs.ts` wrapper (ts-fsrs), so the browser never imports it; the
// drill page gets the result's `dueLabel` back from LRN-3.
//
//   grade      GOOD when mistakes = 0 and hintsUsed = 0, else HARD (a drill never creates an AGAIN card, which would
//              come back in 10 minutes)
//   no card    create it: deck OPENING, kind OPENING_LINE, itemKey 'o_' + sqid(openingId), fen = the start, solution =
//              the whole line (≤ 120 chars, else the first 20 plies), orient = the user colour, theme "opening"; then
//              grade the new card at `now`
//   due        (due ≤ now and not suspended) a normal review with that grade
//   not due    practice: no reschedule, the attempt is still logged (grade null, suggestedGrade = the grade)
//
// Every interval of a day or more lands on the member's release hour (08:00 local by default, DST-safe: `release.ts`),
// and FSRS counts training days (P5-FX-15); the fuzz is seeded by the item key (P5-FX-3). The bank cap is never
// touched (rct-b D6).
import { scheduleCard, newCardRow, type CardRow, type Scheduled, type SchedulePrefs } from "../fsrs";
import type { GradeKey } from "../grade";
import { openingItemKey } from "../items";
import { STANDARD_START_FEN } from "./line";
import type { DrillColor } from "./user-color";

export const OPENING_THEME = "opening" as const;
export const OPENING_DECK = "OPENING" as const;
export const OPENING_KIND = "OPENING_LINE" as const;
/** `training_cards.solution` is VARCHAR(120). */
export const OPENING_SOLUTION_MAX = 120;
/** A line longer than the column is cut to its first 20 plies. */
export const OPENING_SOLUTION_CAP_PLIES = 20;

/** What happened in one drill run. */
export interface DrillOutcome {
  mistakes: number;
  hintsUsed: number;
}

/** GOOD for a clean run, HARD with a mistake or a hint (D8-10). */
export function drillGrade(o: DrillOutcome): Extract<GradeKey, "good" | "hard"> {
  return o.mistakes === 0 && o.hintsUsed === 0 ? "good" : "hard";
}

/** The card's `solution`: the line's UCI, space-separated; capped at the first 20 plies when longer than 120 chars. */
export function openingSolution(ucis: readonly string[]): string {
  const whole = ucis.join(" ");
  if (whole.length <= OPENING_SOLUTION_MAX) return whole;
  let plies = ucis.slice(0, OPENING_SOLUTION_CAP_PLIES);
  while (plies.join(" ").length > OPENING_SOLUTION_MAX) plies = plies.slice(0, -1);
  return plies.join(" ");
}

/** The non-FSRS columns of a new OPENING card. */
export interface OpeningCardSeed {
  itemKey: string;
  deck: typeof OPENING_DECK;
  kind: typeof OPENING_KIND;
  openingId: bigint;
  fen: string;
  solution: string;
  orient: DrillColor;
  theme: typeof OPENING_THEME;
}

export function openingCardSeed(o: { openingId: number | bigint; lineUcis: readonly string[]; userColor: DrillColor }): OpeningCardSeed {
  return {
    itemKey: openingItemKey(o.openingId),
    deck: OPENING_DECK,
    kind: OPENING_KIND,
    openingId: BigInt(o.openingId),
    fen: STANDARD_START_FEN,
    solution: openingSolution(o.lineUcis),
    orient: o.userColor,
    theme: OPENING_THEME,
  };
}

/** An existing OPENING card: its FSRS columns plus the skip marker. */
export interface OpeningCardIn extends CardRow {
  suspendedUntil?: Date | null;
}

/** Due for a review: `due ≤ now` and not suspended (`suspendedUntil` null or passed). */
export function isOpeningCardDue(card: Pick<OpeningCardIn, "due" | "suspendedUntil">, now: Date): boolean {
  if (card.due.getTime() > now.getTime()) return false;
  return !card.suspendedUntil || card.suspendedUntil.getTime() <= now.getTime();
}

export interface DrillGrading {
  grade: "good" | "hard";
  /** No card existed: insert one (`seed` + `scheduled.card`). */
  created: boolean;
  /** The card was graded (created or due); false = practice, the card is untouched. */
  rescheduled: boolean;
  /** The new FSRS state when rescheduled, else null. */
  scheduled: Scheduled | null;
  /** The card's due after this drill (the new one, or the untouched card's). */
  due: Date;
  /** The attempt row's P5 columns (`training_attempts`). */
  attempt: {
    deck: typeof OPENING_DECK;
    kind: typeof OPENING_KIND;
    theme: typeof OPENING_THEME;
    solved: true;
    firstTry: boolean;
    hintsUsed: number;
    wrongTries: number;
    solutionShown: boolean;
    /** Null for practice (no FSRS update). */
    grade: "good" | "hard" | null;
    suggestedGrade: "good" | "hard";
    /** Null for practice. */
    scheduledDays: number | null;
  };
}

/**
 * Grades one drill run at `now` (LRN-3): creates the card when `card` is null, reviews it when due, else logs
 * practice. `itemKey` seeds the fuzz (the card's identity, P5-FX-3).
 */
export function gradeOpeningDrill(i: {
  card: OpeningCardIn | null;
  itemKey: string;
  outcome: DrillOutcome;
  now: Date;
  prefs: SchedulePrefs;
  /** The FSRS scheduler (tests pass a fuzz-off one); production's by default. */
  sched?: Parameters<typeof scheduleCard>[4];
}): DrillGrading {
  const grade = drillGrade(i.outcome);
  const clean = grade === "good";
  const base = {
    deck: OPENING_DECK,
    kind: OPENING_KIND,
    theme: OPENING_THEME,
    solved: true as const,
    firstTry: clean,
    hintsUsed: i.outcome.hintsUsed,
    wrongTries: i.outcome.mistakes,
    solutionShown: i.outcome.hintsUsed > 0,
    suggestedGrade: grade,
  };
  const created = i.card === null;
  if (i.card && !isOpeningCardDue(i.card, i.now)) {
    return { grade, created: false, rescheduled: false, scheduled: null, due: i.card.due, attempt: { ...base, grade: null, scheduledDays: null } };
  }
  const card: CardRow = { ...(i.card ?? newCardRow(i.now)), fuzzKey: i.itemKey };
  const scheduled = scheduleCard(card, grade, i.now, i.prefs, i.sched);
  return { grade, created, rescheduled: true, scheduled, due: scheduled.card.due, attempt: { ...base, grade, scheduledDays: scheduled.scheduledDays } };
}

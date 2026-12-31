// Phase 8 persona states (phase-08 plan 6.6 "Persona writers"; testing X4): the Learn states e2e specs lease.
// Pure data: no Prisma import, so Playwright and the web's persona registry (apps/web/e2e/personas/p08.ts) can load it.
// The writer is ./p08-personas.ts; scripts/dev/personas.ts applies a P8 state after P1's billing UPDATE, P3's game
// clear, P4's state and P5's state (learn-caughtup-fork writes P5's `bank-caughtup` first).
//
// Every state is relative to the reset's `now` and deterministic (seeded run ids), so a reset run twice writes the
// same rows. The lesson and opening rows the states point at come from the product's own pipelines (J7
// scripts/lessons/build.ts, J8 scripts/openings/enrich.ts, B11 scripts/backfill/legend-practice-seed.ts), never from
// this file: a reset refuses when they are missing.

export type P08PersonaName = "learn-fresh" | "learn-lesson-progress" | "learn-opening-due" | "learn-legend-unfinished" | "learn-caughtup-fork";

export interface P08LessonProgressSpec {
  lesson: string;
  status: "NOT_STARTED" | "IN_PROGRESS" | "COMPLETED";
  lastPly: number | null;
  bestStars: number;
  lastStars: number;
  attempts: number;
  /** The current run's answers, by checkpoint ply (LessonCheckpointsV1). */
  checkpoints: Record<string, "first_try" | "after_wrong" | "hint" | "shown">;
  lastSeq: number;
  /** Minutes before `now` the run started. */
  startedMinutesAgo: number;
}

export interface P08OpeningCardSpec {
  /** The opening's slug (a mainline with a drill line, e.g. italian-game). */
  opening: string;
  /** The card was created by a clean first drill this many days before `now` (GOOD), then made due at `now` + dueOffsetMs. */
  createdDaysAgo: number;
  dueOffsetMs: number;
}

export interface P08LegendGameSpec {
  /** The practice position's slug. */
  position: string;
  /** Plies played since the position (the member's moves are the legend's, the bot's are the game's replies). */
  plies: number;
}

export interface P08PersonaState {
  name: P08PersonaName;
  description: string;
  /** Design states the persona reaches on real routes (`Board.state`), for the state-coverage check. */
  states: readonly string[];
  /** A P5 pool persona written first (learn-caughtup-fork: the Mistake Bank caught-up state). */
  p05?: "bank-caughtup";
  /** After the P5 state: theme_mastery ewma overrides, so the plan's focus theme is the one the persona needs. */
  masteryEwma?: Readonly<Record<string, number>>;
  lessons: readonly P08LessonProgressSpec[];
  openingCards: readonly P08OpeningCardSpec[];
  legendGame: P08LegendGameSpec | null;
}

const HOUR_MS = 3_600_000;

export const P08_PERSONA_STATES: Readonly<Record<P08PersonaName, P08PersonaState>> = {
  "learn-fresh": {
    name: "learn-fresh",
    description: "Entitled member with no lesson progress, no opening cards and no unfinished legend game",
    states: ["V3LessonPlayer.narrating", "V3LearnOpenings.default", "V3TryCatalogue.default"],
    lessons: [],
    openingCards: [],
    legendGame: null,
  },
  "learn-lesson-progress": {
    name: "learn-lesson-progress",
    // Plan 6.6 names a second (Morphy–Anderssen) lesson; only the Opera Game is authored, so the in-progress run is
    // the Opera Game at ply 22 (build-plan WP-0).
    description: "Member half-way through the Opera Game lesson (in progress at ply 22, no checkpoint answered yet)",
    states: ["V3LessonPlayer.resume", "V3LegendDetail.lesson_in_progress"],
    lessons: [
      { lesson: "morphy-opera-game", status: "IN_PROGRESS", lastPly: 22, bestStars: 0, lastStars: 0, attempts: 1, checkpoints: {}, lastSeq: 4, startedMinutesAgo: 12 },
    ],
    openingCards: [],
    legendGame: null,
  },
  "learn-opening-due": {
    name: "learn-opening-due",
    description: "Member with one Italian Game opening card, due an hour ago",
    states: ["V3TrainHub.openings_due", "V3LearnOpenings.complete_member"],
    lessons: [],
    openingCards: [{ opening: "italian-game", createdDaysAgo: 4, dueOffsetMs: -1 * HOUR_MS }],
    legendGame: null,
  },
  "learn-legend-unfinished": {
    name: "learn-legend-unfinished",
    description: "Member with an unfinished legend game on Kasparov–Topalov 1999, four plies in",
    states: ["V3TryGameKT.resume", "V3TryPosition.unfinished"],
    lessons: [],
    openingCards: [],
    legendGame: { position: "kasparov-topalov-1999", plies: 4 },
  },
  "learn-caughtup-fork": {
    name: "learn-caughtup-fork",
    description: "Member who reviewed today's 10 bank positions (caught up) and whose focus theme is fork",
    states: ["V3BankCaughtUp.caughtup_lesson"],
    p05: "bank-caughtup",
    // P5's caught-up mastery has pin lowest (0.18); fork below it makes `focusTheme()` pick fork (lowest EWMA, ≥ 5 attempts).
    masteryEwma: { fork: 0.12 },
    lessons: [],
    openingCards: [],
    legendGame: null,
  },
};

export function getP08PersonaState(name: string): P08PersonaState {
  const s = (P08_PERSONA_STATES as Record<string, P08PersonaState | undefined>)[name];
  if (!s) throw new Error(`unknown P8 persona "${name}"`);
  return s;
}

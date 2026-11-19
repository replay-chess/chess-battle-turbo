// Phase 7 persona states (phase-07 plan 6.6, 1.2 T8/T9/T14, 12.5): the coach states e2e specs lease and the owner's
// manual test resets (`coach-member`, `coach-fresh`, `coach-capped`, `coach-month-capped`, `coach-trial-capped`,
// `coach-lapsing`). Pure data and pure helpers: no Prisma import, so Playwright and the web's persona registry
// (apps/web/e2e/personas/p07.ts) can load it. The writer is ./p07-personas.ts.
//
// Every state owns P3's design GAME (the V3ReviewSummary game vs tal_fan_77, "G-01"), analysed. What differs:
//   - the review text: P3's template (`coach-fresh` …) or model-style text that passes the P7 verifier on the game's
//     stored analysis (`coach-member`: `source:"llm"`, `textStatus:"READY"`, every Sentence `v:true`, earned at write
//     time by ./p07-personas.ts, which refuses to write a sentence that fails);
//   - one GAME thread with two question/answer pairs (`coach-member`: one COMPLETE verified answer, one FALLBACK
//     `unverified` answer whose drafts failed the verifier);
//   - the fair-use meter (`coach_usage_days`, one row per LOCAL day of users."timeZone", plan 8.9): today at the
//     member's daily cap, the month at the monthly cap, or today at the trial's daily cap, all from COACH_LIMITS;
//   - the membership: an active paid member (the P1 `member` columns) or a running trial (`coach-trial-capped`,
//     `coach-lapsing`; `set-membership.ts` flips the latter mid-test).
// Rows are generated relative to the reset's `now`, so a reset run twice writes the same rows.
import { COACH_LIMITS } from "@repo/contracts/limits";

const DAY_MS = 86_400_000;

export const P07_PERSONA_NAMES = [
  "coach-member",
  "coach-fresh",
  "coach-capped",
  "coach-month-capped",
  "coach-trial-capped",
  "coach-lapsing",
  "coach-trial-spent",
] as const;
export type P07PersonaName = (typeof P07_PERSONA_NAMES)[number];

/** The free trial's length (apps/web/lib/billing/trial-rules.ts TRIAL_DAYS; the web's persona test pins the two). */
export const P07_TRIAL_DAYS = 7;

/** How the fair-use meter of a state is filled. */
export type P07Usage =
  /** No coach_usage_days row. */
  | { kind: "none" }
  /** The rows the persona's thread produced (coach-member: one counted answer, one fallback). */
  | { kind: "thread" }
  /** Today at the member's daily cap, plus a few earlier days (the month stays far under its cap). */
  | { kind: "member_day_cap" }
  /** The local month at the member's monthly cap; today under the daily cap. */
  | { kind: "member_month_cap" }
  /** Today at the trial's daily cap; earlier trial days under it; the trial total under its cap. */
  | { kind: "trial_day_cap" }
  /** The trial total used up on earlier trial days (each under the daily cap); nothing today. */
  | { kind: "trial_total_cap" };

export interface P07PersonaState {
  name: P07PersonaName;
  description: string;
  /** Design states the persona reaches on real routes (`Board.state`), for the state-coverage check. */
  states: readonly string[];
  /**
   * users."timeZone" candidates, preferred first. Only `coach-month-capped` has more than one: it takes the first zone
   * whose local day of the month leaves room for the month's questions (see `personaTimeZone`).
   */
  timeZones: readonly string[];
  /** A paid member (P1 `member` columns) or a trial that started `startedDaysAgo` × 24 h before the reset. */
  membership: { kind: "member" } | { kind: "trial"; startedDaysAgo: number };
  /** The review text of the G-01 game: P3's template, or the verified model-style text below. */
  text: "template" | "llm";
  /** One GAME thread on G-01 with the two pairs of `COACH_MEMBER_THREAD`. */
  thread: boolean;
  usage: P07Usage;
}

export const P07_PERSONA_STATES = {
  "coach-member": {
    name: "coach-member",
    description: "Member with the G-01 game (vs tal_fan_77) analysed, verified LLM review text, one coach thread (a verified answer and an unverified fallback)",
    states: ["V3CoachSuggested.suggested", "V3CoachExplain.explain", "V3CoachError.error"],
    timeZones: ["Asia/Kolkata"],
    membership: { kind: "member" },
    text: "llm",
    thread: true,
    usage: { kind: "thread" },
  },
  "coach-fresh": {
    name: "coach-fresh",
    description: "Member with the G-01 game analysed, P3 template review text (TEMPLATE), no coach thread, nothing used",
    states: ["V3CoachSuggested.suggested", "V3CoachTyping.typing", "V3CoachStreaming.streaming"],
    timeZones: ["UTC"],
    membership: { kind: "member" },
    text: "template",
    thread: false,
    usage: { kind: "none" },
  },
  "coach-capped": {
    name: "coach-capped",
    description: "Member at today's fair-use cap (30 coach questions today in Asia/Kolkata), the month far under its cap",
    states: ["V3CoachRateLimit.ratelimit"],
    timeZones: ["Asia/Kolkata"],
    membership: { kind: "member" },
    text: "template",
    thread: false,
    usage: { kind: "member_day_cap" },
  },
  "coach-month-capped": {
    name: "coach-month-capped",
    description: "Member at this month's fair-use cap (150 questions this local month), today under the daily cap",
    states: ["V3CoachRateLimit.ratelimit"],
    timeZones: ["Europe/Berlin", "Pacific/Kiritimati", "Pacific/Pago_Pago"],
    membership: { kind: "member" },
    text: "template",
    thread: false,
    usage: { kind: "member_month_cap" },
  },
  "coach-trial-capped": {
    name: "coach-trial-capped",
    description: "Trialist (trial started 2 days ago) at today's 10 trial questions in America/Los_Angeles, 24 of 40 used",
    states: ["V3CoachRateLimit.ratelimit"],
    timeZones: ["America/Los_Angeles"],
    membership: { kind: "trial", startedDaysAgo: 2 },
    text: "template",
    thread: false,
    usage: { kind: "trial_day_cap" },
  },
  "coach-lapsing": {
    name: "coach-lapsing",
    description: "Trialist one day into the trial, nothing used: set-membership.ts --status expired flips it mid-test (paywall in place)",
    states: ["V3CoachPaywall.paywall"],
    timeZones: ["UTC"],
    membership: { kind: "trial", startedDaysAgo: 1 },
    text: "template",
    thread: false,
    usage: { kind: "none" },
  },
  "coach-trial-spent": {
    name: "coach-trial-spent",
    description: "Trialist (trial started 6 days ago) who used all 40 trial questions on earlier days, none today (UTC)",
    states: ["V3CoachRateLimit.ratelimit"],
    timeZones: ["UTC"],
    membership: { kind: "trial", startedDaysAgo: 6 },
    text: "template",
    thread: false,
    usage: { kind: "trial_total_cap" },
  },
} as const satisfies Record<P07PersonaName, P07PersonaState>;

export function isP07PersonaName(name: string): name is P07PersonaName {
  return (P07_PERSONA_NAMES as readonly string[]).includes(name);
}

export function getP07PersonaState(name: string): P07PersonaState {
  if (!isP07PersonaName(name)) throw new Error(`unknown P7 persona "${name}" (known: ${P07_PERSONA_NAMES.join(", ")})`);
  return P07_PERSONA_STATES[name];
}

// ── Membership ─────────────────────────────────────────────────────────────────────────────────────────────────

/** The users billing columns of a state (the same keys as P1's BillingColumns, apps/web/e2e/personas/p01.ts). */
export interface P07Billing {
  plan: string | null;
  planInterval: string | null;
  subscriptionStatus: string | null;
  subscriptionProductId: string | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  subscriptionUpdatedAt: Date | null;
  trialStartedAt: Date | null;
  trialEndsAt: Date | null;
  hasSubscription: boolean;
}

/** The e2e fixture product (P1's personas and the catalog's E2E_FIXTURE_PRODUCT_ID outside production). */
export const P07_FIXTURE_PRODUCT = "e2e-fixture";

/**
 * A paid member is P1's `member` (active, 30 days left, trial used 60 days ago; the web test pins the equality); a
 * trialist holds an active subscription whose first period is the trial (P1's `trial5` shape).
 */
export function p07Billing(state: P07PersonaState, now: Date): P07Billing {
  const t = now.getTime();
  const base = {
    plan: "player",
    planInterval: "month",
    subscriptionStatus: "active",
    subscriptionProductId: P07_FIXTURE_PRODUCT,
    cancelAtPeriodEnd: false,
    subscriptionUpdatedAt: now,
    hasSubscription: true,
  };
  if (state.membership.kind === "member") {
    return {
      ...base,
      currentPeriodEnd: new Date(t + 30 * DAY_MS),
      trialStartedAt: new Date(t - 60 * DAY_MS),
      trialEndsAt: new Date(t - 53 * DAY_MS),
    };
  }
  const started = new Date(t - state.membership.startedDaysAgo * DAY_MS);
  const ends = new Date(started.getTime() + P07_TRIAL_DAYS * DAY_MS);
  return { ...base, currentPeriodEnd: ends, trialStartedAt: started, trialEndsAt: ends };
}

// ── Local days ─────────────────────────────────────────────────────────────────────────────────────────────────

/** "YYYY-MM-DD" of the local calendar day of `at` in `timeZone` (the coach's day starts at local midnight, plan 8.9). */
export function localDay(at: Date, timeZone: string): string {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
  const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

/** A day key `n` calendar days after `day` (negative: before). */
export function addDays(day: string, n: number): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** Day of the month (1-based) of a day key. */
export function dayOfMonth(day: string): number {
  return Number(day.slice(8, 10));
}

/** Today's questions of `coach-month-capped` (under the daily cap, so the month is the binding scope). */
export const MONTH_CAP_TODAY_QUESTIONS = Math.min(12, COACH_LIMITS.member.perDay - 1);

/** The local day of the month from which the month's questions fit in earlier days at ≤ perDay each. */
export const MONTH_CAP_ROOM_DAY =
  1 + Math.ceil((COACH_LIMITS.member.perMonth - MONTH_CAP_TODAY_QUESTIONS) / COACH_LIMITS.member.perDay);

/**
 * users."timeZone" of a state at `now`. `coach-month-capped` needs past days in its local month: it takes the first
 * candidate whose local day of the month is ≥ MONTH_CAP_ROOM_DAY (every row ≤ the daily cap), else the first that is
 * not the 1st (the month's questions then sit on fewer days, more per day than a member could ask: a state real use
 * cannot reach in the first days of a month, but the meter only sums the rows). Kiritimati (UTC+14) and Pago Pago
 * (UTC−11) are 25 hours apart, so one of them is never on the 1st.
 */
export function personaTimeZone(state: P07PersonaState, now: Date): string {
  const first = state.timeZones[0]!;
  if (state.usage.kind !== "member_month_cap") return first;
  const roomy = state.timeZones.find((tz) => dayOfMonth(localDay(now, tz)) >= MONTH_CAP_ROOM_DAY);
  if (roomy) return roomy;
  const notFirst = state.timeZones.find((tz) => dayOfMonth(localDay(now, tz)) >= 2);
  if (!notFirst) throw new Error(`${state.name}: every candidate time zone is on the 1st of a month`);
  return notFirst;
}

// ── The fair-use meter ─────────────────────────────────────────────────────────────────────────────────────────

/**
 * Model usage of one answered question, from the plan's cost sheet (8.9: a follow-up ≈ $0.004–0.009, a first
 * question ≈ $0.012–0.016): prompt tokens with the cached system/game prefix read back, a short answer.
 */
export const P07_QUESTION_USAGE = {
  inputTokens: 5_600,
  outputTokens: 240,
  cacheReadTokens: 4_100,
  cacheWriteTokens: 1_300,
  chatCostMicroUsd: 7_400,
} as const;

/** One coach_usage_days row (the member's local day). */
export interface P07UsageRow {
  day: string;
  questions: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  chatCostMicroUsd: number;
  bgCostMicroUsd: number;
}

function questionsRow(day: string, questions: number): P07UsageRow {
  const u = P07_QUESTION_USAGE;
  return {
    day,
    questions,
    inputTokens: questions * u.inputTokens,
    outputTokens: questions * u.outputTokens,
    cacheReadTokens: questions * u.cacheReadTokens,
    cacheWriteTokens: questions * u.cacheWriteTokens,
    chatCostMicroUsd: questions * u.chatCostMicroUsd,
    bgCostMicroUsd: 0,
  };
}

/** coach-capped: today at perDay, yesterday 12 and the day before 7 (well under the month). */
export const MEMBER_DAY_CAP_HISTORY = [
  { daysAgo: 2, questions: 7 },
  { daysAgo: 1, questions: 12 },
] as const;

/** coach-trial-capped: the two earlier trial days (6 and 8), then today at trial.perDay. */
export const TRIAL_DAY_CAP_HISTORY = [
  { daysAgo: 2, questions: 6 },
  { daysAgo: 1, questions: 8 },
] as const;

/** coach-trial-spent: the trial total spread over the five earlier trial days (8 a day, under trial.perDay). */
export function trialTotalHistory(perTrial: number = COACH_LIMITS.trial.perTrial): { daysAgo: number; questions: number }[] {
  const days = 5;
  return Array.from({ length: days }, (_, i) => ({
    daysAgo: days - i,
    questions: Math.floor(perTrial / days) + (i < perTrial % days ? 1 : 0),
  }));
}

/**
 * The coach_usage_days rows of a state at `now` in `timeZone` (oldest first). `thread` rows come from the writer
 * (./p07-personas.ts `threadUsageRow`), so this returns none for them.
 */
export function usageRows(state: P07PersonaState, now: Date, timeZone: string): P07UsageRow[] {
  const L = COACH_LIMITS;
  const today = localDay(now, timeZone);
  switch (state.usage.kind) {
    case "none":
    case "thread":
      return [];
    case "member_day_cap":
      return [...MEMBER_DAY_CAP_HISTORY.map((h) => questionsRow(addDays(today, -h.daysAgo), h.questions)), questionsRow(today, L.member.perDay)];
    case "trial_day_cap":
      return [...TRIAL_DAY_CAP_HISTORY.map((h) => questionsRow(addDays(today, -h.daysAgo), h.questions)), questionsRow(today, L.trial.perDay)];
    case "trial_total_cap":
      return trialTotalHistory(L.trial.perTrial).map((h) => questionsRow(addDays(today, -h.daysAgo), h.questions));
    case "member_month_cap": {
      const todayQ = MONTH_CAP_TODAY_QUESTIONS;
      const past = dayOfMonth(today) - 1;
      if (past < 1) throw new Error(`${state.name}: ${today} is the 1st of the month in ${timeZone}; pick a zone with personaTimeZone()`);
      const rest = L.member.perMonth - todayQ;
      const rows: P07UsageRow[] = [];
      // Evenly over the month's earlier days, the 1st first (≤ perDay each from MONTH_CAP_ROOM_DAY on).
      for (let k = 1; k <= past; k++) {
        const q = Math.floor(rest / past) + (k <= rest % past ? 1 : 0);
        if (q > 0) rows.push(questionsRow(addDays(today, -(dayOfMonth(today) - k)), q));
      }
      rows.push(questionsRow(today, todayQ));
      return rows;
    }
  }
}

// ── coach-member's text ─────────────────────────────────────────────────────────────────────────────────────────
// Written the way REVIEW_TEXT's model is asked to write it (plan 8.8: 2–4 summary sentences; per key moment an ask,
// 1–3 why sentences and the five plan chips; a best decision), about the G-01 game only. Every sentence must pass the
// verifier against the game's stored analysis (./p07-personas.ts checks it on every write; the unit test pins it).

export interface P07ReviewText {
  summary: readonly string[];
  coachLine: string;
  bestDecision: string;
  moments: readonly {
    ply: number;
    ask: string;
    why: readonly string[];
    plan: { attack: string; defend: string; trade: string; improve: string; unsure: string };
  }[];
}

export const COACH_MEMBER_REVIEW_TEXT: P07ReviewText = {
  summary: [
    "You lost after a close opening, and the game turned in the middlegame.",
    "On move 19, Qd2 missed Rxf5, which would have won the bishop on f5.",
    "Two moves later, Bxc6 gave a bishop for a pawn and decided the game.",
    "Earlier, b3 was an inaccuracy: Qc1 kept the bishop on e3 protected.",
  ],
  coachLine: "The game turned on move 19, when Qd2 let Rxf5 pass.",
  bestDecision: "Your best decision was 18.fxe3, taking back on e3.",
  moments: [
    {
      ply: 32,
      ask: "Move 17. Black’s knight on c4 is eyeing your bishop on e3. What would you play?",
      why: [
        "After b3 the knight takes on e3 and fxe3 leaves you with doubled e-pawns.",
        "Qc1 keeps the queen ready to recapture on e3 instead.",
      ],
      plan: {
        attack: "Attacking was not the idea here. Qc1 first protects the bishop on e3.",
        defend: "Right instinct. Qc1 protects the bishop on e3 before the knight takes it.",
        trade: "Trading on e3 helps Black. Qc1 keeps the bishop protected instead.",
        improve: "Improving a piece can wait. Qc1 protects the bishop on e3 first.",
        unsure: "The engine’s idea was to defend with Qc1.",
      },
    },
    {
      ply: 36,
      ask: "Move 19. Black just played Bg3. Something was available here. What would you play?",
      why: [
        "Bg3 left the bishop on f5 with no defender, and your rook sees it down the open f-file.",
        "Rxf5 wins a whole piece.",
        "Qd2 let the chance pass, which is why it is marked Miss.",
      ],
      plan: {
        attack: "There was something more direct than an attack. Rxf5 wins the bishop on f5.",
        defend: "Nothing needed defending. Rxf5 wins the loose bishop on f5.",
        trade: "Right instinct. Rxf5 takes the loose bishop and wins a piece.",
        improve: "Improving a piece lets the chance pass. Rxf5 wins the bishop on f5.",
        unsure: "Look for loose pieces: Rxf5 wins the bishop on f5.",
      },
    },
    {
      ply: 40,
      ask: "Move 21. The position is still close. What would you play?",
      why: [
        "The queen on c7 guards c6, so Bxc6 gives a bishop for a pawn.",
        "Ne2 challenges the bishop on g3 and keeps the game level.",
        "This was the move that decided the game.",
      ],
      plan: {
        attack: "An attack does not work here. Ne2 challenges the bishop on g3 instead.",
        defend: "Defending is close, but Ne2 does more: it challenges the bishop on g3.",
        trade: "Bxc6 trades a bishop for a pawn. Ne2 challenges the bishop on g3 instead.",
        improve: "Right instinct. Ne2 improves the knight and challenges the bishop on g3.",
        unsure: "The engine’s idea was Ne2, challenging the bishop on g3.",
      },
    },
  ],
};

// ── coach-member's thread ───────────────────────────────────────────────────────────────────────────────────────

/** One question of the thread, its answer and when it was asked (hours before the reset). */
export interface P07ThreadPair {
  kind: "CHIP" | "TYPED";
  chipKey: string | null;
  ply: number;
  question: string;
  hoursAgo: number;
  /** COMPLETE: the verified answer. */
  answer:
    | { status: "COMPLETE"; sentences: readonly string[]; arrow: { from: string; to: string } }
    /** FALLBACK unverified: both drafts failed the verifier (stored as failedRules), the engine line is shown. */
    | { status: "FALLBACK"; drafts: readonly (readonly string[])[] };
  usage: { inputTokens: number; outputTokens: number; cacheRead: number; cacheWrite: number; costMicroUsd: number; latencyMs: number; firstSentenceMs: number | null };
}

/** The coach's prompt version of the stored answers (plan 8.5 PROMPT_VERSION = 1). */
export const P07_THREAD_PROMPT_VERSION = 1;
/** The REVIEW_TEXT prompt version of coach-member's review text. */
export const P07_REVIEW_PROMPT_VERSION = 1;
/** The `model` of persona-written rows: a seed marker, never a provider's model id (no model id lives in code). */
export const P07_PERSONA_MODEL = "seed/p07-persona";
/** Background (REVIEW_TEXT) cost of coach-member's review text, on the thread's local day. */
export const P07_REVIEW_TEXT_COST_MICRO_USD = 560;

/**
 * The design's first chip (V3CoachSuggested "Why was 19.Qd2 a miss?", the board's verified answer) and T3's typed
 * question, whose two drafts invent a threat the facts do not hold, so it fell back to the engine line.
 */
export const COACH_MEMBER_THREAD: readonly P07ThreadPair[] = [
  {
    kind: "CHIP",
    chipKey: "why_marked",
    ply: 36,
    question: "Why was 19.Qd2 a miss?",
    hoursAgo: 50,
    answer: {
      status: "COMPLETE",
      sentences: [
        "Qd2 doesn’t lose anything by itself, but it lets Rxf5 pass.",
        "After Bg3 nothing of Black’s defends the bishop on f5.",
        "Your rook on f1 sees it down the open f-file, so Rxf5 wins a whole piece.",
        "The engine rates Rxf5 about +2.7 and Qd2 about −0.6.",
      ],
      arrow: { from: "f1", to: "f5" },
    },
    usage: { inputTokens: 6_900, outputTokens: 210, cacheRead: 2_300, cacheWrite: 4_600, costMicroUsd: 13_100, latencyMs: 4_200, firstSentenceMs: 1_350 },
  },
  {
    kind: "TYPED",
    chipKey: null,
    ply: 36,
    question: "What is Black threatening after Rxf5?",
    hoursAgo: 49.9,
    answer: {
      status: "FALLBACK",
      drafts: [
        ["After Rxf5, Black threatens Qxh2 mate."],
        ["After Rxf5 Black threatens Qh2+ and the engine rates it about −1.5."],
      ],
    },
    usage: { inputTokens: 11_800, outputTokens: 310, cacheRead: 9_200, cacheWrite: 0, costMicroUsd: 9_800, latencyMs: 6_100, firstSentenceMs: null },
  },
];


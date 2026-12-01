// The coach's fair-use numbers (phase-07 plan §0 D6, §7.1, §8.9): the one source every coach surface reads. The web
// applies server-side env overrides in WEB/lib/coach/limits.server.ts (`COACH_LIMIT_*`, §7.11) and all member-facing
// copy (the footer label, the limit notes, `/help#fair-use`) is rendered from the effective values through
// WEB/lib/coach/copy.ts, never from literals. Dependency-free (no zod), so client code may import it.
//
//   burst   every viewer: questions per rolling window (the route limiter's `coach-burst` bucket, ≤ 60 s, AP-11)
//   member  30 a day, 150 a calendar month (viewer's time zone), $1.50 of model cost a month
//   trial   10 a day, 40 over the whole trial, $0.40 of model cost over the trial
//   lowAt   the footer turns "{n} LEFT …" when the binding remaining count is at or below this
//
// Costs are micro-USD (1 USD = 1_000_000 µUSD), the unit `coach_usage_days` and `coach_spend_days` store.
export const COACH_LIMITS = {
  burst: { limit: 5, windowSec: 60 },
  member: { perDay: 30, perMonth: 150, costMicroUsdPerMonth: 1_500_000 },
  trial: { perDay: 10, perTrial: 40, costMicroUsdPerTrial: 400_000 },
  lowAt: 5,
} as const;

/** The shape `limits.server.ts` returns after env overrides (same keys, plain numbers). */
export type CoachLimits = {
  burst: { limit: number; windowSec: number };
  member: { perDay: number; perMonth: number; costMicroUsdPerMonth: number };
  trial: { perDay: number; perTrial: number; costMicroUsdPerTrial: number };
  lowAt: number;
};

/** The longest question a member may type (CoachAsk.question, the composer counter, CoachContext.limits). */
export const COACH_QUESTION_MAX_CHARS = 500;

/** µUSD per USD. */
export const MICRO_USD_PER_USD = 1_000_000;

// ── Background review text (FIX-3, verify-3 B1/S3) ──────────────────────────────────────────────────────────────
// The LLM text of a finished game's review (REVIEW_TEXT, plan §7.8) is written in the background for ENTITLED members
// only, under its own per-member budget, never the chat cost cap above (`costMicroUsdPerMonth` of `member`/`trial`):
//   perDay                REVIEW_TEXT attempts that may call the model, a UTC day (reserved before the call)
//   perMonth              the same, a UTC calendar month
//   costMicroUsdPerMonth  their model cost, a UTC calendar month (no new attempt once reached)
// Enforced where a job is queued (the analysis final batch, the review page's lazy enqueue) AND where it runs (the
// worker's atomic reservation on `coach_review_text_days`), so a backlog cannot overspend. Over budget, the review
// keeps P3's template text. UTC days: the member never reads this budget, and a time-zone change cannot reopen a day.
// Env overrides (worker and web read the same names; a positive integer, else the default):
//   COACH_LIMIT_REVIEW_TEXT_DAY, COACH_LIMIT_REVIEW_TEXT_MONTH, COACH_LIMIT_REVIEW_TEXT_COST_MICRO_USD
export const REVIEW_TEXT_LIMITS = {
  perDay: 15,
  perMonth: 150,
  costMicroUsdPerMonth: 1_000_000,
} as const;

export type ReviewTextLimits = { perDay: number; perMonth: number; costMicroUsdPerMonth: number };

/** The env names of the review-text budget overrides. */
export const REVIEW_TEXT_LIMIT_ENV = {
  perDay: "COACH_LIMIT_REVIEW_TEXT_DAY",
  perMonth: "COACH_LIMIT_REVIEW_TEXT_MONTH",
  costMicroUsdPerMonth: "COACH_LIMIT_REVIEW_TEXT_COST_MICRO_USD",
} as const;

/** Largest accepted override per key (`texts` is a SmallInt day counter; the cost sums fit a bigint). */
const REVIEW_TEXT_LIMIT_MAX = { perDay: 10_000, perMonth: 1_000_000, costMicroUsdPerMonth: 1_000_000_000 } as const;

/**
 * `REVIEW_TEXT_LIMITS` with the env overrides applied, and the names whose value was not a positive integer within
 * range (ignored: the default stands). The worker refuses to boot on an invalid name; the web logs it once.
 */
export function reviewTextLimitsFromEnv(env: Readonly<Record<string, string | undefined>>): { limits: ReviewTextLimits; invalid: string[] } {
  const invalid: string[] = [];
  const read = (key: keyof ReviewTextLimits): number => {
    const name = REVIEW_TEXT_LIMIT_ENV[key];
    const raw = env[name]?.trim();
    if (raw === undefined || raw === "") return REVIEW_TEXT_LIMITS[key];
    const n = Number(raw);
    if (/^\d+$/.test(raw) && Number.isSafeInteger(n) && n > 0 && n <= REVIEW_TEXT_LIMIT_MAX[key]) return n;
    invalid.push(name);
    return REVIEW_TEXT_LIMITS[key];
  };
  return { limits: { perDay: read("perDay"), perMonth: read("perMonth"), costMicroUsdPerMonth: read("costMicroUsdPerMonth") }, invalid };
}

/** One member's review-text usage: this UTC day's attempts, this UTC month's attempts and cost. */
export type ReviewTextUsage = { dayTexts: number; monthTexts: number; monthCostMicroUsd: number };

/** Is the member's background review-text budget spent (no new model attempt may be queued or run)? */
export function reviewTextBudgetReached(u: ReviewTextUsage, limits: ReviewTextLimits): boolean {
  return u.dayTexts >= limits.perDay || u.monthTexts >= limits.perMonth || u.monthCostMicroUsd >= limits.costMicroUsdPerMonth;
}

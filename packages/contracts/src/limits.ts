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

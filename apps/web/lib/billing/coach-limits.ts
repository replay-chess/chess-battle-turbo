// The coach's fair-use caps (phase-11 plan D22, §8.15; phase-07 plan D6, §7.1 `CT/limits.ts`): one source for every
// surface that prints them (the pricing feature row, the Help `fair-use` answer, P7's fair-use pause). Client-safe
// data, no imports.
//
// CROSS-PHASE ADAPTER (interface check 2): Phase 7 owns `packages/contracts/src/limits.ts` (`@repo/contracts/limits`,
// `COACH_LIMITS`) and is built in parallel, so this file carries P7's PLANNED constant, shape and numbers verbatim
// (members 30 a day and 150 a month; trial 10 a day and 40 over the trial). Phase 11 must not create CT/limits.ts.
// After P7 merges, the whole body becomes one line:
//
//   export { COACH_LIMITS } from "@repo/contracts/limits";
//
// and coach-limits.test.ts keeps proving the numbers P11's copy relies on. P7's server-side env overrides
// (`COACH_LIMIT_*`, WEB/lib/coach/limits.server.ts) change what the coach enforces, not this public copy.

export const COACH_LIMITS = {
  /** Every caller: 5 questions per 60 s. */
  burst: { limit: 5, windowSec: 60 },
  /** A member: 30 a day, 150 a month, $1.50 of model cost a month. */
  member: { perDay: 30, perMonth: 150, costMicroUsdPerMonth: 1_500_000 },
  /** A trialist: 10 a day, 40 over the whole trial, $0.40 over the trial. */
  trial: { perDay: 10, perTrial: 40, costMicroUsdPerTrial: 400_000 },
  /** The composer shows "n left" from this many remaining questions. */
  lowAt: 5,
} as const;

export type CoachLimits = typeof COACH_LIMITS;

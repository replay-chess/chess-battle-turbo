// The coach's effective fair-use limits (phase-07 plan §0 D6, §7.11, §8.9): `COACH_LIMITS` (@repo/contracts/limits,
// the one source) with the server-side env overrides. Read only here; every other coach module and every piece of
// member-facing copy (WEB/lib/coach/copy.ts) takes the result, never the env.
//
//   COACH_LIMIT_BURST                  questions per 60 s window, every viewer       (the `coach-burst` bucket)
//   COACH_LIMIT_MEMBER_DAY             member questions a local day
//   COACH_LIMIT_MEMBER_MONTH           member questions a calendar month (viewer's time zone)
//   COACH_LIMIT_MEMBER_COST_MICRO_USD  member model cost a month, µUSD
//   COACH_LIMIT_TRIAL_DAY              trial questions a local day
//   COACH_LIMIT_TRIAL_TOTAL            trial questions over the whole trial
//   COACH_LIMIT_TRIAL_COST_MICRO_USD   trial model cost over the whole trial, µUSD
//
// FIX-3 (verify-3 B1/S3): the background review text's own per-member budget, read by the review page's lazy enqueue
// (the worker reads the same names): COACH_LIMIT_REVIEW_TEXT_DAY, COACH_LIMIT_REVIEW_TEXT_MONTH,
// COACH_LIMIT_REVIEW_TEXT_COST_MICRO_USD (@repo/contracts/limits REVIEW_TEXT_LIMITS). Never part of the chat caps above.
//
// An override must be a positive integer; anything else is ignored (the default stands) and reported once per
// process, so a typo in a dashboard can never switch the caps off or take the coach down.
import { COACH_LIMITS, reviewTextLimitsFromEnv, type CoachLimits, type ReviewTextLimits } from "@repo/contracts/limits";
import { COACH_BURST_LIMIT } from "@repo/contracts/http/registry/coach";
import { logger } from "@/lib/logger";
import { checkRateLimit, defineRateLimit, refundRateLimit, type RateLimitDecision, type RateLimitSpec, type RateLimitSubject } from "@/lib/rate-limit-db";

type Env = Readonly<Record<string, string | undefined>>;

/** The env names this module reads, in the order of `COACH_LIMITS`. */
export const COACH_LIMIT_ENV = {
  burst: "COACH_LIMIT_BURST",
  memberDay: "COACH_LIMIT_MEMBER_DAY",
  memberMonth: "COACH_LIMIT_MEMBER_MONTH",
  memberCost: "COACH_LIMIT_MEMBER_COST_MICRO_USD",
  trialDay: "COACH_LIMIT_TRIAL_DAY",
  trialTotal: "COACH_LIMIT_TRIAL_TOTAL",
  trialCost: "COACH_LIMIT_TRIAL_COST_MICRO_USD",
} as const;

/** The largest value an override may take (µUSD caps fit an int column; counts fit `coach_usage_days` SmallInt sums). */
const MAX_OVERRIDE = 1_000_000_000;

const reported = new Set<string>();

/** The positive-integer override of `name`, or `fallback` (invalid values are reported once and ignored). */
export function overrideOf(env: Env, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw.trim());
  if (Number.isInteger(n) && n > 0 && n <= MAX_OVERRIDE) return n;
  if (!reported.has(name)) {
    reported.add(name);
    logger.warn("coach limit override ignored: not a positive integer", { name });
  }
  return fallback;
}

/** `COACH_LIMITS` with the env overrides applied (plain numbers, same shape). */
export function effectiveLimits(env: Env = process.env): CoachLimits {
  const L = COACH_LIMITS;
  return {
    burst: { limit: overrideOf(env, COACH_LIMIT_ENV.burst, L.burst.limit), windowSec: L.burst.windowSec },
    member: {
      perDay: overrideOf(env, COACH_LIMIT_ENV.memberDay, L.member.perDay),
      perMonth: overrideOf(env, COACH_LIMIT_ENV.memberMonth, L.member.perMonth),
      costMicroUsdPerMonth: overrideOf(env, COACH_LIMIT_ENV.memberCost, L.member.costMicroUsdPerMonth),
    },
    trial: {
      perDay: overrideOf(env, COACH_LIMIT_ENV.trialDay, L.trial.perDay),
      perTrial: overrideOf(env, COACH_LIMIT_ENV.trialTotal, L.trial.perTrial),
      costMicroUsdPerTrial: overrideOf(env, COACH_LIMIT_ENV.trialCost, L.trial.costMicroUsdPerTrial),
    },
    lowAt: L.lowAt,
  };
}

/** The review-text budget with its env overrides (invalid values are reported once and ignored). */
export function effectiveReviewTextLimits(env: Env = process.env): ReviewTextLimits {
  const { limits, invalid } = reviewTextLimitsFromEnv(env);
  for (const name of invalid) {
    if (reported.has(name)) continue;
    reported.add(name);
    logger.warn("coach limit override ignored: not a positive integer", { name });
  }
  return limits;
}

/**
 * The `coach-burst` bucket with `COACH_LIMIT_BURST` applied (CO-3 / CO-4 pass it as the route's `rateLimit`). With the
 * env unset it is the registry's `COACH_BURST_LIMIT` exactly (the contract test compares the two).
 */
export function coachBurstRateLimit(env: Env = process.env): typeof COACH_BURST_LIMIT | (Omit<typeof COACH_BURST_LIMIT, "limit"> & { limit: number }) {
  const limit = overrideOf(env, COACH_LIMIT_ENV.burst, COACH_BURST_LIMIT.limit);
  return limit === COACH_BURST_LIMIT.limit ? COACH_BURST_LIMIT : { ...COACH_BURST_LIMIT, limit };
}

/**
 * Round 11 (judge finding 14: 429 `coach-burst` after about 5 quick sends, repeats, help and off-topic among them): an
 * answer that cost no model call and was not counted (a reused or replayed answer, help, an off-topic decline, a stored
 * explanation) gives its `coach-burst` hit back, so the 5-a-minute bucket only meters questions that make the model work.
 * Abuse protection stays: the hit moves to this bucket (30 a minute), and once it is spent the burst hit is kept.
 */
export const COACH_FREE_LIMIT = defineRateLimit({ bucket: "coach-free", limit: 30, windowSec: 60, by: "user" });

type FreeAnswerDeps = {
  check: (spec: RateLimitSpec, subject: RateLimitSubject) => Promise<Pick<RateLimitDecision, "allowed" | "retryAfterSec">>;
  refund: (spec: RateLimitSpec, subject: RateLimitSubject) => Promise<void>;
};

/** One free answer: a `coach-free` hit, and the `coach-burst` hit back while that bucket allows it (true). Never throws. */
export async function refundFreeAnswer(viewer: { clerkUserId: string | null }, deps: FreeAnswerDeps = { check: checkRateLimit, refund: refundRateLimit }): Promise<boolean> {
  const subject = { clerkUserId: viewer.clerkUserId, ip: null };
  try {
    const free = await deps.check(COACH_FREE_LIMIT, subject);
    if (!free.allowed) return false;
    await deps.refund(coachBurstRateLimit(), subject);
    return true;
  } catch {
    return false;
  }
}

/** Tests only: report invalid overrides again. */
export function resetLimitWarningsForTests(): void {
  reported.clear();
}

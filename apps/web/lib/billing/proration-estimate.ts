/**
 * The `preview_unavailable` estimate of the switch-plan modal (P10 §8.3, §4.16). Used only when the provider's
 * preview fails or times out: the confirmed amount is always the provider's `immediateChargeCents`, never this.
 *
 *   periodStart     = periodEnd − 1 interval (calendar month or year, day clamped)
 *   unusedFraction  = clamp((periodEnd − now) / (periodEnd − periodStart), 0, 1)
 *   creditCents     = round(unusedFraction × currentPrice)
 *   estimateCents   = targetPrice − creditCents
 *
 * Board example: 13 of 30 days unused on $4.99 → credit 216 ¢ ($2.16) → $47.84 for the year; the copy rounds the
 * credit to whole dollars ("about $2").
 */
import type { BillingInterval } from "./plans";
import { addMonthsUtc, DAY_MS } from "./pause-rules";

export interface ProrationInput {
  /** The price of the plan being left, in cents (499 monthly, 800 legacy, 5000 yearly). */
  currentPriceCents: number;
  /** The interval of the plan being left. */
  currentInterval: BillingInterval;
  /** The price of the target plan, in cents. */
  targetPriceCents: number;
  /** End of the current paid period (`currentPeriodEnd`). */
  periodEnd: Date;
  now: Date;
}

export interface ProrationEstimate {
  periodStart: Date;
  unusedFraction: number;
  /** Whole days left in the period, rounded down ("Unused monthly time, 13 days"). */
  unusedDays: number;
  creditCents: number;
  estimateCents: number;
  /** The credit in whole dollars, for "about $2". */
  creditDollarsRounded: number;
}

export function periodStartOf(periodEnd: Date, interval: BillingInterval): Date {
  return addMonthsUtc(periodEnd, interval === "year" ? -12 : -1);
}

function clamp01(x: number): number {
  if (!Number.isFinite(x)) return 0;
  return Math.min(1, Math.max(0, x));
}

export function estimateProration(input: ProrationInput): ProrationEstimate {
  const periodStart = periodStartOf(input.periodEnd, input.currentInterval);
  const length = input.periodEnd.getTime() - periodStart.getTime();
  const left = input.periodEnd.getTime() - input.now.getTime();
  const unusedFraction = length > 0 ? clamp01(left / length) : 0;
  const creditCents = Math.round(unusedFraction * input.currentPriceCents);
  return {
    periodStart,
    unusedFraction,
    unusedDays: Math.max(0, Math.floor(left / DAY_MS)),
    creditCents,
    estimateCents: input.targetPriceCents - creditCents,
    creditDollarsRounded: Math.round(creditCents / 100),
  };
}

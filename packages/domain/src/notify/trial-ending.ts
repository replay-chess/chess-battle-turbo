// The trial-ending reminder (phase-10 plan §8.17, moved from P4): one TRIAL_ENDING notification 48 h before the first
// charge. Producer (web): the first trialing snapshot inserts the row and a NOTIFY_DISPATCH job at the same `runAt`;
// the daily `trial-reminder-backstop` cron task inserts any missing row for trials ending in 24-72 h. The dispatcher
// re-reads the user at send time and skips a cancelled trial. Pure: the row, the dedupe key, the copy values and the
// send-time decision; the producers and the dispatcher do the writes.
import { formatDayMonthYear, utcDateKey, zoneOrUtc } from "./zone";

const HOUR_MS = 60 * 60 * 1000;
/** The reminder goes out this long before the first charge (owner sign-off §14 Q24). */
export const TRIAL_ENDING_LEAD_MS = 48 * HOUR_MS;
/** The backstop covers trials ending in `[now + 24 h, now + 72 h]`. */
export const TRIAL_BACKSTOP_FROM_MS = 24 * HOUR_MS;
export const TRIAL_BACKSTOP_TO_MS = 72 * HOUR_MS;
export const TRIAL_ENDING_URL = "/settings/membership";
const PLAN_NAME = "Coaching";
/** Prices in cents (`BILLING_PLANS`, WEB/lib/billing/plans.ts; the unit test asserts they agree). */
export const TRIAL_PLAN_PRICES = { monthly: 500, yearly: 5000 } as const;

export function trialEndingRunAt(trialEndsAt: Date): Date {
  return new Date(trialEndsAt.getTime() - TRIAL_ENDING_LEAD_MS);
}

/** One per trial: `trial_ending:<userRef>:<trialEndsAt UTC date>`. */
export function trialEndingDedupeKey(userRef: string, trialEndsAt: Date): string {
  return `trial_ending:${userRef}:${utcDateKey(trialEndsAt)}`;
}

/** The backstop's window for `now`. */
export function trialBackstopWindow(now: Date): { from: Date; to: Date } {
  return { from: new Date(now.getTime() + TRIAL_BACKSTOP_FROM_MS), to: new Date(now.getTime() + TRIAL_BACKSTOP_TO_MS) };
}

/** "$5" / "$4.50" (whole dollars drop ".00", the price style of the membership screens). */
export function formatTrialPrice(cents: number): string {
  return cents % 100 === 0 ? `$${cents / 100}` : `$${(cents / 100).toFixed(2)}`;
}

export interface TrialEndingInput {
  userRef: string;
  trialEndsAt: Date;
  /** The price charged at the trial end (the yearly price when the member switched to yearly during the trial). */
  priceCents: number;
  hasPushSubscription: boolean;
  timeZone?: string | null;
  locale?: string;
}

export interface TrialEndingRow {
  kind: "TRIAL_ENDING";
  dedupeKey: string;
  runAt: Date;
  title: string;
  body: string;
  url: string;
  emailStatus: "PENDING";
  pushStatus: "PENDING" | "SKIPPED";
}

/** The notification row the producer inserts (`ON CONFLICT ("dedupeKey") DO NOTHING`). */
export function trialEndingNotification(input: TrialEndingInput): TrialEndingRow {
  const date = formatDayMonthYear(input.trialEndsAt, zoneOrUtc(input.timeZone), input.locale);
  return {
    kind: "TRIAL_ENDING",
    dedupeKey: trialEndingDedupeKey(input.userRef, input.trialEndsAt),
    runAt: trialEndingRunAt(input.trialEndsAt),
    title: `Your trial ends on ${date}`,
    body: `On ${date} we charge ${formatTrialPrice(input.priceCents)} for ${PLAN_NAME} unless you cancel. Everything stays as it is until then.`,
    url: TRIAL_ENDING_URL,
    emailStatus: "PENDING",
    pushStatus: input.hasPushSubscription ? "PENDING" : "SKIPPED",
  };
}

/** What the dispatcher re-reads before sending. `null` = the account is gone. */
export interface TrialSendRow {
  trialStartedAt: Date | null;
  trialEndsAt: Date | null;
  cancelAtPeriodEnd: boolean;
  /** The current plan key and a scheduled change, to pick the price charged at the trial end (lifetime never trials). */
  planKey: "monthly" | "yearly" | "lifetime" | null;
  scheduledPlanKey?: string | null;
}

export type TrialSendDecision =
  | { send: true; priceCents: number; planKey: "monthly" | "yearly" }
  | { send: false; reason: "no_longer_trialing" | "account_gone" };

/**
 * §8.17 send-time check: skip (`SKIPPED`, `lastError = "no_longer_trialing"`) when the trial was cancelled or is over;
 * a switch to yearly during the trial still charges at the trial end, so the email goes with the yearly price.
 */
export function trialSendDecision(row: TrialSendRow | null, now: Date): TrialSendDecision {
  if (!row) return { send: false, reason: "account_gone" };
  const trialing =
    !!row.trialStartedAt &&
    !!row.trialEndsAt &&
    row.trialStartedAt.getTime() <= now.getTime() &&
    now.getTime() < row.trialEndsAt.getTime();
  if (!trialing || row.cancelAtPeriodEnd) return { send: false, reason: "no_longer_trialing" };
  const planKey = row.scheduledPlanKey === "yearly" || row.planKey === "yearly" ? "yearly" : "monthly";
  return { send: true, priceCents: TRIAL_PLAN_PRICES[planKey], planKey };
}

/**
 * Free-trial rules. Pure functions, no database or network access, so they can
 * be unit tested and imported from client or server code.
 *
 * The offer: 7 days free, card required at checkout, first charge on day 8.
 * Each person gets one trial. Anyone who has started a trial before, or who
 * has ever held a subscription, checks out without one.
 */

export const TRIAL_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

export interface TrialRecord {
  trialStartedAt: Date | null;
  trialEndsAt: Date | null;
  /** Any subscription ever attached to the user, trial or paid. */
  subscriptionId: string | null;
}

/**
 * True when the next checkout should include the free trial: the row never started a trial nor held a subscription
 * (Phase 0 rule) AND, when the caller asked the trial ledger (phase-04 plan 8.4.3), the ledger has no row for this
 * person's email or verified handles. `ledgerHit` defaults to false for callers that read only the row (the viewer's
 * `trial.eligible`); the checkout always asks the ledger before it offers a trial (decideTrial).
 */
export function isTrialEligible(record: TrialRecord, options: { ledgerHit?: boolean } = {}): boolean {
  return !record.trialStartedAt && !record.subscriptionId && !options.ledgerHit;
}

export type TrialDecision =
  | { trial: true; ledger: "miss" }
  | { trial: false; reason: "row" }
  | { trial: false; reason: "ledger"; kind: "email" | "handle" };

/**
 * The checkout's trial decision (plan 7.5.1 step 5, 8.4). The ledger is asked only when the row says eligible, so
 * returning members pay no extra statement. `probe` is the ledger check (trial-ledger.ts checkTrialLedger).
 */
export async function decideTrial(
  record: TrialRecord,
  probe: () => Promise<{ hit: boolean; kind: "email" | "handle" | null }>,
): Promise<TrialDecision> {
  if (!isTrialEligible(record)) return { trial: false, reason: "row" };
  const ledger = await probe();
  if (ledger.hit && ledger.kind) return { trial: false, reason: "ledger", kind: ledger.kind };
  return { trial: true, ledger: "miss" };
}

/** True while the user is inside their trial window. */
export function isInTrial(record: Pick<TrialRecord, "trialStartedAt" | "trialEndsAt">, now: Date = new Date()): boolean {
  return (
    !!record.trialStartedAt &&
    !!record.trialEndsAt &&
    record.trialStartedAt.getTime() <= now.getTime() &&
    now.getTime() < record.trialEndsAt.getTime()
  );
}

/** Whole days left in the trial, rounded up (so the last day reads "1 day left"). */
export function trialDaysLeft(trialEndsAt: Date | null, now: Date = new Date()): number {
  if (!trialEndsAt) return 0;
  const ms = trialEndsAt.getTime() - now.getTime();
  return ms <= 0 ? 0 : Math.ceil(ms / DAY_MS);
}

/**
 * The trial day shown on the membership strip ("DAY 3 OF 7"), P10 §8.2: `min(TRIAL_DAYS, floor(elapsed days) + 1)`.
 * Days are 24-hour periods from the start instant, not local calendar days, so a DST change inside the trial moves
 * neither the day number nor `trialDaysLeft`, and for a non-integer elapsed time `day + daysLeft = TRIAL_DAYS + 1`.
 * Null without a start; 1 before the start instant (clock skew).
 */
export function trialDayNumber(trialStartedAt: Date | null, now: Date = new Date()): number | null {
  if (!trialStartedAt) return null;
  const elapsed = now.getTime() - trialStartedAt.getTime();
  if (elapsed <= 0) return 1;
  return Math.min(TRIAL_DAYS, Math.floor(elapsed / DAY_MS) + 1);
}

/** Whether a subscription is still inside its free trial window. */
export function isSubscriptionInTrial(subscription: { trial: { start: Date; end: Date } | null }, now: Date = new Date()): boolean {
  const t = subscription.trial;
  return !!t && t.start.getTime() <= now.getTime() && now.getTime() < t.end.getTime();
}

export interface TrialSnapshot {
  trial: { start: Date; end: Date } | null;
  /** Our status; a subscription that never started (`failed`, `pending`) never records a trial. */
  status?: string;
  /** The start of the current period (after a charge: the charge time); absent on snapshots that do not carry it. */
  currentPeriodStart?: Date | null;
}

/**
 * Statuses of a subscription that never started: the first charge or the trial's card check failed (`failed`), or it
 * is still being set up (`pending`). Such a subscription used nothing: it records no trial and is not held on the users
 * row (shouldApplySnapshot), so the retry the decline screens promise still gets the free trial (FIX-2, review round 2:
 * a declined trial checkout burned the trial and the retry was charged at once).
 */
export const NEVER_STARTED_STATUSES: ReadonlySet<string> = new Set(["failed", "pending"]);

/**
 * Trial fields to write for an incoming subscription snapshot, or null when nothing should change. Only the first
 * trial is ever recorded; later snapshots never move the dates, which keeps "one trial per person" true even if the
 * provider redelivers or a second trial subscription slips through.
 */
export function trialFieldsFromSnapshot(
  current: Pick<TrialRecord, "trialStartedAt">,
  snapshot: TrialSnapshot,
): { trialStartedAt: Date; trialEndsAt: Date } | null {
  if (current.trialStartedAt) return null;
  if (snapshot.status !== undefined && NEVER_STARTED_STATUSES.has(snapshot.status)) return null;
  if (!snapshot.trial) return null;
  return { trialStartedAt: snapshot.trial.start, trialEndsAt: snapshot.trial.end };
}

/**
 * A period start this close to the trial start is the trial's own start (the provider stamps both at creation, the same
 * instant or a few milliseconds apart); a later one is a real charge (the launch test bills within a minute or two).
 */
export const EARLY_CHARGE_MIN_MS = 5_000;

/**
 * The trial ended early (phase-13 decision P13-D28): the provider charged the subscription the trial belongs to before
 * the stored `trialEndsAt` (the owner moved the first billing date to now, as the launch test does). A snapshot of that
 * same subscription whose last charge is after the trial start and before the stored end ends
 * the trial at that charge (the neutral snapshot's `currentPeriodStart`: a trialing subscription's period starts with
 * its trial, a charged one at the charge). It only ever shortens the recorded trial; it never extends, restarts or records one
 * (`trialFieldsFromSnapshot` stays the only writer of a new trial), so "one trial per person" holds.
 */
export function earlyTrialEndFromSnapshot(
  current: Pick<TrialRecord, "trialStartedAt" | "trialEndsAt"> & { subscriptionId?: string | null },
  snapshot: TrialSnapshot & { subscriptionId: string },
): { trialEndsAt: Date } | null {
  if (!current.trialStartedAt || !current.trialEndsAt) return null;
  if (!current.subscriptionId || current.subscriptionId !== snapshot.subscriptionId) return null;
  if (snapshot.status !== undefined && NEVER_STARTED_STATUSES.has(snapshot.status)) return null;
  const charged = snapshot.currentPeriodStart ?? null;
  if (!charged) return null;
  if (charged.getTime() < current.trialStartedAt.getTime() + EARLY_CHARGE_MIN_MS) return null;
  if (charged.getTime() >= current.trialEndsAt.getTime()) return null;
  return { trialEndsAt: charged };
}

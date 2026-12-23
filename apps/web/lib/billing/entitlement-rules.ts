/**
 * Pure entitlement rules. No database or network access, so this module can be
 * imported from anywhere and unit tested directly. The server-only wrapper in
 * `entitlement.ts` applies these rules to Prisma rows and the provider-neutral snapshots of lib/billing/providers.
 */
import type { BillingInterval, ProductCatalog, ProductKey, ResolvedPlan } from "./plans";
import { resolvePlanFromProductId } from "./plans";
import type { BillingStatus, SubscriptionSnapshot } from "./providers/types";
import { isInTrial, NEVER_STARTED_STATUSES, trialDaysLeft } from "./trial-rules";

/** Our subscription status vocabulary (provider-neutral; lib/billing/providers/types.ts). */
export type SubscriptionStatus = BillingStatus;
export type { SubscriptionSnapshot };

/** users."planInterval" of a lifetime purchase (status `active`, no period end: entitled forever). */
export const LIFETIME_INTERVAL = "lifetime";

/** The fields on a user row that decide access. */
export interface EntitlementRecord {
  plan: string | null;
  planInterval: string | null;
  subscriptionId: string | null;
  subscriptionStatus: string | null;
  subscriptionProductId: string | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  /** When the row's billing columns were last written (any source). Not an ordering key since M1. */
  subscriptionUpdatedAt: Date | null;
  /**
   * M1 (P1). Provider-side time of the snapshot last applied: the provider object's own modification time. Never `now()`. The compare-and-set key of `applySubscriptionSnapshot`.
   */
  subscriptionSourceAt?: Date | null;
  /**
   * M10 (P10, D6): a pause window. Access stops at `pausedFrom` (the end of the paid period) and returns at
   * `pausedUntil`; outside the window the columns change nothing. Optional so rows selected before M10 still type.
   */
  pausedFrom?: Date | null;
  pausedUntil?: Date | null;
}

/** The columns `isEntitled` reads. */
export type EntitlementCore = Pick<EntitlementRecord, "subscriptionStatus" | "cancelAtPeriodEnd" | "currentPeriodEnd">;

/** What a snapshot sets on the user row. Timestamps are added by the writer (`entitlement.ts`). */
export type SnapshotFields = Omit<EntitlementRecord, "subscriptionUpdatedAt" | "subscriptionSourceAt" | "pausedFrom" | "pausedUntil">;

/**
 * Statuses that keep access until the paid period runs out (the adapter caps a past-due period at its grace days).
 *
 * `cancelled` is deliberately not here: a period-end cancellation stays `active` (with cancelAtPeriodEnd) until the
 * period end, so a subscription that is already `cancelled` ended early (revoked, refunded, dunning exhausted) and
 * access is revoked now. `isEntitled` handles it explicitly. A lifetime purchase is `active` with no period end.
 */
export const GRACE_STATUSES: readonly SubscriptionStatus[] = [
  "on_hold",
  "past_due",
];

/** Statuses after which a subscription will never grant access again. */
export const TERMINAL_STATUSES: readonly SubscriptionStatus[] = [
  "cancelled",
  "expired",
  "failed",
];

/** True while `now` is inside the pause window `[pausedFrom, pausedUntil)` (P10 §8.1). */
export function isInPauseWindow(
  record: Pick<EntitlementRecord, "pausedFrom" | "pausedUntil">,
  now: Date = new Date(),
): boolean {
  const from = record.pausedFrom;
  const until = record.pausedUntil;
  if (!from || !until) return false;
  return from.getTime() <= now.getTime() && now.getTime() < until.getTime();
}

export function isEntitled(record: EntitlementCore & Partial<EntitlementRecord>, now: Date = new Date()): boolean {
  const status = record.subscriptionStatus as SubscriptionStatus | null;
  if (!status) return false;
  // A paused membership (P10 D6) keeps its status `active` while the next charge is deferred; the window itself is
  // what removes access.
  if (isInPauseWindow(record, now)) return false;
  if (status === "active") return true;
  if (status === "cancelled") {
    // A period-end cancellation stays `active` with cancelAtPeriodEnd; `cancelled` means access was revoked now
    // unless the cancel was scheduled.
    return (
      record.cancelAtPeriodEnd &&
      !!record.currentPeriodEnd &&
      record.currentPeriodEnd.getTime() > now.getTime()
    );
  }
  if (GRACE_STATUSES.includes(status)) {
    return !!record.currentPeriodEnd && record.currentPeriodEnd.getTime() > now.getTime();
  }
  return false;
}

/** The M10 billing columns a snapshot also writes (P10 §7.5). Absent keys are left as stored. */
export type P10SnapshotFields = {
  scheduledPlanKey?: string | null;
  scheduledChangeAt?: Date | null;
  pausedAt?: Date | null;
  pausedFrom?: null;
  pausedUntil?: null;
};

/**
 * P10 §7.5 `subscription.*`: the scheduled plan change (product → plan key; only monthly/yearly are switch targets),
 * the provider's paused-at, and the local pause window cleared once the provider renewed after it (period end >
 * pausedUntil) or the subscription ended. A snapshot whose `scheduledChange` / `pausedAt` is undefined leaves those
 * columns as stored.
 */
export function p10FieldsFromSnapshot(
  snapshot: SubscriptionSnapshot,
  catalog: ProductCatalog,
  current: Pick<EntitlementRecord, "pausedFrom" | "pausedUntil">,
): P10SnapshotFields {
  const out: P10SnapshotFields = {};
  if (snapshot.scheduledChange !== undefined) {
    const change = snapshot.scheduledChange;
    const key = change ? resolvePlanFromProductId(change.productId, catalog)?.planKey : null;
    const at = change ? change.effectiveAt : null;
    out.scheduledPlanKey = (key === "monthly" || key === "yearly") && at ? key : null;
    out.scheduledChangeAt = out.scheduledPlanKey ? at : null;
  }
  if (snapshot.pausedAt !== undefined) out.pausedAt = snapshot.pausedAt;
  if (current.pausedUntil) {
    const next = snapshot.currentPeriodEnd;
    const ended = TERMINAL_STATUSES.includes(snapshot.status);
    if (ended || (next && next.getTime() > current.pausedUntil.getTime())) {
      out.pausedFrom = null;
      out.pausedUntil = null;
    }
  }
  return out;
}



/**
 * The stored row's ordering key: the provider time of the snapshot last applied, falling back to
 * `subscriptionUpdatedAt` for rows written before M1 (plan §8.11).
 */
export function storedSourceTime(current: Pick<EntitlementRecord, "subscriptionUpdatedAt" | "subscriptionSourceAt">): Date | null {
  return current.subscriptionSourceAt ?? current.subscriptionUpdatedAt ?? null;
}

/**
 * Decides whether an incoming snapshot should overwrite what is stored.
 * Webhooks are not ordered, and a customer can hold more than one
 * subscription over time, so we keep whichever record grants the most access.
 *
 * `sourceAt` is the provider time of the snapshot (webhook timestamp), or null when the source has
 * none (an API read): a snapshot without a time is never treated as stale; the compare-and-set in
 * `entitlement.ts` still guards the write.
 */
export function shouldApplySnapshot(
  current: EntitlementRecord,
  snapshot: SubscriptionSnapshot,
  sourceAt: Date | null,
  now: Date = new Date(),
): boolean {
  // A subscription that never started (a declined first charge or trial card check, a mandate still pending) is not
  // the member's subscription: it never replaces what is stored and never lands on an empty row, so a declined
  // checkout leaves no subscriptionId behind ("ever held a subscription" would refuse the trial on the retry, and the
  // claims would say lapsed). The row's own subscription still follows its later events (FIX-2).
  if (NEVER_STARTED_STATUSES.has(snapshot.status) && current.subscriptionId !== snapshot.subscriptionId) return false;
  // Nothing stored yet: always apply.
  if (!current.subscriptionId) return true;

  const storedAt = storedSourceTime(current);

  // Same subscription: apply unless the snapshot is older than what we have.
  if (current.subscriptionId === snapshot.subscriptionId) {
    if (!sourceAt || !storedAt) return true;
    return sourceAt.getTime() >= storedAt.getTime();
  }

  // Different subscription. Prefer the one that grants access.
  const currentEntitled = isEntitled(current, now);
  const incoming = fieldsFromSnapshot(snapshot, {});
  const incomingEntitled = isEntitled(incoming, now);

  if (incomingEntitled && !currentEntitled) return true;
  if (!incomingEntitled && currentEntitled) return false;

  // Both entitled or both not: the newer subscription wins.
  const incomingCreated = snapshot.createdAt?.getTime() ?? 0;
  const currentAt = storedAt?.getTime() ?? 0;
  return incomingCreated >= currentAt || !currentEntitled;
}

/**
 * Converts a subscription snapshot into the user-row fields we persist. No timestamps: the writer sets
 * `subscriptionUpdatedAt` (write time) and `subscriptionSourceAt` (provider time, never `now()`).
 */
export function fieldsFromSnapshot(snapshot: SubscriptionSnapshot, catalog: ProductCatalog): SnapshotFields {
  const resolved: ResolvedPlan | null = resolvePlanFromProductId(snapshot.productId, catalog);
  const status = snapshot.status;
  const cancelAtPeriodEnd = snapshot.cancelAtPeriodEnd;
  const grantsPlan =
    status === "active" ||
    GRACE_STATUSES.includes(status) ||
    (status === "cancelled" && cancelAtPeriodEnd);

  return {
    plan: grantsPlan ? "player" : null,
    planInterval: resolved?.interval ?? snapshot.interval ?? "month",
    subscriptionId: snapshot.subscriptionId,
    subscriptionStatus: status,
    subscriptionProductId: snapshot.productId,
    currentPeriodEnd: snapshot.currentPeriodEnd,
    cancelAtPeriodEnd,
  };
}

/** Provider time of a snapshot (the provider object's own modification time), or null. */
export function providerTimeOf(snapshot: Pick<SubscriptionSnapshot, "providerTime">): Date | null {
  return snapshot.providerTime ?? null;
}

/**
 * Orders a customer's subscriptions so the first one is the one that should
 * represent their access: active first, then grace-period, then newest.
 */
export function pickPrimarySubscription<T extends SubscriptionSnapshot>(
  subscriptions: readonly T[],
  now: Date = new Date(),
): T | null {
  if (subscriptions.length === 0) return null;
  const score = (sub: T): number => {
    const record = fieldsFromSnapshot(sub, {});
    if (sub.status === "active") return 3;
    if (isEntitled(record, now)) return 2;
    if (sub.status === "on_hold" || sub.status === "past_due") return 1;
    return 0;
  };
  return [...subscriptions].sort((a, b) => {
    const diff = score(b) - score(a);
    if (diff !== 0) return diff;
    return (b.createdAt?.getTime() ?? 0) - (a.createdAt?.getTime() ?? 0);
  })[0]!;
}

/** Client-facing summary. Safe to send to the browser. */
export interface EntitlementSummary {
  entitled: boolean;
  plan: "player" | null;
  planKey: ProductKey | null;
  interval: BillingInterval | null;
  priceCents: number | null;
  status: SubscriptionStatus | null;
  subscriptionId: string | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  /** Free-trial state. `used` stays true forever once a trial has started. */
  trial: {
    active: boolean;
    used: boolean;
    endsAt: string | null;
    daysLeft: number;
  };
  /** P10 (D6): present (true) only inside a pause window `[pausedFrom, pausedUntil)`; absent otherwise. */
  paused?: true;
}

/** Optional trial columns, present when the caller selected them. */
export interface TrialColumns {
  trialStartedAt?: Date | null;
  trialEndsAt?: Date | null;
}

export function summarizeEntitlement(
  record: EntitlementRecord & TrialColumns,
  catalog: ProductCatalog,
  now: Date = new Date(),
): EntitlementSummary {
  const entitled = isEntitled(record, now);
  const trialRecord = {
    trialStartedAt: record.trialStartedAt ?? null,
    trialEndsAt: record.trialEndsAt ?? null,
  };
  const trialActive = entitled && isInTrial(trialRecord, now);
  const resolved = resolvePlanFromProductId(record.subscriptionProductId, catalog);
  const interval =
    (resolved ? resolved.interval : undefined) ??
    (record.planInterval === "year" || record.planInterval === "month"
      ? (record.planInterval as BillingInterval)
      : null);
  return {
    entitled,
    plan: entitled ? "player" : null,
    planKey: resolved?.planKey ?? null,
    interval,
    priceCents: resolved?.priceCents ?? null,
    status: (record.subscriptionStatus as SubscriptionStatus | null) ?? null,
    subscriptionId: record.subscriptionId,
    currentPeriodEnd: record.currentPeriodEnd ? record.currentPeriodEnd.toISOString() : null,
    cancelAtPeriodEnd: record.cancelAtPeriodEnd,
    trial: {
      active: trialActive,
      used: !!trialRecord.trialStartedAt,
      endsAt: trialRecord.trialEndsAt ? trialRecord.trialEndsAt.toISOString() : null,
      daysLeft: trialActive ? trialDaysLeft(trialRecord.trialEndsAt, now) : 0,
    },
    ...(isInPauseWindow(record, now) ? { paused: true as const } : {}),
  };
}

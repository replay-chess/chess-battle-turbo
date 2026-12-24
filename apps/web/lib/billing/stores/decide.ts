// Which purchase the member's one membership row shows, when a member may hold several: our web billing and any number of
// store purchases. Pure (decide.test.ts): a function of the row and the member's recorded purchases, so running it again
// after any change always ends in the same place, whatever order the changes arrived in.
//
//   1. a lifetime purchase that gives access (the web's own first);
//   2. a web membership that gives access: a store purchase beside it is recorded and flagged, never applied (the member
//      pays for two things; support and the app say so; it takes over by itself when the web one ends);
//   3. a store subscription that gives access: the one the row already shows, else the one that lasts longest;
//   4. otherwise the row keeps showing what it showed, as ended.
import { isEntitled, LIFETIME_INTERVAL } from "../entitlement-rules";
import type { SubscriptionSnapshot } from "../providers/types";
import { NEVER_STARTED_STATUSES } from "../trial-rules";
import { purchaseEntitled, type StoredPurchase } from "./facts";
import { isStoreId, storeOf, storeProductId, storeSubscriptionId } from "./ids";

export type MemberPurchase = StoredPurchase & { id: string };

/** The columns of the users row the decision reads. */
export type HolderRow = {
  planInterval: string | null;
  subscriptionId: string | null;
  subscriptionStatus: string | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  pausedFrom?: Date | null;
  pausedUntil?: Date | null;
};

export type HolderDecision =
  /** The row stays as it is. `beside`: live store purchases the web membership outranks. */
  | { kind: "keep"; beside: MemberPurchase[] }
  /** The row shows this purchase. `replacesWeb`: a web subscription that would go on charging and must be ended. */
  | { kind: "hold"; purchase: MemberPurchase; replacesWeb: string | null; beside: MemberPurchase[] }
  /** The row shows a store purchase that is no longer this member's (its buyer moved it to another account). */
  | { kind: "release" };

/** Web statuses that can still charge the member. */
const WEB_CAN_CHARGE: ReadonlySet<string> = new Set(["active", "past_due", "on_hold", "paused"]);

export const subscriptionIdOf = (p: Pick<StoredPurchase, "store" | "purchaseKey">): string => {
  if (!isStoreId(p.store)) throw new Error("store purchase of an unknown store");
  return storeSubscriptionId(p.store, p.purchaseKey);
};

const isLifetime = (p: MemberPurchase) => p.planKey === "lifetime";
const endOf = (p: MemberPurchase) => (p.currentPeriodEnd ? p.currentPeriodEnd.getTime() : Number.POSITIVE_INFINITY);

export function decideHolder(row: HolderRow, purchases: readonly MemberPurchase[], now: Date): HolderDecision {
  const mine = purchases.filter((p) => !NEVER_STARTED_STATUSES.has(p.status));
  const shown = mine.find((p) => subscriptionIdOf(p) === row.subscriptionId) ?? null;
  const live = mine
    .filter((p) => purchaseEntitled(p, now))
    .sort((a, b) => Number(isLifetime(b)) - Number(isLifetime(a)) || Number(b === shown) - Number(a === shown) || endOf(b) - endOf(a) || (a.purchaseKey < b.purchaseKey ? -1 : 1));
  const best = live[0] ?? null;

  const store = storeOf(row.subscriptionId);
  if (row.subscriptionId && !store) {
    const webLive = isEntitled(row, now);
    const webLifetime = row.planInterval === LIFETIME_INTERVAL;
    if (!best || (webLive && (webLifetime || !isLifetime(best)))) return { kind: "keep", beside: best ? live : [] };
    const canCharge = !webLifetime && WEB_CAN_CHARGE.has(row.subscriptionStatus ?? "") && !row.cancelAtPeriodEnd;
    return { kind: "hold", purchase: best, replacesWeb: canCharge ? row.subscriptionId : null, beside: live.slice(1) };
  }
  if (best) return { kind: "hold", purchase: best, replacesWeb: null, beside: live.slice(1) };
  if (shown) return { kind: "hold", purchase: shown, replacesWeb: null, beside: [] };
  if (store) return { kind: "release" };
  const latest = [...mine].sort((a, b) => b.sourceAt.getTime() - a.sourceAt.getTime())[0];
  return latest ? { kind: "hold", purchase: latest, replacesWeb: null, beside: [] } : { kind: "keep", beside: [] };
}

/**
 * A store purchase as the neutral snapshot the entitlement rules already know, so the users row is written by the same
 * field rules as a web subscription (entitlement-rules fieldsFromSnapshot, p10FieldsFromSnapshot; trial-rules).
 */
export function snapshotOfPurchase(p: StoredPurchase): SubscriptionSnapshot {
  if (!isStoreId(p.store)) throw new Error("store purchase of an unknown store");
  const plan = p.planKey === "yearly" || p.planKey === "lifetime" ? p.planKey : "monthly";
  const ended = p.status === "expired" || p.status === "cancelled";
  return {
    subscriptionId: subscriptionIdOf(p),
    customerId: "",
    customerRef: null,
    customerEmail: null,
    productId: storeProductId(p.store, plan),
    status: p.status as SubscriptionSnapshot["status"],
    providerStatus: p.rawStatus.slice(0, 32),
    currentPeriodEnd: p.currentPeriodEnd,
    currentPeriodStart: p.periodStartAt,
    cancelAtPeriodEnd: p.cancelAtPeriodEnd,
    createdAt: p.purchasedAt,
    endedAt: ended ? p.currentPeriodEnd : null,
    interval: plan === "lifetime" ? null : plan === "yearly" ? "year" : "month",
    trial: p.trialStartedAt && p.trialEndsAt ? { start: p.trialStartedAt, end: p.trialEndsAt } : null,
    scheduledChange:
      p.scheduledPlanKey && p.scheduledChangeAt
        ? { productId: storeProductId(p.store, p.scheduledPlanKey === "yearly" ? "yearly" : "monthly"), effectiveAt: p.scheduledChangeAt }
        : null,
    pausedAt: p.pausedAt,
    providerTime: p.sourceAt,
    metadata: {},
  };
}

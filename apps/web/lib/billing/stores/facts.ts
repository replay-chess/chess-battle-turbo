// What a store said about one purchase, in our words, and the rules that turn many such statements into one record.
// Pure: no database, clock or network (facts.test.ts walks every rule). docs/runbooks/store-billing.md "How it works".
//
// Statements arrive in any order and more than once (webhooks retry, the app re-sends what it was not told about, an old
// signed transaction can be replayed for ever). The order is (period, time): a later billing period always wins; inside
// one period the store's own signed time (Apple) or our read time (Google) decides; an older statement changes nothing.
import { createHmac } from "node:crypto";
import type { StoreId, ViewPlanKey } from "@repo/contracts/http/billing.plain";
import { isEntitled } from "../entitlement-rules";
import type { BillingStatus } from "../providers/types";
import type { StoreEnvironment } from "./config";

export type StoreFacts = {
  store: StoreId;
  /** Apple: originalTransactionId; Google: sha256hex(purchaseToken). */
  purchaseKey: string;
  productId: string;
  planKey: ViewPlanKey;
  environment: StoreEnvironment;
  /** The account id the app gave the store, lower case; null when the purchase carries none. */
  accountToken: string | null;
  status: BillingStatus;
  rawStatus: string;
  purchasedAt: Date;
  periodStartAt: Date;
  /** Access-until (the grace end while in grace); null for lifetime. */
  currentPeriodEnd: Date | null;
  /** Undefined: the statement does not say (a bare signed transaction). */
  cancelAtPeriodEnd?: boolean;
  scheduled?: { planKey: ViewPlanKey; at: Date } | null;
  trial?: { start: Date; end: Date };
  pausedAt?: Date | null;
  transactionId: string | null;
  /** The transaction this statement says was refunded or revoked. */
  revokedTransactionId?: string | null;
  sourceAt: Date;
  /**
   * True when the store described the whole purchase (a notification with its status, an API read). A bare signed
   * transaction knows only its own period: it can start one, or report its own refund, and nothing else.
   */
  complete: boolean;
};

/** The columns of store_purchases the rules read and write. */
export type StoredPurchase = {
  store: string;
  purchaseKey: string;
  productId: string;
  planKey: string;
  environment: string;
  accountToken: string | null;
  status: string;
  rawStatus: string;
  purchasedAt: Date;
  periodStartAt: Date;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  scheduledPlanKey: string | null;
  scheduledChangeAt: Date | null;
  trialStartedAt: Date | null;
  trialEndsAt: Date | null;
  pausedAt: Date | null;
  latestTransactionId: string | null;
  revokedTransactionId: string | null;
  sourceAt: Date;
};

const RAW_STATUS_MAX = 64;

/** The record a statement makes on its own. */
export function purchaseFromFacts(f: StoreFacts): StoredPurchase {
  return {
    store: f.store,
    purchaseKey: f.purchaseKey,
    productId: f.productId,
    planKey: f.planKey,
    environment: f.environment,
    accountToken: f.accountToken,
    status: f.status,
    rawStatus: f.rawStatus.slice(0, RAW_STATUS_MAX),
    purchasedAt: f.purchasedAt,
    periodStartAt: f.periodStartAt,
    currentPeriodEnd: f.currentPeriodEnd,
    cancelAtPeriodEnd: f.cancelAtPeriodEnd ?? false,
    scheduledPlanKey: f.scheduled?.planKey ?? null,
    scheduledChangeAt: f.scheduled?.at ?? null,
    trialStartedAt: f.trial?.start ?? null,
    trialEndsAt: f.trial?.end ?? null,
    pausedAt: f.pausedAt ?? null,
    latestTransactionId: f.transactionId,
    revokedTransactionId: f.revokedTransactionId ?? null,
    sourceAt: f.sourceAt,
  };
}

/**
 * `stored` after `facts`, or null when the statement changes nothing (older, or it adds nothing). A purchase keeps its
 * first trial and its first purchase date; the account id is the one of the latest period (a lapsed subscription bought
 * again from another ReplayChess account carries that account's id).
 */
export function mergePurchase(stored: StoredPurchase, facts: StoreFacts): StoredPurchase | null {
  const period = facts.periodStartAt.getTime() - stored.periodStartAt.getTime();
  if (period < 0) return null;
  const revokes = facts.status === "cancelled";
  if (period === 0) {
    if (facts.sourceAt.getTime() < stored.sourceAt.getTime()) return null;
    // A bare transaction of a period we know can only add that it was refunded.
    if (!facts.complete && !revokes) return null;
  }
  // A refund the store does not repeat in later reads (Google keeps answering "purchased" for a refunded order) stays:
  // the same transaction never grants again. Apple's payloads carry the revocation themselves, and its reversal.
  if (facts.store === "google_play" && stored.revokedTransactionId !== null && facts.transactionId === stored.revokedTransactionId && !revokes) return null;
  const next = purchaseFromFacts(facts);
  return {
    ...next,
    accountToken: facts.accountToken ?? stored.accountToken,
    purchasedAt: stored.purchasedAt.getTime() < next.purchasedAt.getTime() ? stored.purchasedAt : next.purchasedAt,
    trialStartedAt: stored.trialStartedAt ?? next.trialStartedAt,
    trialEndsAt: stored.trialStartedAt ? stored.trialEndsAt : next.trialEndsAt,
    cancelAtPeriodEnd: facts.cancelAtPeriodEnd ?? (period === 0 ? stored.cancelAtPeriodEnd && !revokes : false),
    scheduledPlanKey: facts.scheduled === undefined ? (period === 0 && !revokes ? stored.scheduledPlanKey : null) : next.scheduledPlanKey,
    scheduledChangeAt: facts.scheduled === undefined ? (period === 0 && !revokes ? stored.scheduledChangeAt : null) : next.scheduledChangeAt,
  };
}

/** Does this purchase give access at `now`? The same rule as every other membership (entitlement-rules isEntitled). */
export function purchaseEntitled(p: Pick<StoredPurchase, "status" | "currentPeriodEnd" | "cancelAtPeriodEnd">, now: Date): boolean {
  return isEntitled({ subscriptionStatus: p.status, currentPeriodEnd: p.currentPeriodEnd, cancelAtPeriodEnd: p.cancelAtPeriodEnd }, now);
}

/**
 * The member's stable id for the stores (`/api/me` user.storeToken): StoreKit's appAccountToken and Play's
 * obfuscatedAccountId. A keyed hash of the member's reference shaped as a UUID (version 8), so it needs no column, is the
 * same on every device, and nobody can work out another member's from their public reference.
 */
export function storeTokenOf(userRef: string, pepper: string): string {
  const b = createHmac("sha256", pepper).update(`store-account-token\n${userRef}`).digest().subarray(0, 16);
  b[6] = (b[6]! & 0x0f) | 0x80;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = b.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

// Google Play's words → StoreFacts. Pure (google.test.ts). A purchase is only ever described by the Play Developer API
// (the app posts a token, a notification names one): every read is the whole truth at the moment it was made, so the
// facts are always complete and are ordered by when the read started.
import { createHash } from "node:crypto";
import { z } from "zod";
import type { ViewPlanKey } from "@repo/contracts/http/billing.plain";
import { playPlanOf, type GooglePlayConfig } from "../config";
import { PurchaseRefusedError } from "../errors";
import type { StoreFacts } from "../facts";

const time = z.string().refine((v) => Number.isFinite(Date.parse(v)));
const accountIds = z.object({ obfuscatedExternalAccountId: z.string().max(64).optional() });

/** purchases.subscriptionsv2.get (the fields we use; the rest is ignored). */
export const PlaySubscriptionPurchase = z.object({
  subscriptionState: z.string(),
  startTime: time.optional(),
  lineItems: z
    .array(
      z.object({
        productId: z.string(),
        expiryTime: time.optional(),
        latestSuccessfulOrderId: z.string().optional(),
        autoRenewingPlan: z.object({ autoRenewEnabled: z.boolean().optional() }).optional(),
        offerDetails: z.object({ basePlanId: z.string().optional(), offerId: z.string().optional() }).optional(),
        offerPhase: z.object({ freeTrial: z.unknown().optional() }).optional(),
        deferredItemReplacement: z.object({ productId: z.string().optional(), basePlanId: z.string().optional() }).optional(),
      }),
    )
    .default([]),
  latestOrderId: z.string().optional(),
  linkedPurchaseToken: z.string().max(4000).optional(),
  pausedStateContext: z.object({ autoResumeTime: time.optional() }).optional(),
  testPurchase: z.object({}).optional(),
  acknowledgementState: z.string().optional(),
  externalAccountIdentifiers: accountIds.optional(),
  // A subscription bought again from Play itself after it ended: the ids of the ended one.
  outOfAppPurchaseContext: z.object({ expiredExternalAccountIdentifiers: accountIds.optional(), expiredPurchaseToken: z.string().max(4000).optional() }).optional(),
});
export type PlaySubscriptionPurchase = z.infer<typeof PlaySubscriptionPurchase>;

/** purchases.products.get. */
export const PlayProductPurchase = z.object({
  purchaseState: z.number().optional(),
  purchaseTimeMillis: z.string().regex(/^\d{1,16}$/),
  orderId: z.string().optional(),
  purchaseType: z.number().optional(),
  acknowledgementState: z.number().optional(),
  obfuscatedExternalAccountId: z.string().max(64).optional(),
});
export type PlayProductPurchase = z.infer<typeof PlayProductPurchase>;

/** store_purchases."purchaseKey" of a purchase token. */
export const playPurchaseKey = (purchaseToken: string): string => createHash("sha256").update(purchaseToken).digest("hex");

export type PlayRead = {
  /** null: the payment is not done yet (cash, a slow card, a parent's approval) or was given up. Nothing to record. */
  facts: StoreFacts | null;
  acknowledged: boolean;
  /** The purchase this one replaced (an upgrade, a downgrade, bought again): it no longer gives access. */
  linkedToken: string | null;
};

type MapConfig = Pick<GooglePlayConfig, "products">;

const lower = (v: string | undefined) => (v ? v.toLowerCase() : null);

export function playSubscriptionFacts(config: MapConfig, purchaseToken: string, sub: PlaySubscriptionPurchase, readAt: Date): PlayRead {
  const state = sub.subscriptionState.replace(/^SUBSCRIPTION_STATE_/, "").toLowerCase();
  const acknowledged = sub.acknowledgementState === "ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED";
  const linkedToken = sub.linkedPurchaseToken ?? sub.outOfAppPurchaseContext?.expiredPurchaseToken ?? null;
  if (state === "pending" || state === "pending_purchase_canceled") return { facts: null, acknowledged, linkedToken };

  // The item that gives access longest, of the plans we sell.
  const items = sub.lineItems
    .map((item) => ({ item, planKey: playPlanOf(config, item.productId, item.offerDetails?.basePlanId ?? null) }))
    .filter((i): i is { item: (typeof sub.lineItems)[number]; planKey: ViewPlanKey } => i.planKey !== null && i.planKey !== "lifetime")
    .sort((a, b) => Date.parse(b.item.expiryTime ?? "1970-01-01") - Date.parse(a.item.expiryTime ?? "1970-01-01"));
  const best = items[0];
  if (!best) throw new PurchaseRefusedError("purchase_product_unknown");
  if (!best.item.expiryTime || !sub.startTime) throw new PurchaseRefusedError("purchase_invalid");
  const { item, planKey } = best;
  const start = new Date(sub.startTime);
  const end = new Date(item.expiryTime!);
  const running = end.getTime() > readAt.getTime();
  const resume = sub.pausedStateContext?.autoResumeTime;
  const later = item.deferredItemReplacement?.productId;
  const nextPlan = later ? playPlanOf(config, later, item.deferredItemReplacement?.basePlanId ?? null) : null;

  const base = {
    store: "google_play" as const,
    purchaseKey: playPurchaseKey(purchaseToken),
    productId: item.productId,
    planKey,
    environment: sub.testPurchase ? ("sandbox" as const) : ("production" as const),
    accountToken: lower(sub.externalAccountIdentifiers?.obfuscatedExternalAccountId ?? sub.outOfAppPurchaseContext?.expiredExternalAccountIdentifiers?.obfuscatedExternalAccountId),
    rawStatus: state,
    purchasedAt: start,
    periodStartAt: start,
    currentPeriodEnd: end,
    cancelAtPeriodEnd: false,
    scheduled: nextPlan && nextPlan !== "lifetime" && nextPlan !== planKey ? { planKey: nextPlan, at: end } : null,
    pausedAt: null,
    transactionId: item.latestSuccessfulOrderId ?? sub.latestOrderId ?? null,
    sourceAt: readAt,
    complete: true,
    ...(item.offerPhase && "freeTrial" in item.offerPhase && item.offerPhase.freeTrial !== undefined ? { trial: { start, end } } : {}),
  };
  const facts = ((): StoreFacts => {
    switch (state) {
      case "active":
        return { ...base, status: "active", cancelAtPeriodEnd: item.autoRenewingPlan?.autoRenewEnabled === false };
      case "canceled":
        // Renewal is off; it was paid until its end.
        return running ? { ...base, status: "active", cancelAtPeriodEnd: true, scheduled: null } : { ...base, status: "expired", scheduled: null };
      case "in_grace_period":
        // Google moves the end to the grace period's own.
        return { ...base, status: "past_due" };
      case "on_hold":
        return { ...base, status: "on_hold", currentPeriodEnd: running ? readAt : end };
      case "paused":
        return { ...base, status: "paused", pausedAt: running ? readAt : end, currentPeriodEnd: resume ? new Date(resume) : end };
      case "expired":
        return { ...base, status: "expired", scheduled: null, currentPeriodEnd: running ? readAt : end };
      default:
        throw new PurchaseRefusedError("purchase_invalid");
    }
  })();
  return { facts, acknowledged, linkedToken };
}

export function playProductFacts(config: MapConfig, productId: string, purchaseToken: string, p: PlayProductPurchase, readAt: Date): PlayRead {
  if (playPlanOf(config, productId, null) !== "lifetime") throw new PurchaseRefusedError("purchase_product_unknown");
  const acknowledged = p.acknowledgementState === 1;
  if (p.purchaseState === 2) return { facts: null, acknowledged, linkedToken: null };
  const bought = new Date(Number(p.purchaseTimeMillis));
  const base = {
    store: "google_play" as const,
    purchaseKey: playPurchaseKey(purchaseToken),
    productId,
    planKey: "lifetime" as const,
    environment: p.purchaseType === 0 ? ("sandbox" as const) : ("production" as const),
    accountToken: lower(p.obfuscatedExternalAccountId),
    purchasedAt: bought,
    periodStartAt: bought,
    cancelAtPeriodEnd: false,
    scheduled: null,
    transactionId: p.orderId ?? null,
    sourceAt: readAt,
    complete: true,
  };
  const facts: StoreFacts =
    p.purchaseState === 1
      ? { ...base, status: "cancelled", rawStatus: "canceled", currentPeriodEnd: readAt, revokedTransactionId: p.orderId ?? null }
      : { ...base, status: "active", rawStatus: "purchased", currentPeriodEnd: null };
  return { facts, acknowledged, linkedToken: null };
}

/**
 * The same facts with their order refunded in full (a voided-purchase notification): access ends now, although the
 * store may go on answering "purchased". `null`: the refund was of an earlier order, and changes nothing today.
 */
export function voidedFacts(facts: StoreFacts, orderId: string, at: Date): StoreFacts | null {
  if (facts.transactionId !== orderId) return null;
  return { ...facts, status: "cancelled", rawStatus: "voided", currentPeriodEnd: at, cancelAtPeriodEnd: false, scheduled: null, revokedTransactionId: orderId };
}

// ── Real-time developer notifications ────────────────────────────────────────────────────────────────────────────────
const Push = z.object({ message: z.object({ data: z.string().max(60_000), messageId: z.string().min(1).max(100) }) });
const Developer = z.object({
  packageName: z.string(),
  eventTimeMillis: z.coerce.number().int().positive(),
  subscriptionNotification: z.object({ notificationType: z.number(), purchaseToken: z.string().min(1).max(4000) }).optional(),
  oneTimeProductNotification: z.object({ notificationType: z.number(), purchaseToken: z.string().min(1).max(4000), sku: z.string() }).optional(),
  voidedPurchaseNotification: z.object({ purchaseToken: z.string().min(1).max(4000), orderId: z.string(), productType: z.number(), refundType: z.number().optional() }).optional(),
  testNotification: z.object({}).optional(),
});

export type PlayNotification = { messageId: string; packageName: string; eventTime: Date; type: string } & (
  | { kind: "subscription"; purchaseToken: string }
  | { kind: "product"; purchaseToken: string; productId: string }
  | { kind: "voided"; purchaseToken: string; orderId: string; product: "subscription" | "lifetime"; full: boolean }
  | { kind: "other" }
);

/** The Pub/Sub push body, or null when it is not one. */
export function readPlayPush(rawBody: string): PlayNotification | null {
  let body: ReturnType<typeof Push.parse>;
  let n: ReturnType<typeof Developer.parse>;
  try {
    body = Push.parse(JSON.parse(rawBody));
    n = Developer.parse(JSON.parse(Buffer.from(body.message.data, "base64").toString("utf8")));
  } catch {
    return null;
  }
  const head = { messageId: body.message.messageId, packageName: n.packageName, eventTime: new Date(n.eventTimeMillis) };
  if (n.subscriptionNotification) {
    return { ...head, kind: "subscription", type: `subscription.${n.subscriptionNotification.notificationType}`, purchaseToken: n.subscriptionNotification.purchaseToken };
  }
  if (n.oneTimeProductNotification) {
    const { purchaseToken, sku, notificationType } = n.oneTimeProductNotification;
    return { ...head, kind: "product", type: `product.${notificationType}`, purchaseToken, productId: sku };
  }
  if (n.voidedPurchaseNotification) {
    const v = n.voidedPurchaseNotification;
    // refundType 2 is part of a multi-quantity order; we sell one of each. Absent in older messages: a full refund.
    return { ...head, kind: "voided", type: "voided", purchaseToken: v.purchaseToken, orderId: v.orderId, product: v.productType === 2 ? "lifetime" : "subscription", full: (v.refundType ?? 1) === 1 };
  }
  return { ...head, kind: "other", type: n.testNotification ? "test" : "other" };
}

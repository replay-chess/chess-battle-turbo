// The App Store's words → StoreFacts. Pure (map.test.ts, over the payload shapes Apple publishes). The payloads were
// verified by ./jws.ts; here they are checked for shape and for being about OUR app and one of OUR products. Unknown
// fields are ignored: Apple adds some every year.
import { z } from "zod";
import type { AppStoreConfig, StoreEnvironment } from "../config";
import { PurchaseRefusedError } from "../errors";
import type { StoreFacts } from "../facts";

const ms = z.number().int().positive().max(8_640_000_000_000);
const id = z.string().regex(/^[0-9]{1,40}$/);

export const AppleTransaction = z.object({
  transactionId: id,
  originalTransactionId: id,
  bundleId: z.string(),
  productId: z.string().min(1).max(200),
  type: z.string(),
  purchaseDate: ms,
  originalPurchaseDate: ms,
  expiresDate: ms.optional(),
  signedDate: ms,
  environment: z.string(),
  appAccountToken: z.uuid().optional(),
  revocationDate: ms.optional(),
  isUpgraded: z.boolean().optional(),
  offerType: z.number().optional(),
  offerDiscountType: z.string().optional(),
  price: z.number().optional(),
});
export type AppleTransaction = z.infer<typeof AppleTransaction>;

export const AppleRenewal = z.object({
  originalTransactionId: id,
  autoRenewProductId: z.string().optional(),
  autoRenewStatus: z.number(),
  gracePeriodExpiresDate: ms.optional(),
  signedDate: ms,
});
export type AppleRenewal = z.infer<typeof AppleRenewal>;

export const AppleNotification = z.object({
  notificationType: z.string().min(1).max(64),
  subtype: z.string().max(64).optional(),
  notificationUUID: z.string().min(8).max(100),
  version: z.string().optional(),
  signedDate: ms,
  data: z
    .object({
      environment: z.string(),
      appAppleId: z.number().optional(),
      bundleId: z.string(),
      signedTransactionInfo: z.string().optional(),
      signedRenewalInfo: z.string().optional(),
      status: z.number().optional(),
    })
    .optional(),
});
export type AppleNotification = z.infer<typeof AppleNotification>;

const AUTO_RENEWABLE = "Auto-Renewable Subscription";
const NON_CONSUMABLE = "Non-Consumable";

/** Subscription status numbers of the App Store Server API and the notifications. */
export const APPLE_STATUS = { active: 1, expired: 2, billingRetry: 3, gracePeriod: 4, revoked: 5 } as const;

/** Parses with `schema`, or refuses the purchase (a verified payload of a shape we do not know). */
export function readApple<T>(schema: z.ZodType<T>, payload: unknown): T {
  const out = schema.safeParse(payload);
  if (!out.success) throw new PurchaseRefusedError("purchase_invalid");
  return out.data;
}

/** "Xcode" and "LocalTesting" purchases are signed by the developer's own machine and are never ours to take. */
export function appleEnvironment(value: string): StoreEnvironment {
  if (value === "Production") return "production";
  if (value === "Sandbox") return "sandbox";
  throw new PurchaseRefusedError("purchase_wrong_environment");
}

type MapConfig = Pick<AppStoreConfig, "bundleId" | "products">;

/**
 * One transaction, with the subscription's status and renewal terms when Apple sent them (a notification, the server
 * API). A transaction on its own (what the app posts) is only sure about its own period; for a lifetime purchase it is
 * the whole story, because nothing else about it can change.
 */
export function appleFacts(config: MapConfig, tx: AppleTransaction, now: Date, known: { status?: number; renewal?: AppleRenewal } = {}): StoreFacts {
  if (tx.bundleId !== config.bundleId) throw new PurchaseRefusedError("purchase_invalid");
  const planKey = config.products.get(tx.productId);
  if (!planKey || tx.type !== (planKey === "lifetime" ? NON_CONSUMABLE : AUTO_RENEWABLE)) throw new PurchaseRefusedError("purchase_product_unknown");
  const { renewal } = known;
  if (renewal && renewal.originalTransactionId !== tx.originalTransactionId) throw new PurchaseRefusedError("purchase_invalid");
  const expires = tx.expiresDate === undefined ? null : new Date(tx.expiresDate);
  if (planKey !== "lifetime" && !expires) throw new PurchaseRefusedError("purchase_invalid");

  const base = {
    store: "app_store" as const,
    purchaseKey: tx.originalTransactionId,
    productId: tx.productId,
    planKey,
    environment: appleEnvironment(tx.environment),
    accountToken: tx.appAccountToken?.toLowerCase() ?? null,
    purchasedAt: new Date(tx.originalPurchaseDate),
    periodStartAt: new Date(tx.purchaseDate),
    transactionId: tx.transactionId,
    // When Apple wrote these facts down, not when it sent them: a retried notification is signed anew.
    sourceAt: new Date(Math.max(tx.signedDate, renewal?.signedDate ?? 0)),
    ...(tx.offerType === 1 && (tx.offerDiscountType === "FREE_TRIAL" || tx.price === 0) && expires
      ? { trial: { start: new Date(tx.purchaseDate), end: expires } }
      : {}),
  };

  // Refunded by Apple, or taken back by the buyer's family organizer: access stops at once, whatever the period says.
  if (tx.revocationDate !== undefined) {
    return {
      ...base,
      status: "cancelled",
      rawStatus: "revoked",
      currentPeriodEnd: new Date(tx.revocationDate),
      cancelAtPeriodEnd: false,
      scheduled: null,
      revokedTransactionId: tx.transactionId,
      complete: known.status === APPLE_STATUS.revoked,
    };
  }
  if (planKey === "lifetime") {
    return { ...base, status: "active", rawStatus: "purchased", currentPeriodEnd: null, cancelAtPeriodEnd: false, scheduled: null, complete: true };
  }
  const end = expires!;
  if (known.status === undefined) {
    // An upgraded transaction was replaced by another one the moment it was signed.
    const live = end.getTime() > now.getTime() && !tx.isUpgraded;
    return { ...base, status: live ? "active" : "expired", rawStatus: tx.isUpgraded ? "upgraded" : live ? "active" : "expired", currentPeriodEnd: end, complete: false };
  }

  const nextPlan = renewal?.autoRenewStatus === 1 && renewal.autoRenewProductId && renewal.autoRenewProductId !== tx.productId ? config.products.get(renewal.autoRenewProductId) : undefined;
  const terms = {
    cancelAtPeriodEnd: renewal?.autoRenewStatus === 0,
    scheduled: nextPlan && nextPlan !== "lifetime" ? { planKey: nextPlan, at: end } : null,
    complete: true,
  };
  switch (known.status) {
    case APPLE_STATUS.active:
      return { ...base, ...terms, status: "active", rawStatus: "active", currentPeriodEnd: end };
    case APPLE_STATUS.gracePeriod:
      return { ...base, ...terms, status: "past_due", rawStatus: "grace_period", currentPeriodEnd: renewal?.gracePeriodExpiresDate ? new Date(renewal.gracePeriodExpiresDate) : end };
    case APPLE_STATUS.billingRetry:
      // Apple keeps trying to charge for up to 60 days; without a grace period there is no access meanwhile.
      return { ...base, ...terms, status: "past_due", rawStatus: "billing_retry", currentPeriodEnd: end };
    case APPLE_STATUS.expired:
      return { ...base, ...terms, cancelAtPeriodEnd: false, scheduled: null, status: "expired", rawStatus: "expired", currentPeriodEnd: end };
    case APPLE_STATUS.revoked:
      return { ...base, ...terms, cancelAtPeriodEnd: false, scheduled: null, status: "cancelled", rawStatus: "revoked", currentPeriodEnd: new Date(Math.min(end.getTime(), base.sourceAt.getTime())), revokedTransactionId: tx.transactionId };
    default:
      throw new PurchaseRefusedError("purchase_invalid");
  }
}

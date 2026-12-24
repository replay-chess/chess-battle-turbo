// Payloads in the shape Apple signs them (field names and types from the fixtures of Apple's own server library), with
// our test app's ids. Never imported by app code.
import { randomUUID } from "node:crypto";
import { signStoreJws, type TestChain } from "./x509";

export const TEST_BUNDLE = "tech.playchess.app";
export const TEST_APPLE_ID = 6400000001;
export const APPLE_PRODUCTS = { monthly: "coaching.monthly", yearly: "coaching.yearly", lifetime: "coaching.lifetime" } as const;

export const at = (iso: string | Date): number => new Date(iso).getTime();

export type TxOver = Partial<Record<string, unknown>> & { plan?: keyof typeof APPLE_PRODUCTS };

export function appleTx({ plan = "monthly", ...over }: TxOver = {}): Record<string, unknown> {
  const purchase = (over.purchaseDate as number | undefined) ?? at("2026-12-20T10:00:00Z");
  const subscription = plan !== "lifetime";
  const otid = (over.originalTransactionId as string | undefined) ?? "2000000100000001";
  return {
    transactionId: otid,
    originalTransactionId: otid,
    ...(subscription ? { webOrderLineItemId: "2000000040000001", subscriptionGroupIdentifier: "21500001", expiresDate: purchase + (plan === "yearly" ? 365 : 31) * 86_400_000 } : {}),
    bundleId: TEST_BUNDLE,
    productId: APPLE_PRODUCTS[plan],
    purchaseDate: purchase,
    originalPurchaseDate: purchase,
    quantity: 1,
    type: subscription ? "Auto-Renewable Subscription" : "Non-Consumable",
    inAppOwnershipType: "PURCHASED",
    signedDate: purchase + 2_000,
    environment: "Sandbox",
    transactionReason: "PURCHASE",
    storefront: "IND",
    storefrontId: "143467",
    price: 49900,
    currency: "INR",
    appTransactionId: "704000000000000001",
    ...over,
  };
}

export function appleRenewal(tx: Record<string, unknown>, over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    originalTransactionId: tx.originalTransactionId,
    autoRenewProductId: tx.productId,
    productId: tx.productId,
    autoRenewStatus: 1,
    renewalPrice: 49900,
    currency: "INR",
    signedDate: tx.signedDate,
    environment: tx.environment,
    recentSubscriptionStartDate: tx.originalPurchaseDate,
    renewalDate: tx.expiresDate,
    ...over,
  };
}

/** The signed notification body `{signedPayload}` Apple posts. */
export function appleNotification(
  chain: TestChain,
  type: string,
  tx: Record<string, unknown>,
  o: { subtype?: string; status?: number; renewal?: Record<string, unknown>; uuid?: string; data?: Record<string, unknown>; innerChain?: TestChain } = {},
): { signedPayload: string; uuid: string } {
  const uuid = o.uuid ?? randomUUID();
  const inner = o.innerChain ?? chain;
  const production = tx.environment === "Production";
  const payload = {
    notificationType: type,
    ...(o.subtype ? { subtype: o.subtype } : {}),
    notificationUUID: uuid,
    data: {
      environment: tx.environment,
      ...(production ? { appAppleId: TEST_APPLE_ID } : {}),
      bundleId: TEST_BUNDLE,
      bundleVersion: "1",
      signedTransactionInfo: signStoreJws(inner, tx),
      ...(tx.expiresDate ? { signedRenewalInfo: signStoreJws(inner, appleRenewal(tx, o.renewal)) } : {}),
      ...(o.status ? { status: o.status } : {}),
      ...o.data,
    },
    version: "2.0",
    signedDate: Math.max(Number(tx.signedDate), Number(o.renewal?.signedDate ?? 0)),
  };
  return { signedPayload: signStoreJws(chain, payload), uuid };
}

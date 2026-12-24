// Store purchases of the native apps (docs/native/analysis/02-auth-account-billing.md §9.3; docs/runbooks/
// store-billing.md): the app sends what the store gave it, the server verifies it with the store's own keys and answers
// with the membership as it is now. Nothing here carries a price: the store shows its own localized price.
import { z } from "zod";
import { MembershipView } from "./billing";
import { IAP_RESULTS, STORE_IDS, VIEW_PLAN_KEYS } from "./billing.plain";
import { Entitlement, SubscriptionStatus } from "./me";

/** A StoreKit 2 `VerificationResult.jwsRepresentation`: three base64url parts. */
export const IAP_APPLE_JWS_MAX = 14_000;
export const IapAppleBody = z.strictObject({
  signedTransaction: z
    .string()
    .min(64)
    .max(IAP_APPLE_JWS_MAX)
    .regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/),
});
export type IapAppleBody = z.infer<typeof IapAppleBody>;

/** Play Billing `Purchase.products[0]` and `Purchase.purchaseToken`. */
export const IapGoogleBody = z.strictObject({
  productId: z.string().min(1).max(200).regex(/^[a-z0-9][a-z0-9._]*$/),
  purchaseToken: z.string().min(10).max(2_000).regex(/^[\x21-\x7e]+$/),
});
export type IapGoogleBody = z.infer<typeof IapGoogleBody>;

/**
 * The answer of both endpoints. Every 2xx means the server has recorded the purchase: the app finishes the StoreKit
 * transaction (Android: the server has acknowledged it, or will) whatever `result` says.
 */
export const IapData = z.object({
  entitlement: Entitlement,
  membership: MembershipView,
  purchase: z.object({
    store: z.enum(STORE_IDS),
    plan: z.enum(VIEW_PLAN_KEYS),
    /** Our status vocabulary for this purchase (not always the membership's: see `result`). */
    status: SubscriptionStatus,
    result: z.enum(IAP_RESULTS),
  }),
});
export type IapData = z.infer<typeof IapData>;

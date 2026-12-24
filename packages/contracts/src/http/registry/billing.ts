import { defineEndpoint } from "../endpoint";
import { BillingRefreshDataV10, LegacySubscriptionResponse } from "../billing";
import { IapAppleBody, IapData, IapGoogleBody } from "../iap";

/** One limit for both stores: a restore can send a handful of old transactions one after the other. */
const IAP_LIMIT = { bucket: "billing-iap", limit: 20, windowSec: 60, by: "user" } as const;

export const billingEndpoints = {
  /** A19. Pulls the subscription from the billing provider and applies it with the compare-and-set. */
  refresh: defineEndpoint({
    id: "billing.refresh",
    method: "POST",
    path: "/api/billing/refresh",
    auth: "user",
    class: "X",
    cache: "no-store",
    rateLimit: { bucket: "billing-refresh", limit: 10, windowSec: 60, by: "user" },
    // P10: P4's body plus the derived `membership` (optional until WP4 extends the handler, phase-10 BIL-15).
    response: BillingRefreshDataV10,
    errors: ["not_configured"],
    summary: "Re-reads the membership from the billing provider",
  }),
  /**
   * Native store purchases (iOS): a StoreKit 2 signed transaction. Verified against Apple's root, bound to the viewer's
   * `storeToken`, recorded and applied; idempotent. 503 `not_configured` while the server does not take them.
   */
  iapApple: defineEndpoint({
    id: "billing.iap.apple",
    method: "POST",
    path: "/api/billing/iap/apple",
    auth: "user",
    class: "X",
    cache: "no-store",
    rateLimit: IAP_LIMIT,
    body: IapAppleBody,
    response: IapData,
    errors: ["conflict", "not_configured", "upstream_unavailable"],
    summary: "Applies an App Store purchase to the viewer's membership",
  }),
  /** Native store purchases (Android): a Play purchase token, read back from Google and acknowledged. */
  iapGoogle: defineEndpoint({
    id: "billing.iap.google",
    method: "POST",
    path: "/api/billing/iap/google",
    auth: "user",
    class: "X",
    cache: "no-store",
    rateLimit: IAP_LIMIT,
    body: IapGoogleBody,
    response: IapData,
    errors: ["conflict", "not_configured", "upstream_unavailable"],
    maxBodyBytes: 4_096,
    summary: "Applies a Google Play purchase to the viewer's membership",
  }),
  /** A6. Legacy handler (not route() yet): DB-only, legacy body, errors in the envelope. */
  subscriptionGet: defineEndpoint({
    id: "subscription.get",
    method: "GET",
    path: "/api/subscription",
    auth: "user",
    class: "R1",
    cache: "no-store",
    response: LegacySubscriptionResponse,
    responseFormat: "legacy",
    deprecated: true,
    summary: "Legacy subscription summary (SubscriptionResponse)",
  }),
} as const;

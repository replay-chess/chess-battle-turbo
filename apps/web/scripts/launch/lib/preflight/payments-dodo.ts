// ── Provider specifics: Dodo (replaced by the Polar migration) ──────────────────────────────────────────────────────
// The ONLY Dodo-specific file of preflight (plan §8.1 P6 as written for Dodo live mode). The Polar migration deletes
// this file and adds payments-polar.ts with Polar's equivalents (organisation verified, the two products with their
// prices and the 15-day money-back terms, the webhook endpoint and events, a live checkout session created and not
// paid). Nothing here calls Dodo.
import type { PaymentsPreflightProvider } from "./payments";

export const DODO_PREFLIGHT: PaymentsPreflightProvider = {
  id: "dodo",
  label: "Dodo Payments (live mode)",
  ticks: [
    { id: "P6.dodo-kyc", what: "Dodo live: KYC and business verification approved" },
    { id: "P6.dodo-products", what: 'Dodo live: products "Coaching monthly" $4.99 and "Coaching yearly" $50 (USD, recurring, tax category saas), ids equal to DODO_PRODUCT_ID_MONTHLY / DODO_PRODUCT_ID_YEARLY' },
    { id: "P6.dodo-legacy-product", what: "Dodo live: the legacy $8 product exists (DODO_LEGACY_PLAYER_PRODUCT_ID) and is not purchasable from the new pricing page" },
    { id: "P6.dodo-webhook", what: "Dodo live: webhook endpoint https://www.playchess.tech/api/webhook/dodo-payments with the plan §7.3 events" },
  ],
  checkoutProof: { id: "P6.dodo-live-checkout", what: "a live checkout session with subscription_data.trial_period_days = 7 was CREATED (not paid) from the launch lane with live keys" },
};

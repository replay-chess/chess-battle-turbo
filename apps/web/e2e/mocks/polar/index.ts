// A local fake of Polar (API 2027-01 + its Standard Webhooks sender) for the e2e harness: the web's payment provider in
// every local and CI run (POLAR_API_BASE_URL, honoured only by an APP_ENV=test build: lib/billing/providers/polar/env.ts).
// No call ever leaves the machine. upstream-server.ts mounts it at `/polar` (API, hosted checkout, portal, invoices) and
// `/__mock/polar` (controls). Facts it copies: ~/.config/replay-chess/build/polar/polar-api-notes.md.
//
//   catalog.ts   the three fixed product ids and prices          signer.ts   Standard Webhooks signing
//   state.ts     objects and their API shapes                   flows.ts    what happens to them, and the events
//   deliver.ts   the webhook sender (order, retries, controls)  api.ts      the REST API and the hosted pages
//   control.ts   behaviour controls, lifecycle actions, seeds, the delivery log
export { FAKE_API_VERSION, FAKE_PRODUCT_IDS, fakeProductIds, type FakeProductKey } from "./catalog";
export { handlePolar, type FakeContext } from "./api";
export { handlePolarControl, runAction, seed, type ActionInput, type LifecycleAction, type SeedInput } from "./control";
export { WEBHOOK_PATH, deliverFlow, envelope, redeliver } from "./deliver";
export { newWebhookId, newWebhookSecret, signature, signedHeaders, signingKey } from "./signer";
export { DEFAULT_CONTROL, PolarFakeState, type DeliveryRecord, type FakeControl } from "./state";

/** Where upstream-server.ts mounts the fake. */
export const FAKE_PREFIX = "/polar";
export const FAKE_CONTROL_PREFIX = "/__mock/polar";

/** The web server's env for a test build that talks to the fake at `upstreamUrl` (the product ids the fake sells). */
export function fakeBillingEnv(upstreamUrl: string, products: Record<"monthly" | "yearly" | "lifetime", string>): Record<string, string> {
  return {
    POLAR_API_BASE_URL: `${upstreamUrl}${FAKE_PREFIX}`,
    POLAR_SERVER: "sandbox",
    // Any non-empty token: the fake checks only that one is sent.
    POLAR_ACCESS_TOKEN: "ci-dummy-token",
    POLAR_PRODUCT_ID_MONTHLY: products.monthly,
    POLAR_PRODUCT_ID_YEARLY: products.yearly,
    POLAR_PRODUCT_ID_LIFETIME: products.lifetime,
  };
}

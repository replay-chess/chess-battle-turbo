// The billing provider registry: the ONLY place (with ./info.ts) that picks the adapter. Everything else calls
// `billingProvider()` and speaks the neutral types of ./types.ts.
//
//   billingProvider(env)            the configured adapter, or null when billing is not configured in this environment
//                                   (routes answer 503 not_configured). Throws BillingConfigError on an unsafe config
//                                   (e.g. a sandbox server in production): fail closed.
//   configuredProductIds(env)       the provider product ids of the catalogue (null where unset)
//   billingWebhooks(env)            webhook verification + event mapping only (needs the webhook secret, not the token)
//   setBillingProviderForTests(p)   test seam (unit, contract and integration tests); returns a restore function
import "server-only";
import type { BillingProvider, ProductKey } from "./types";
import { createPolarProvider, createPolarWebhooks, polarProductIds } from "./polar";

export type { BillingProvider } from "./types";
export { BILLING_PROVIDER_INFO } from "./info";

type Env = Readonly<Record<string, string | undefined>>;

let override: BillingProvider | null | undefined;

/** Test seam: replaces the provider (null = "not configured"); returns a restore function. */
export function setBillingProviderForTests(provider: BillingProvider | null): () => void {
  const previous = override;
  override = provider;
  return () => {
    override = previous;
  };
}

/** True while a test provider is installed. */
export function hasTestProvider(): boolean {
  return override !== undefined;
}

/** The configured provider, or null. The adapter is a set of closures over the validated env: cheap to build. */
export function billingProvider(env: Env = process.env): BillingProvider | null {
  if (override !== undefined) return override;
  return createPolarProvider(env);
}

export type BillingWebhooks = Pick<BillingProvider, "info" | "verifyWebhook" | "mapEvent" | "trimPayload">;

/** The webhook half of the provider, or null when no webhook secret is configured (the route answers 503). */
export function billingWebhooks(env: Env = process.env): BillingWebhooks | null {
  if (override !== undefined) return override;
  return createPolarWebhooks(env);
}

/** The provider product ids of the catalogue. Never throws (an invalid config reads as "not configured"). */
export function configuredProductIds(env: Env = process.env): Record<ProductKey, string | null> {
  if (override) return { monthly: override.productId("monthly"), yearly: override.productId("yearly"), lifetime: override.productId("lifetime") };
  if (override === null) return { monthly: null, yearly: null, lifetime: null };
  return polarProductIds(env);
}

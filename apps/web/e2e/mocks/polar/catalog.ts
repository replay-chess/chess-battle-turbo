// The fake's catalogue: three fixed product ids every e2e environment shares (playwright.config.ts through
// upstream-client.ts `upstreamEnv("web")`, the harness' make-env.sh, ci.yml / nightly.yml / e2e-tests.yml), so the web's
// POLAR_PRODUCT_ID_* and the fake agree without a setup step. Prices and trials mirror lib/billing/plans.ts (DESIGN.md
// "Catalogue"): monthly US$5.00 and yearly US$50.00 with the 7-day trial, lifetime US$200.00 one-time. The ids are
// version-4 shaped UUIDs (Polar ids are uuid4) that no real Polar organisation can hold.
//
// A run may point the fake at other ids (POLAR_PRODUCT_ID_* in the fake's own environment): the fake then sells those.

export const FAKE_PRODUCT_IDS = {
  monthly: "0b5e1a7c-6f3d-4c11-9a01-00000000e2e1",
  yearly: "0b5e1a7c-6f3d-4c11-9a01-00000000e2e2",
  lifetime: "0b5e1a7c-6f3d-4c11-9a01-00000000e2e3",
} as const;

export type FakeProductKey = keyof typeof FAKE_PRODUCT_IDS;

/** The organisation every fake object belongs to. */
export const FAKE_ORGANIZATION_ID = "0b5e1a7c-6f3d-4c11-9a01-0000000000a0";

/** The only API version the fake serves (requests) and signs (webhooks); lib/billing/providers/polar/info.ts pins it. */
export const FAKE_API_VERSION = "2027-01";

export type FakeProduct = {
  key: FakeProductKey;
  id: string;
  name: string;
  priceCents: number;
  interval: "month" | "year" | null;
  /** Trial days the product grants unless the checkout sets allow_trial: false (subscriptions only). */
  trialDays: number;
};

type Env = Readonly<Record<string, string | undefined>>;

/** The product ids the fake sells: the env's POLAR_PRODUCT_ID_* when set, else the fixed ones. */
export function fakeProductIds(env: Env = process.env): Record<FakeProductKey, string> {
  return {
    monthly: env.POLAR_PRODUCT_ID_MONTHLY?.trim() || FAKE_PRODUCT_IDS.monthly,
    yearly: env.POLAR_PRODUCT_ID_YEARLY?.trim() || FAKE_PRODUCT_IDS.yearly,
    lifetime: env.POLAR_PRODUCT_ID_LIFETIME?.trim() || FAKE_PRODUCT_IDS.lifetime,
  };
}

export function fakeCatalog(env: Env = process.env): FakeProduct[] {
  const ids = fakeProductIds(env);
  return [
    { key: "monthly", id: ids.monthly, name: "ReplayChess Coaching (Monthly)", priceCents: 500, interval: "month", trialDays: 7 },
    { key: "yearly", id: ids.yearly, name: "ReplayChess Coaching (Yearly)", priceCents: 5000, interval: "year", trialDays: 7 },
    { key: "lifetime", id: ids.lifetime, name: "ReplayChess Coaching (Lifetime)", priceCents: 20000, interval: null, trialDays: 0 },
  ];
}

export function productById(id: string | null | undefined, env: Env = process.env): FakeProduct | null {
  if (!id) return null;
  return fakeCatalog(env).find((p) => p.id === id) ?? null;
}

export function productByKey(key: FakeProductKey, env: Env = process.env): FakeProduct {
  return fakeCatalog(env).find((p) => p.key === key)!;
}

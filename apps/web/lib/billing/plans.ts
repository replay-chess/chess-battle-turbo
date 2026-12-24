/**
 * ReplayChess billing catalog.
 *
 * This module is safe to import from client and server code. It holds the
 * public facts about the Coaching plan (prices, intervals, copy) and the pure
 * helpers used to map a payment-provider product back to a plan. Product IDs
 * themselves come from the billing provider adapter (`products.ts`, server-only).
 */

import { parseStoreProductId, type StoreId } from "./stores/ids";

export const PLAN_NAME = "Coaching";

export type BillingInterval = "month" | "year";
/** The subscription plans (the billing toggle, plan switches). */
export type PlanKey = "monthly" | "yearly";
/** Everything we sell: the two subscriptions and the one-time lifetime purchase. */
export type ProductKey = PlanKey | "lifetime";

export const PLAN_KEYS = ["monthly", "yearly"] as const satisfies readonly PlanKey[];
export const PRODUCT_KEYS = ["monthly", "yearly", "lifetime"] as const satisfies readonly ProductKey[];

/**
 * The interval every plan picker opens on: the pricing page (phase-11 plan §8.1, Q13: the design default) and the
 * onboarding plan step (lib/onboarding/plan-view.ts re-exports it), so the two can never disagree.
 */
export const DEFAULT_PLAN: PlanKey = "monthly";

export interface BillingPlan {
  key: PlanKey;
  /** Short label shown on the billing toggle. */
  label: string;
  interval: BillingInterval;
  /** Price in USD cents (one price for every country). */
  priceCents: number;
  /** Suffix rendered next to the price, e.g. "/mo". */
  periodLabel: string;
  /** One-line billing explanation shown under the price. */
  billingNote: string;
  /** Product name and description of the provider product (scripts/billing/*-setup creates it from these). */
  productName: string;
  productDescription: string;
}

export const BILLING_PLANS: Record<PlanKey, BillingPlan> = {
  monthly: {
    key: "monthly",
    label: "Monthly",
    interval: "month",
    priceCents: 500,
    periodLabel: "/mo",
    billingNote: "Billed monthly. Cancel anytime.",
    productName: "ReplayChess Coaching (Monthly)",
    productDescription:
      "ReplayChess Coaching software billed every month: engine analysis of your games, puzzles from your own mistakes, your Weakness Profile and the AI chess assistant. Starts with a 7-day free trial.",
  },
  yearly: {
    key: "yearly",
    label: "Yearly",
    interval: "year",
    priceCents: 5000,
    periodLabel: "/yr",
    billingNote: "Billed once a year.",
    productName: "ReplayChess Coaching (Yearly)",
    productDescription:
      "ReplayChess Coaching software billed once a year: engine analysis of your games, puzzles from your own mistakes, your Weakness Profile and the AI chess assistant. Starts with a 7-day free trial.",
  },
};

/** The one-time lifetime purchase: access that never expires, no renewals, no trial. */
export interface LifetimeProduct {
  key: "lifetime";
  label: string;
  priceCents: number;
  billingNote: string;
  productName: string;
  productDescription: string;
}

export const LIFETIME_PRODUCT: LifetimeProduct = {
  key: "lifetime",
  label: "Lifetime",
  priceCents: 20000,
  billingNote: "Pay once. Yours for life.",
  productName: "ReplayChess Coaching (Lifetime)",
  productDescription:
    "ReplayChess Coaching software for life, paid once: engine analysis of your games, puzzles from your own mistakes, your Weakness Profile and the AI chess assistant. No renewals.",
};

/** The price of any product key. */
export function priceCentsOf(key: ProductKey): number {
  return key === "lifetime" ? LIFETIME_PRODUCT.priceCents : BILLING_PLANS[key].priceCents;
}

export function isProductKey(value: unknown): value is ProductKey {
  return typeof value === "string" && (PRODUCT_KEYS as readonly string[]).includes(value);
}

export function isPlanKey(value: unknown): value is PlanKey {
  return typeof value === "string" && (PLAN_KEYS as readonly string[]).includes(value);
}

/** Formats cents as a USD price, dropping ".00" for whole-dollar amounts. */
export function formatPrice(cents: number): string {
  const dollars = cents / 100;
  const hasCents = cents % 100 !== 0;
  return `$${hasCents ? dollars.toFixed(2) : dollars.toFixed(0)}`;
}

/** Monthly-equivalent cost of the yearly plan, rounded to the nearest cent. */
export function monthlyEquivalentCents(plan: BillingPlan): number {
  return plan.interval === "year" ? Math.round(plan.priceCents / 12) : plan.priceCents;
}

/** How much a subscriber saves per year by choosing yearly over monthly. */
export function yearlySavings(): { amountCents: number; percent: number } {
  const monthlyForYear = BILLING_PLANS.monthly.priceCents * 12;
  const amountCents = monthlyForYear - BILLING_PLANS.yearly.priceCents;
  const percent = Math.round((amountCents / monthlyForYear) * 100);
  return { amountCents, percent };
}

/**
 * Product id stored on the entitled E2E fixture rows (`e2e/scripts/provision-test-users.ts --entitle`).
 * Never a real provider product: a test hook (`lib/test-hooks/registry.ts`, guard `isNonProdApp`).
 */
export const E2E_FIXTURE_PRODUCT_ID = "e2e-fixture";

export interface ProductCatalog {
  monthly?: string | null;
  yearly?: string | null;
  lifetime?: string | null;
  /**
   * Test-fixture product ids this environment accepts as the monthly plan. `getProductCatalog()`
   * (lib/billing/products.ts) lists `e2e-fixture` outside production and nothing in production.
   */
  fixtures?: readonly string[];
  /** Called when `e2e-fixture` reaches a catalog that refuses it (production): the server reports it. */
  onFixtureRefused?: (productId: string) => void;
}

export interface ResolvedPlan {
  plan: "player";
  planKey: ProductKey;
  /** null for the lifetime purchase (no renewal interval). */
  interval: BillingInterval | null;
  /** Our web price in cents; null for a store purchase (the App Store and Google Play set and show their own). */
  priceCents: number | null;
  lifetime: boolean;
  /** Set for a purchase made in a native app's store. */
  store?: StoreId;
}

/**
 * Maps a provider product ID to a plan. Returns null for products we do not sell,
 * so callers can decide how to treat an unexpected active subscription.
 */
export function resolvePlanFromProductId(
  productId: string | null | undefined,
  catalog: ProductCatalog,
): ResolvedPlan | null {
  if (!productId) return null;

  // The e2e-fixture rule (plan §11.6 data hook): monthly where the catalog accepts it, nothing elsewhere.
  if (catalog.fixtures?.includes(productId)) {
    const plan = BILLING_PLANS.monthly;
    return { plan: "player", planKey: "monthly", interval: plan.interval, priceCents: plan.priceCents, lifetime: false };
  }
  if (productId === E2E_FIXTURE_PRODUCT_ID) {
    catalog.onFixtureRefused?.(productId);
    return null;
  }

  // A store purchase carries our own plan key (stores/ids.ts), so it needs no catalogue and has no web price.
  const bought = parseStoreProductId(productId);
  if (bought) {
    const lifetime = bought.planKey === "lifetime";
    return {
      plan: "player",
      planKey: bought.planKey,
      interval: bought.planKey === "lifetime" ? null : BILLING_PLANS[bought.planKey].interval,
      priceCents: null,
      lifetime,
      store: bought.store,
    };
  }

  for (const key of PLAN_KEYS) {
    if (catalog[key] && catalog[key] === productId) {
      const plan = BILLING_PLANS[key];
      return {
        plan: "player",
        planKey: key,
        interval: plan.interval,
        priceCents: plan.priceCents,
        lifetime: false,
      };
    }
  }

  if (catalog.lifetime && catalog.lifetime === productId) {
    return { plan: "player", planKey: "lifetime", interval: null, priceCents: LIFETIME_PRODUCT.priceCents, lifetime: true };
  }

  return null;
}

/** Human-readable price for a resolved plan, e.g. "$5/mo", "$50/yr" or "$200 once". */
export function describePlanPrice(resolved: { interval: BillingInterval | null; priceCents: number }): string {
  if (resolved.interval === null) return `${formatPrice(resolved.priceCents)} once`;
  return `${formatPrice(resolved.priceCents)}${resolved.interval === "year" ? "/yr" : "/mo"}`;
}

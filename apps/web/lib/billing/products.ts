import "server-only";
import type { ProductCatalog, ProductKey, ResolvedPlan } from "./plans";
import { E2E_FIXTURE_PRODUCT_ID, resolvePlanFromProductId } from "./plans";
import { configuredProductIds } from "./providers";
import { importSentry } from "@/lib/sentry/import";

/**
 * Product id stored on the entitled E2E fixture rows (defined in plans.ts so the pure resolver can
 * apply the rule). A test hook (`lib/test-hooks/registry.ts`, guard `isNonProdApp`): outside
 * production it resolves to the monthly plan, in production it resolves to nothing and reports a
 * Sentry warning (CT X3). Every `getProductCatalog()` caller gets this rule.
 */
export { E2E_FIXTURE_PRODUCT_ID };

/**
 * True on every non-production app: NEXT_PUBLIC_APP_ENV `dev` (replay-chess-dev)
 * or `test` (CI and devices builds), or unset in a non-production Node build
 * (local `next dev`, unit tests). Fails closed: `production`, any unknown value,
 * and an unset value in a production build are all false.
 */
export function isNonProdApp(
  appEnv: string | undefined = process.env.NEXT_PUBLIC_APP_ENV,
  nodeEnv: string | undefined = process.env.NODE_ENV,
): boolean {
  if (appEnv) return appEnv === "dev" || appEnv === "test";
  return nodeEnv !== "production";
}

/** A catalog with the fixture product ids this environment accepts as the monthly plan. */
export type CatalogWithFixtures = ProductCatalog & { fixtures: readonly string[] };

/**
 * The provider product ids of the catalogue, from the billing provider adapter (its own env names; see
 * lib/billing/providers/<name>/env.ts). `fixtures`: `e2e-fixture` outside production, empty in production (where a
 * fixture id is refused and reported through `onFixtureRefused`). Create the products with the adapter's setup script
 * (scripts/billing/).
 */
export function getProductCatalog(nonProd: boolean = isNonProdApp()): CatalogWithFixtures {
  const ids = configuredProductIds();
  return {
    monthly: ids.monthly,
    yearly: ids.yearly,
    lifetime: ids.lifetime,
    fixtures: nonProd ? [E2E_FIXTURE_PRODUCT_ID] : [],
    ...(nonProd ? {} : { onFixtureRefused: warnFixtureInProduction }),
  };
}

let fixtureWarned = false;

function warnFixtureInProduction(productId: string): void {
  if (fixtureWarned) return;
  fixtureWarned = true;
  // Loaded lazily so unit tests and scripts don't pull in the Sentry SDK.
  void importSentry()
    .then((Sentry) =>
      Sentry.captureMessage("billing.fixture_product_in_production", {
        level: "warning",
        extra: { productId },
      }),
    )
    .catch(() => {});
}

/**
 * Maps a product id to a plan, applying the fixture rule on top of
 * `resolvePlanFromProductId`: an id listed in `catalog.fixtures` resolves to the
 * monthly plan; `e2e-fixture` on a catalog without it (production) resolves to
 * null and reports one Sentry warning per process.
 */
export function resolveCatalogPlan(
  productId: string | null | undefined,
  catalog: ProductCatalog = getProductCatalog(),
  onFixtureRefused: (productId: string) => void = warnFixtureInProduction,
): ResolvedPlan | null {
  return resolvePlanFromProductId(productId, { ...catalog, onFixtureRefused });
}

export class BillingNotConfiguredError extends Error {
  constructor(planKey: ProductKey) {
    super(`No billing product configured for the ${planKey} plan (see the billing provider adapter's env file).`);
    this.name = "BillingNotConfiguredError";
  }
}

export function getProductIdForPlan(planKey: ProductKey): string {
  const catalog = getProductCatalog();
  const productId = catalog[planKey];
  if (!productId) {
    throw new BillingNotConfiguredError(planKey);
  }
  return productId;
}

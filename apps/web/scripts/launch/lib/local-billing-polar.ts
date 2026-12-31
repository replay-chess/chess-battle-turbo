/**
 * ══ Provider specifics of the LOCAL rehearsal: the Polar fake ═══════════════════════════════════════════════════
 *
 * The ONLY provider-specific file of the launch data tools (phase-13 plan §6.5 step 14; billing provider move,
 * ~/.config/replay-chess/build/polar/DESIGN.md). It is reached only through `lib/billing-reconcile.ts` (one lazy
 * import) and only in stage A: it points the web app's billing adapter at the e2e fake of the upstream mock
 * (`apps/web/e2e/mocks/polar`) and seeds that fake with the synthetic provider view of synthetic-old-db.ts. The window
 * (stage B) never loads it: the reconcile there reads the provider through `billingProvider()` with the production env.
 *
 * Env it sets (names only; the fake ignores the token): the fake's own `fakeBillingEnv` (POLAR_API_BASE_URL on the
 * loopback base, POLAR_SERVER=sandbox, a placeholder POLAR_ACCESS_TOKEN, the three POLAR_PRODUCT_ID_*), plus
 * APP_ENV=test (the adapter refuses the base override in any other app env).
 */
import { readFileSync } from "node:fs";
import { FAKE_CONTROL_PREFIX, FAKE_PREFIX, fakeBillingEnv, fakeProductIds, type SeedInput } from "../../../e2e/mocks/polar";
import type { BillingFixture, FixtureSubscription } from "./billing-reconcile";
import { isLoopbackHost, LaunchGuardError } from "./guard";

type Env = Record<string, string | undefined>;

/** The upstream mock logs the fake's API requests under this provider name. */
export const LOCAL_FAKE_PROVIDER = FAKE_PREFIX.slice(1);

function loopbackOrigin(base: string): string {
  const u = new URL(base);
  if (!isLoopbackHost(u.hostname)) throw new LaunchGuardError(`refusing: the local billing fake must be loopback (got ${u.hostname})`);
  return u.origin;
}

/**
 * The env that points the billing adapter at the fake on `base` (the upstream mock's origin). Product ids the shell
 * already sets win (the fake sells the same ones when its own env sets them); the base and the app env never do.
 */
export function localEnv(base: string, shell: Env): Record<string, string> {
  const origin = loopbackOrigin(base);
  return { ...fakeBillingEnv(origin, fakeProductIds(shell)), APP_ENV: "test", NEXT_PUBLIC_APP_ENV: "test" };
}

/** One neutral fixture subscription → the fake's seed (customer by external id = users."referenceId"). */
export function seedOf(s: FixtureSubscription): SeedInput {
  return {
    customer: { email: s.email, externalId: s.customerRef, name: s.name },
    subscription: {
      id: s.subscriptionId,
      product: s.product,
      status: s.state,
      currentPeriodStart: s.currentPeriodStart,
      currentPeriodEnd: s.currentPeriodEnd,
      trialStart: s.state === "trialing" ? s.currentPeriodStart : null,
      trialEnd: s.state === "trialing" ? s.currentPeriodEnd : null,
      cancelAtPeriodEnd: s.cancelAtPeriodEnd,
      pastDueAt: s.state === "past_due" ? (s.pastDueAt ?? null) : null,
      startedAt: s.currentPeriodStart,
    },
  };
}

/** Seeds every fixture subscription into the fake (`POST <base>/__mock/…/seed`). Returns how many were seeded. */
export async function seed(base: string, fixtureFile: string, fetchImpl: typeof fetch = fetch): Promise<number> {
  const origin = loopbackOrigin(base);
  const { subscriptions } = JSON.parse(readFileSync(fixtureFile, "utf8")) as BillingFixture;
  let n = 0;
  for (const s of subscriptions) {
    const res = await fetchImpl(`${origin}${FAKE_CONTROL_PREFIX}/seed`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(seedOf(s)) });
    if (!res.ok) throw new LaunchGuardError(`the local billing fake refused a seeded subscription (HTTP ${res.status})`);
    n++;
  }
  return n;
}

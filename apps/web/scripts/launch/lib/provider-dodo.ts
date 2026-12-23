/**
 * ══ Provider specifics: Dodo (replaced by the Polar migration) ══════════════════════════════════════════════════
 *
 * The ONLY Dodo-specific file of the launch tools (phase-13 plan §6.5 step 14, §8.3 step 16; interface check N22, R3;
 * owner decision: payments move to Polar before launch, 15-day money-back guarantee). reconcile-billing.ts and
 * backfill-all.ts talk to a provider-neutral `ReconcileProvider`; this module builds the Dodo one on top of the web
 * app's billing seam (`WEB/lib/billing/dodo-api.ts` `getDodoApi()` → `retrieveSubscription`). It makes NO direct
 * Dodo call of its own and adds no new Dodo endpoint: when the Polar migration lands, a `provider-polar.ts` with the
 * same exports replaces this file and `RECONCILE_PROVIDERS` in reconcile-billing.ts gets one line.
 *
 * Environment (names only; values are never printed):
 *   DODO_PAYMENTS_API_KEY          the seam's key (required for any read)
 *   DODO_PAYMENTS_ENVIRONMENT      `live_mode` in the window (stage B); anything else is the test mode
 *   DODO_API_BASE_URL              stage A only: the local upstream mock (`http://127.0.0.1:<port>/dodo`); the seam
 *                                  itself refuses it unless APP_ENV / NEXT_PUBLIC_APP_ENV is `test`, and this module
 *                                  refuses any non-loopback value
 *   DODO_PRODUCT_ID_MONTHLY, DODO_PRODUCT_ID_YEARLY, DODO_LEGACY_PLAYER_PRODUCT_ID (the grandfathered $8 product)
 *                                  the product catalogue the seam's snapshot mapping reads
 *
 * Modes:
 *   - local (stage A): DODO_API_BASE_URL set → loopback only, APP_ENV=test; reads go to the upstream mock, seeded from
 *     the synthetic database's provider fixture (`seedUpstreamMock`).
 *   - window (stage B): no DODO_API_BASE_URL, DODO_PAYMENTS_ENVIRONMENT=live_mode, and `--i-am-in-the-window` on the
 *     command line. This run (stage A) never uses it.
 * Rate: one read every 200 ms (≤ 5 a second, plan §6.5 step 14).
 */
import { readFileSync } from "node:fs";
import { isLoopbackHost, LaunchGuardError, WINDOW_CONSENT_FLAG } from "./guard";

type Env = Record<string, string | undefined>;

/** The provider-neutral subscription the reconcile compares and applies (the seam's SubscriptionSnapshot shape). */
export interface ProviderSnapshot {
  subscription_id: string;
  product_id: string;
  status: string;
  next_billing_date: string | Date;
  cancel_at_next_billing_date: boolean;
  updated_at?: string | Date | null;
  customer: { customer_id: string; email: string; name?: string };
  [key: string]: unknown;
}

export interface ReconcileProvider {
  /** "dodo" (later "polar"). */
  id: string;
  mode: "local" | "window";
  /** Host the reads go to (for the console; never a key). */
  host: string;
  /** Minimum spacing between reads. */
  spacingMs: number;
  retrieve(subscriptionId: string): Promise<ProviderSnapshot>;
  /** Product ids of the grandfathered plan (counted separately in the report). */
  legacyProductIds: readonly string[];
}

export const DODO_SPACING_MS = 200;

export class ProviderConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProviderConfigError";
  }
}

/** The legacy $8 product ids the seam's catalogue recognises (lib/billing/products.ts). */
export function dodoLegacyProductIds(env: Env): string[] {
  return [env.DODO_LEGACY_PLAYER_PRODUCT_ID, env.NEXT_PUBLIC_DODO_PLAYER_PRODUCT_ID].filter((x): x is string => Boolean(x && x.trim()));
}

/** Which mode the environment selects, with the guards above. Pure. */
export function dodoMode(env: Env, argv: readonly string[]): { mode: "local" | "window"; host: string } {
  if (!env.DODO_PAYMENTS_API_KEY?.trim()) throw new ProviderConfigError("DODO_PAYMENTS_API_KEY is not set (the billing seam needs it; value never printed)");
  const base = env.DODO_API_BASE_URL?.trim();
  if (base) {
    let host: string;
    try {
      host = new URL(base).hostname;
    } catch {
      throw new ProviderConfigError("DODO_API_BASE_URL is not a URL");
    }
    if (!isLoopbackHost(host)) throw new LaunchGuardError(`refusing: DODO_API_BASE_URL host ${host} is not loopback (stage A reads the local upstream mock only)`);
    const app = env.APP_ENV?.trim() || env.NEXT_PUBLIC_APP_ENV?.trim();
    if (app !== "test") throw new ProviderConfigError("DODO_API_BASE_URL needs APP_ENV=test (the billing seam refuses the override in any other app env)");
    return { mode: "local", host };
  }
  if (env.DODO_PAYMENTS_ENVIRONMENT !== "live_mode") throw new ProviderConfigError("the window reconcile reads live mode only (DODO_PAYMENTS_ENVIRONMENT=live_mode)");
  if (!argv.includes(WINDOW_CONSENT_FLAG)) throw new LaunchGuardError(`refusing: a live provider read needs ${WINDOW_CONSENT_FLAG} (stage B, the owner's launch shell)`);
  return { mode: "window", host: "the provider live API" };
}

/** The Dodo reconcile provider over the billing seam. */
export async function openDodoReconcileProvider(env: Env = process.env, argv: readonly string[] = process.argv): Promise<ReconcileProvider> {
  const { mode, host } = dodoMode(env, argv);
  const { getDodoApi } = await import("../../../lib/billing/dodo-api");
  const api = await getDodoApi(env);
  if (!api) throw new ProviderConfigError("the billing seam is not configured");
  return {
    id: "dodo",
    mode,
    host,
    spacingMs: DODO_SPACING_MS,
    legacyProductIds: dodoLegacyProductIds(env),
    async retrieve(subscriptionId) {
      return (await api.retrieveSubscription(subscriptionId)) as unknown as ProviderSnapshot;
    },
  };
}

/**
 * Stage A only: loads the synthetic provider view (synthetic-old-db.ts `--provider-fixture`) into the local upstream
 * mock (`POST <base>/__mock/dodo/seed`, the P10 seed endpoint). Refuses any non-loopback base.
 */
export async function seedUpstreamMock(base: string, fixtureFile: string, fetchImpl: typeof fetch = fetch): Promise<number> {
  const u = new URL(base);
  if (!isLoopbackHost(u.hostname)) throw new LaunchGuardError(`refusing: the upstream mock must be loopback (got ${u.hostname})`);
  const { subscriptions } = JSON.parse(readFileSync(fixtureFile, "utf8")) as { subscriptions: ProviderSnapshot[] };
  let n = 0;
  for (const subscription of subscriptions) {
    const res = await fetchImpl(`${u.origin}/__mock/dodo/seed`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ subscription }) });
    if (!res.ok) throw new ProviderConfigError(`upstream mock refused a seeded subscription (HTTP ${res.status})`);
    n++;
  }
  return n;
}

/**
 * Stage A only: the env that points the billing seam at the local upstream mock (loopback base, test app env, a
 * placeholder key the mock ignores, and the synthetic product ids of synthetic-old-db.ts). Values the shell already
 * sets win, except the base URL and the app env.
 */
export function localMockEnv(base: string, shell: Env, products: { monthly: string; yearly: string; legacy: string }): Record<string, string> {
  const u = new URL(base);
  if (!isLoopbackHost(u.hostname)) throw new LaunchGuardError(`refusing: the upstream mock must be loopback (got ${u.hostname})`);
  return {
    DODO_API_BASE_URL: `${u.origin}/dodo`,
    APP_ENV: "test",
    NEXT_PUBLIC_APP_ENV: "test",
    DODO_PAYMENTS_API_KEY: shell.DODO_PAYMENTS_API_KEY?.trim() || "local-upstream-mock",
    DODO_PRODUCT_ID_MONTHLY: shell.DODO_PRODUCT_ID_MONTHLY?.trim() || products.monthly,
    DODO_PRODUCT_ID_YEARLY: shell.DODO_PRODUCT_ID_YEARLY?.trim() || products.yearly,
    DODO_LEGACY_PLAYER_PRODUCT_ID: shell.DODO_LEGACY_PLAYER_PRODUCT_ID?.trim() || products.legacy,
  };
}

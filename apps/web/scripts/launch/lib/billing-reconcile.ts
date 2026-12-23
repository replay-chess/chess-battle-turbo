/**
 * The payment provider as the launch tools see it (phase-13 plan §6.5 step 14, §8.3 step 16; interface check N22, R3;
 * the billing provider move, DESIGN.md).
 *
 * reconcile-billing.ts and the backfill registry read stored subscriptions back from the provider through the web
 * app's provider-neutral registry (`lib/billing/providers` → `billingProvider()`), as neutral `SubscriptionSnapshot`s.
 * Nothing here names a provider or its env: the adapter reads its own env from the `env` passed in. The local stand-in
 * (stage A: the e2e fake on the upstream mock) is wired by ONE provider-specific module, loaded lazily below.
 *
 * Modes:
 *   - local (stage A): APP_ENV / NEXT_PUBLIC_APP_ENV `test` (localBillingEnv sets it with the fake's env). Every request
 *     of the adapter goes through a loopback-only fetch: a non-loopback host is refused, whatever the env says.
 *   - window (stage B): APP_ENV `production` (the adapter then insists on the provider's production server) and
 *     `--i-am-in-the-window` on the command line. This run (stage A) never uses it.
 *   Anything else is refused (no read of a sandbox or a half-configured provider from a launch tool).
 * Rate: one read every 200 ms (≤ 5 a second, plan §6.5 step 14).
 */
import * as nodeModule from "node:module";
import type { SubscriptionSnapshot } from "../../../lib/billing/providers/types";
import { isLoopbackHost, LaunchGuardError, WINDOW_CONSENT_FLAG } from "./guard";

type Env = Record<string, string | undefined>;

// lib/billing/providers/index.ts starts with `import "server-only"`, a bundler guard with no meaning in a CLI: resolve
// it to an empty module, as scripts/dev/set-membership.ts and the unit tests of server modules do.
nodeModule.registerHooks({
  resolve: (specifier, context, next) => (specifier === "server-only" ? { url: "data:text/javascript,export%20%7B%7D", shortCircuit: true } : next(specifier, context)),
});

export interface ReconcileProvider {
  /** The adapter id (users."billingProvider"). */
  id: string;
  mode: "local" | "window";
  /** Where the reads go (for the console; never a key or a URL with credentials). */
  host: string;
  /** Minimum spacing between reads. */
  spacingMs: number;
  retrieve(subscriptionId: string): Promise<SubscriptionSnapshot>;
}

export const RECONCILE_SPACING_MS = 200;

export class ProviderConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ProviderConfigError";
  }
}

/**
 * The synthetic provider view (synthetic-old-db.ts `--provider-fixture`), provider-neutral: what the provider holds for
 * each stored subscription it still knows. Ended subscriptions are absent (the provider no longer holds them).
 */
export interface FixtureSubscription {
  subscriptionId: string;
  /** users."referenceId": the provider customer's external id (our checkout sets it). */
  customerRef: string;
  email: string;
  name: string | null;
  product: "monthly" | "yearly";
  /** The provider-side state of a live subscription. */
  state: "active" | "trialing" | "past_due";
  currentPeriodStart: string;
  currentPeriodEnd: string;
  cancelAtPeriodEnd: boolean;
  /** past_due only: when the renewal failed (the grace runs from it). */
  pastDueAt?: string | null;
}

export interface BillingFixture {
  subscriptions: FixtureSubscription[];
}

function appEnvOf(env: Env): string | undefined {
  return env.APP_ENV?.trim() || env.NEXT_PUBLIC_APP_ENV?.trim() || undefined;
}

/** True when `env` is a local rehearsal's billing env (the test app env the local fake needs). */
export function isLocalBillingEnv(env: Env): boolean {
  return appEnvOf(env) === "test";
}

/** Which mode the environment selects, with the guards above. Pure. */
export function reconcileMode(env: Env, argv: readonly string[]): { mode: "local" | "window"; host: string } {
  const app = appEnvOf(env);
  if (app === "test") return { mode: "local", host: "the local billing fake (loopback only)" };
  if (app !== "production") throw new ProviderConfigError(`the reconcile reads the production provider in the window (APP_ENV=production) or the local fake (APP_ENV=test); app env is ${app ?? "unset"}`);
  if (!argv.includes(WINDOW_CONSENT_FLAG)) throw new LaunchGuardError(`refusing: a live provider read needs ${WINDOW_CONSENT_FLAG} (stage B, the owner's launch shell)`);
  return { mode: "window", host: "the provider's production API" };
}

/** A fetch that refuses every non-loopback host (the local mode's guarantee: nothing leaves the machine). */
export function loopbackOnlyFetch(inner: typeof fetch): typeof fetch {
  return ((input: RequestInfo | URL, init?: RequestInit) => {
    const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const host = new URL(href).hostname;
    if (!isLoopbackHost(host)) return Promise.reject(new LaunchGuardError(`refusing: a local reconcile read of ${host} (loopback only)`));
    return inner(input, init);
  }) as typeof fetch;
}

/** The reconcile provider over the web app's billing registry. */
export async function openReconcileProvider(env: Env = process.env, argv: readonly string[] = process.argv): Promise<ReconcileProvider> {
  const { mode, host } = reconcileMode(env, argv);
  const { billingProvider } = await import("../../../lib/billing/providers");
  const original = globalThis.fetch;
  // The adapter takes its fetch when it is built: build it under the loopback-only fetch in local mode.
  if (mode === "local") globalThis.fetch = loopbackOnlyFetch(original);
  let provider: ReturnType<typeof billingProvider>;
  try {
    provider = billingProvider(env);
  } catch (err) {
    throw new ProviderConfigError(`the billing provider configuration is refused: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    globalThis.fetch = original;
  }
  if (!provider) throw new ProviderConfigError("the billing provider is not configured (its access token is not set; value never printed)");
  const p = provider;
  return {
    id: p.info.id,
    mode,
    host,
    spacingMs: RECONCILE_SPACING_MS,
    retrieve: (subscriptionId) => p.retrieveSubscription(subscriptionId),
  };
}

// ── stage A: the local fake (the one provider-specific module, loaded only here) ──────────────────────────────────

/** The registry line of the launch tools' local stand-in (the provider's e2e fake on the upstream mock). */
const localFake = () => import("./local-billing-polar");

/** The env that points the billing adapter at the local fake on `base` (loopback only). */
export async function localBillingEnv(base: string, shell: Env): Promise<Record<string, string>> {
  return (await localFake()).localEnv(base, shell);
}

/** Seeds the local fake with the synthetic provider view; returns how many subscriptions were seeded. */
export async function seedLocalBilling(base: string, fixtureFile: string, fetchImpl?: typeof fetch): Promise<number> {
  return (await localFake()).seed(base, fixtureFile, fetchImpl);
}

/** The provider name the upstream mock logs the local fake's API requests under (tests count them). */
export async function localBillingRequestProvider(): Promise<string> {
  return (await localFake()).LOCAL_FAKE_PROVIDER;
}

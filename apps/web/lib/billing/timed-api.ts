// `billing.provider.latency_ms{call, ok}` (phase-10 plan §10.2; FIX-1 verify-1 M10): every async method of the billing
// provider is timed, success or failure, under its method name (`listOrders`, `changePlan`, …). Pure: the recorder is
// injected (production records through lib/p10/metrics.server.ts `recordBillingProviderLatency`). Provider-neutral: it
// wraps whatever object it is given.
import type { BillingProvider } from "./providers/types";

export type LatencyRecorder = (call: string, ms: number, ok: boolean) => void;

/**
 * Wraps the named methods (default: every function) so each call records its latency. Methods outside `only` (and every
 * non-function value) pass through untouched, so synchronous methods stay synchronous.
 */
export function timedProviderApi<T extends object>(
  api: T,
  record: LatencyRecorder,
  now: () => number = () => performance.now(),
  only?: ReadonlySet<string>,
): T {
  const out = {} as Record<string, unknown>;
  for (const [name, value] of Object.entries(api)) {
    if (typeof value !== "function" || (only && !only.has(name))) {
      out[name] = typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(api) : value;
      continue;
    }
    out[name] = async (...args: unknown[]) => {
      const started = now();
      try {
        const result = await (value as (...a: unknown[]) => Promise<unknown>).apply(api, args);
        record(name, Math.max(0, Math.round(now() - started)), true);
        return result;
      } catch (err) {
        record(name, Math.max(0, Math.round(now() - started)), false);
        throw err;
      }
    };
  }
  return out as T;
}

/** The provider methods that reach the provider (the rest are pure: catalogue lookups, webhook verification, mapping). */
export const PROVIDER_CALLS: ReadonlySet<string> = new Set<keyof BillingProvider & string>([
  "createCheckout",
  "retrieveCheckout",
  "findCustomerByRef",
  "updateCustomerEmail",
  "deleteCustomer",
  "listSubscriptions",
  "retrieveSubscription",
  "scheduleCancel",
  "undoScheduledCancel",
  "cancelNow",
  "changePlan",
  "cancelPlanChange",
  "deferRenewal",
  "setProviderPause",
  "listOrders",
  "retrieveOrder",
  "ordersOfCheckout",
  "invoiceUrl",
  "listPaymentMethods",
  "refund",
  "portalSession",
]);

/** The provider with every network call timed (`billing.provider.latency_ms`); idempotent. */
export function timedBillingProvider(provider: BillingProvider, record: LatencyRecorder, now?: () => number): BillingProvider {
  if (TIMED.has(provider)) return provider;
  const timed = timedProviderApi(provider, record, now, PROVIDER_CALLS);
  TIMED.add(timed);
  return timed;
}

const TIMED = new WeakSet<object>();

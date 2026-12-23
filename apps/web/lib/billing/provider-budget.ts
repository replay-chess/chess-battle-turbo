// The global provider-call budget (security review M4; contract PROVIDER_CALL_BUDGET, 250 / 60 s). Every user-facing
// provider call (activation, refresh, portal, card, invoices, billing details, checkout create, the membership actions)
// spends one from a single key shared by every member, checked BEFORE the call, so a handful of accounts cannot use up
// the organization's provider quota that members' checkouts, the webhook's own calls and the reconcile need.
//
// Store: the app's Postgres fixed-window limiter (lib/rate-limit-db.ts, the same store as checkout's 6 / 60 s), in its
// `global` mode: one row (`rl:billing-provider-calls:g`) in the UNLOGGED burst table, so every Vercel instance shares
// the count. Like every limit there it fails open on a database error (a limiter outage never blocks a payment).
//
// Not counted (they keep the other half of the quota): the billing webhook, the reconcile cron, account deletion, the
// worker's internal hops (pause edge, customer sync) and the Clerk webhook's email sync. Those take the provider from
// `meteredBillingProvider()` / `requireBillingApi({ budget: false })`, never through this wrapper.
//
// Provider-neutral: it wraps whatever adapter it is given (the PROVIDER_CALLS methods only; pure methods stay sync).
import { PROVIDER_CALL_BUDGET } from "@repo/contracts/http/billing";
import { ApiError } from "@/lib/api/api-error";
import { exemptWrites } from "@/lib/api/timing";
import { checkRateLimit, type RateLimitDecision } from "@/lib/rate-limit-db";
import { PROVIDER_CALLS } from "./timed-api";
import type { BillingProvider } from "./providers/types";

/** Spends one from the budget: allowed, or the wait. */
export type BudgetCheck = () => Promise<RateLimitDecision>;

// The limiter's upsert is the wrapper's own statement, like route()'s limiter: it never counts as a GET's write.
const defaultCheck: BudgetCheck = () => exemptWrites(() => checkRateLimit([PROVIDER_CALL_BUDGET], {}));

const BUDGETED = new WeakSet<object>();

/** The 429 a spent budget answers (the route envelope sends Retry-After). */
export function budgetSpent(decision: Pick<RateLimitDecision, "retryAfterSec" | "bucket">): ApiError {
  return new ApiError("rate_limited", {
    message: "Our payment provider is busy. Try again shortly.",
    retryAfterSec: Math.max(1, decision.retryAfterSec),
    details: { bucket: decision.bucket ?? PROVIDER_CALL_BUDGET.bucket },
  });
}

/** The provider with every network call spending one from the global budget first; idempotent. */
export function budgetedBillingProvider(provider: BillingProvider, check: BudgetCheck = defaultCheck): BillingProvider {
  if (BUDGETED.has(provider)) return provider;
  const out = {} as Record<string, unknown>;
  for (const [name, value] of Object.entries(provider)) {
    if (typeof value !== "function" || !PROVIDER_CALLS.has(name)) {
      out[name] = typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(provider) : value;
      continue;
    }
    out[name] = async (...args: unknown[]) => {
      const decision = await check();
      if (!decision.allowed) throw budgetSpent(decision);
      return (value as (...a: unknown[]) => Promise<unknown>).apply(provider, args);
    };
  }
  BUDGETED.add(out);
  return out as unknown as BillingProvider;
}

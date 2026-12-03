import DodoPayments from "dodopayments"

// The legacy direct client (Phase 0 routes; P10's membership routes use the provider seam lib/billing/dodo-api.ts).
// Built on first use, not at import: the P10 route() files that keep these legacy handlers for `account-v3` off are
// imported by the contract tests in an environment without DODO_PAYMENTS_API_KEY, where the SDK constructor throws.
let client: DodoPayments | undefined

function instance(): DodoPayments {
  client ??= new DodoPayments({
    bearerToken: process.env.DODO_PAYMENTS_API_KEY,
    environment:
      process.env.DODO_PAYMENTS_ENVIRONMENT === "live_mode"
        ? "live_mode"
        : "test_mode",
  })
  return client
}

export const dodo: DodoPayments = new Proxy({} as DodoPayments, {
  get(_target, prop) {
    const value = Reflect.get(instance(), prop) as unknown
    return typeof value === "function" ? (value as (...args: unknown[]) => unknown).bind(instance()) : value
  },
})

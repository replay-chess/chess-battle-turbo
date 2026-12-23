// The pricing demo states (a plain module: the server page validates `?state=` with it; a value exported from the
// "use client" demo would reach the server as a client reference, not an array).
export const PRICING_DEMO_STATES = [
  "logged_out",
  "logged_in",
  "required",
  "member",
  "checkout_failed",
  "lifetime",
  "lifetime_pending",
  "trial_used",
  "payment_issue",
  "ended",
  "already_member",
  "resolving",
  "pending",
  "not_configured",
  "trial_member",
  "admin",
] as const;
export type PricingDemoState = (typeof PRICING_DEMO_STATES)[number];

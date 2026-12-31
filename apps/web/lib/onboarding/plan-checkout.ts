// The Plan step's client-side constants (phase-04 plan §4.6): what the client component reads itself. No billing
// catalogue or copy imports: the per-plan strings (headline, card, timeline, terms line) are formatted on the server
// (plan-view.ts planStepViews) and passed as props, so the step's chunk does not carry lib/billing/copy.ts or
// activation-copy.ts (plan §9.6: the step's First Load JS ≤ 140 kB; ci-resume, bundle budgets).

export const CTA_LOADING = "Opening secure checkout…";

/**
 * The plan card's rows (tester 6c9fb11e 1d): what /pricing says (copy.ts PLAN_FEATURE_ROWS), never "Unlimited questions":
 * the coach has a fair-use cap (phase-11 plan D22).
 */
export const PLAN_STEP_FEATURES: readonly string[] = [
  "Analysis of every Chess.com game you play",
  "Your recurring mistakes, found and ranked",
  "Daily puzzles built from your own mistakes",
  "Ask the coach about any move, fair use applies",
];

export type PlanBanner = { tone: "bad" | "info"; text: string; testId: string };

/** What a checkout start error shows (§4.6 Actions). `retry` = the banner offers Retry (the request id with it). */
export type CheckoutErrorView =
  | { kind: "unavailable"; text: string }
  | { kind: "retry"; text: string }
  | { kind: "countdown" }
  | { kind: "navigate"; to: "done" | "portal" };

export function checkoutErrorView(code: string): CheckoutErrorView {
  switch (code) {
    case "already_subscribed":
      return { kind: "navigate", to: "done" };
    case "payment_update_required":
      return { kind: "navigate", to: "portal" };
    case "not_configured":
      return { kind: "unavailable", text: "This plan is not available right now." };
    case "rate_limited":
      return { kind: "countdown" };
    default:
      return { kind: "retry", text: "Couldn't open checkout. Nothing was charged." };
  }
}

// The member rule: who may open a member route (play, train, learn, coach, tournaments). One rule for every reader:
// the server's `entitlement.member` (route({ auth: "member" }), requireMemberPage, GET /api/me), the claim-based
// redirects (landing, auth pages, onboarding) and the public pages' entry CTAs (the client hint's visitor kind), so a
// CTA never sends someone to /pricing for a page the route would open for them (fix-r23 A: with the paywall off a
// signed-in user without a plan was offered "Start 7-day Free Trial" for a legend game the route started directly).
//
// Pure and dependency-free: it sits in every public island's chunk through lib/auth/client-hint.ts.

/** The facts the rule reads, for a signed-in viewer. */
export type MemberAccessFacts = {
  /** Billing truth: an active plan, trial or lifetime purchase. */
  entitled: boolean;
  /** Role ADMIN. */
  admin: boolean;
  /** The paywall is on (BILLING_PAYWALL is not "off"). */
  paywall: boolean;
};

/** A signed-in viewer may open member routes when entitled, an admin, or while the paywall is off. */
export function hasMemberAccess(f: MemberAccessFacts): boolean {
  return f.entitled || f.admin || !f.paywall;
}

/** BILLING_PAYWALL parsed: anything but "off" (case and spaces ignored) keeps the paywall on. */
export function paywallOnFrom(raw: string | null | undefined): boolean {
  return raw?.trim().toLowerCase() !== "off";
}

/**
 * The paywall switch as this build saw it, for client code (the public CTAs read no request). next.config.js inlines
 * BILLING_PAYWALL into `process.env.RC_BUILD_BILLING_PAYWALL`; server code reads BILLING_PAYWALL itself. On Vercel any
 * environment change takes a new deployment, so the two agree; where they could differ (a local `next start` with a
 * changed env) the route still decides and only the label is stale.
 */
// Not a deploy variable: a constant next.config.js inlines from BILLING_PAYWALL (in turbo's globalEnv), so turbo never sees it.
// eslint-disable-next-line turbo/no-undeclared-env-vars
export const BUILD_PAYWALL_ON: boolean = paywallOnFrom(process.env.RC_BUILD_BILLING_PAYWALL);

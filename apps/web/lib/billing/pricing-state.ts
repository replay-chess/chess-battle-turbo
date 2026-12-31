// Pricing state (phase-11 plan §8.1; boards V3Pricing, V3PaywallHard, V3iPhonePricing, V3iPadPricing). Pure and
// client-safe: no React, no I/O, no zod (the viewer type is a type-only import). `derivePricingState()` turns the
// session, the viewer (`GET /api/me`) and the query string into the board state the page draws, as `{ base, banner }`;
// `pricingCta()` picks what the plan column's button does. pricing-state.test.ts covers every row of §8.1.
//
// Rules the table leaves implicit (recorded in the WP-A hand-back):
// - `checkout_failed` outranks `required`/`ended` (it is the `alert` the visitor must see first);
// - a payment issue outranks `already_member` and, for a viewer who is not entitled, `ended` (the fix is the portal);
// - while Clerk or `/api/me` is resolving, the cookie hint decides whether the CTA is a skeleton (signed in) or the
//   signed-out CTA, so a signed-out visitor never sees a skeleton;
// - on an error the signed-out CTA is kept (never claim "member" on error, CDL §6.2 rule 2);
// - `?portal=unavailable` (GET /api/customer-portal found no billing account, tester F1) is the banner of any resolved
//   signed-in viewer, second only to `checkout_failed`; a member without a portal is offered the support line, never
//   the portal route (`pricingCta` kind `billing_support`).
import { memberManageBilling } from "./manage-billing";
import { pagelessSettings } from "@/lib/p11/settings-adapter";
import type { Entitlement, MeUser } from "@repo/contracts/http/me";
import { BILLING_BY_SUPPORT, LIFETIME_COPY, renewalPhrase } from "./copy";
import { BILLING_PLANS, DEFAULT_PLAN, LIFETIME_PRODUCT, formatPrice, isPlanKey, type PlanKey } from "./plans";

/**
 * `lifetime`: the member holds the one-time lifetime purchase (DESIGN "Lifetime"). `free`: the paywall is off and the
 * viewer holds no plan (fix-r23 B): membership is free for now, so the page shows no plan price as theirs, no Manage
 * Billing and nothing to buy.
 */
export type PricingBase = "logged_out" | "logged_in" | "trial_used" | "member" | "lifetime" | "free";
export type PricingBanner = null | "required" | "checkout_failed" | "payment_issue" | "ended" | "already_member" | "portal_unavailable";
export type MeStatus = "idle" | "loading" | "error" | "success";

/** The part of the viewer the pricing page reads (`MeData` satisfies it). */
export type PricingViewer = {
  user: Pick<MeUser, "role" | "onboarded">;
  entitlement: Pick<
    Entitlement,
    | "state"
    | "entitled"
    | "paywall"
    | "planKey"
    | "interval"
    | "priceCents"
    | "currentPeriodEnd"
    | "cancelAtPeriodEnd"
    | "trial"
    | "paymentIssue"
    | "hasBillingPortal"
  >;
};

export type PricingQuery = {
  reason?: string | null;
  checkout?: string | null;
  status?: string | null;
  plan?: string | null;
  /** `unavailable`: GET /api/customer-portal had no billing account to open (tester F1). */
  portal?: string | null;
};

export type PricingStateInput = {
  /** Clerk's answer, or the cookie hint while Clerk loads. */
  signedIn: boolean;
  me: PricingViewer | null;
  meStatus: MeStatus;
  query: PricingQuery;
  /** The base drawn before this render (kept while the viewer resolves). */
  previous?: PricingBase;
};

export type PricingState = {
  base: PricingBase;
  banner: PricingBanner;
  plan: PlanKey;
  /** The viewer is still loading: the CTA area shows its skeleton (fixed height, no layout shift). */
  resolving: boolean;
  /** Admin or `BILLING_PAYWALL=off`: the member view with a dev tag (plan §8.1 last line). */
  devTag: "admin" | "paywall_off" | null;
};

/** States whose plan the viewer currently holds (Entitlement.state). */
const ENTITLED_STATES: ReadonlySet<string> = new Set(["member", "trial", "grace", "cancelling"]);

/** `?plan=` when it names a plan, else the design default (monthly, `DEFAULT_PLAN`). */
export function planFromQuery(raw: string | null | undefined): PlanKey {
  return isPlanKey(raw) ? raw : DEFAULT_PLAN;
}

/** `checkout=failed`, or an old provider return's `status=failed`. */
export function checkoutFailed(query: PricingQuery): boolean {
  return query.checkout === "failed" || query.status === "failed";
}

/** The banner a visitor without a resolved viewer gets (signed out, loading, error): `ended` needs a session. */
function anonymousBanner(query: PricingQuery): PricingBanner {
  if (checkoutFailed(query)) return "checkout_failed";
  if (query.reason === "required") return "required";
  return null;
}

/** True when the viewer holds a plan by billing truth (the entitlement's state, or its `entitled` flag). */
function holdsPlan(e: PricingViewer["entitlement"]): boolean {
  return e.entitled || ENTITLED_STATES.has(e.state);
}

/** The member base of a viewer who holds a plan: the lifetime purchase, or a subscription. */
function memberBase(e: PricingViewer["entitlement"]): "member" | "lifetime" {
  return e.planKey === "lifetime" ? "lifetime" : "member";
}

export function derivePricingState(input: PricingStateInput): PricingState {
  const state = deriveBaseState(input);
  // The portal notice answers the visitor's own click, so it shows over the page's other banners (a failed checkout,
  // the alert, stays first). Only for a resolved signed-in viewer: signed out, the route answers 401, not this.
  if (input.query.portal === "unavailable" && input.signedIn && input.meStatus === "success" && input.me && state.banner !== "checkout_failed") {
    return { ...state, banner: "portal_unavailable" };
  }
  return state;
}

function deriveBaseState(input: PricingStateInput): PricingState {
  const { signedIn, me, meStatus, query } = input;
  const plan = planFromQuery(query.plan);
  const anonymous = (base: PricingBase, resolving: boolean): PricingState => ({
    base,
    banner: anonymousBanner(query),
    plan,
    resolving,
    devTag: null,
  });

  if (!signedIn) return anonymous("logged_out", false);
  if (meStatus === "error") return anonymous("logged_out", false);
  if (meStatus !== "success" || !me) return anonymous(input.previous ?? "logged_out", true);

  const e = me.entitlement;
  const stale402 = query.reason === "required" || query.reason === "ended";

  // BILLING_PAYWALL=off and no plan held (fix-r23 B): everything is open and free; no plan of theirs to show.
  if (e.paywall === false && !holdsPlan(e)) {
    return { base: "free", banner: stale402 ? "already_member" : null, plan, resolving: false, devTag: null };
  }

  // Admin and BILLING_PAYWALL=off: route() lets them through, so the page shows the member view with a dev tag.
  if (me.user.role === "admin" || e.paywall === false) {
    return {
      base: holdsPlan(e) ? memberBase(e) : "member",
      banner: e.paymentIssue ? "payment_issue" : stale402 ? "already_member" : null,
      plan,
      resolving: false,
      devTag: me.user.role === "admin" ? "admin" : "paywall_off",
    };
  }

  if (holdsPlan(e)) {
    return {
      base: memberBase(e),
      banner: e.paymentIssue ? "payment_issue" : stale402 ? "already_member" : null,
      plan,
      resolving: false,
      devTag: null,
    };
  }

  if (e.trial.eligible === false) {
    let banner: PricingBanner = null;
    if (checkoutFailed(query)) banner = "checkout_failed";
    else if (e.paymentIssue) banner = "payment_issue";
    else if (e.state === "lapsed" || query.reason === "ended") banner = "ended";
    else if (query.reason === "required") banner = "required";
    return { base: "trial_used", banner, plan, resolving: false, devTag: null };
  }

  let banner: PricingBanner = null;
  if (checkoutFailed(query)) banner = "checkout_failed";
  else if (query.reason === "required") banner = "required";
  return { base: "logged_in", banner, plan, resolving: false, devTag: null };
}

/** True for the two bases that draw the membership summary instead of the plan CTA. */
export function isMemberBase(base: PricingBase): base is "member" | "lifetime" {
  return base === "member" || base === "lifetime";
}

/** The bases whose plan column is a summary (the plan held, or free for now) instead of the plan price and its CTA. */
export function showsSummary(base: PricingBase): base is "member" | "lifetime" | "free" {
  return isMemberBase(base) || base === "free";
}

export type PricingCta =
  /** Signed out: the sign-up page (the trial starts after the account exists). */
  | { kind: "sign_up"; href: string; label: string; trial: true }
  /** Signed in and onboarded, not a member: POST /api/checkout. */
  | { kind: "checkout"; label: string; trial: boolean }
  /** Signed in, not onboarded: the onboarding plan step (pub Q18). */
  | { kind: "onboarding"; href: string; label: string; trial: boolean }
  /** Member (subscription or lifetime): Manage Billing (the portal route, or the membership page with `account-v3`). */
  | { kind: "manage"; href: string; label: string; external: boolean }
  /** Member without a billing portal (no provider customer; tester F1): who handles billing, instead of a dead link. */
  | { kind: "billing_support"; line: string }
  /** Paywall off, no plan (fix-r23 B): nothing to buy or manage; on to the page they came for, or home. */
  | { kind: "open"; href: string; label: string }
  /** Viewer still resolving. */
  | { kind: "skeleton" };

/**
 * fix-r28: the sign-up source the pricing page hands on. A visitor who came from a shared review (`/r/<code>` links to
 * `/pricing?source=share`) keeps `share` through to sign-up, so `account_created.signup_source` says where the account
 * came from; everything else is `pricing`. Only this one value is taken from the query, never an arbitrary string.
 */
export type PricingSignupSource = "pricing" | "share";
export function pricingSignupSource(raw: string | null | undefined): PricingSignupSource {
  return raw === "share" ? "share" : "pricing";
}

export const TRIAL_CTA_LABEL = "Start 7-day free trial";
export const PAID_CTA_LABEL = "Start Coaching";
/**
 * The plan column's call to action. `redirectUrl` is the already-validated return path (never a raw query value):
 * it rides to sign-up so the visitor comes back to it after the trial starts. A member's Manage Billing is the adapter
 * in ./manage-billing.ts (`accountV3`: Settings › Membership), or the support line when it could only bounce.
 */
export function pricingCta(
  state: PricingState,
  me: PricingViewer | null,
  redirectUrl: string | null,
  opts: { accountV3?: boolean; signupSource?: PricingSignupSource } = {},
): PricingCta {
  if (state.resolving) return { kind: "skeleton" };
  if (state.base === "free") return redirectUrl ? { kind: "open", href: redirectUrl, label: "Continue" } : { kind: "open", href: "/home", label: "Go to Home" };
  if (isMemberBase(state.base)) {
    const manage = memberManageBilling(opts.accountV3 === true, me?.entitlement.hasBillingPortal !== false);
    return manage ? { kind: "manage", href: manage.href, label: "Manage Billing", external: manage.external } : { kind: "billing_support", line: BILLING_BY_SUPPORT };
  }
  if (state.base === "logged_out") {
    const params = new URLSearchParams({ plan: state.plan, source: opts.signupSource ?? "pricing" });
    if (redirectUrl) params.set("redirect_url", redirectUrl);
    return { kind: "sign_up", href: `/sign-up?${params.toString()}`, label: TRIAL_CTA_LABEL, trial: true };
  }
  const trial = state.base === "logged_in";
  const label = trial ? TRIAL_CTA_LABEL : PAID_CTA_LABEL;
  if (me && !me.user.onboarded) return { kind: "onboarding", href: `/onboarding?plan=${state.plan}`, label, trial };
  return { kind: "checkout", label, trial };
}

/**
 * The lifetime offer under the plan comparison (owner decision with the billing provider move: US$200 once, no trial,
 * no renewals). A lifetime member sees that they have it and no buy button; an entitled subscriber may buy it (the
 * subscription is cancelled now and the unused days of its last payment refunded, DESIGN "Lifetime"); everyone else
 * sees it beside the trial offer. The checkout is the same `POST /api/checkout` with plan `lifetime`.
 */
export type LifetimeOffer =
  | { kind: "skeleton" }
  /** Paywall off, no plan (fix-r23 B): membership is free for now, so nothing is on sale. */
  | { kind: "none" }
  | { kind: "owned"; label: string }
  | { kind: "sign_up"; href: string; label: string; note: string }
  | { kind: "onboarding"; href: string; label: string; note: string }
  | { kind: "checkout"; label: string; note: string };

export function lifetimeOffer(state: PricingState, me: PricingViewer | null, redirectUrl: string | null, signupSource: PricingSignupSource = "pricing"): LifetimeOffer {
  if (state.resolving) return { kind: "skeleton" };
  if (state.base === "lifetime") return { kind: "owned", label: LIFETIME_COPY.owned };
  if (state.base === "free") return { kind: "none" };
  const label = LIFETIME_COPY.cta;
  if (state.base === "logged_out") {
    const params = new URLSearchParams({ plan: "lifetime", source: signupSource });
    if (redirectUrl) params.set("redirect_url", redirectUrl);
    return { kind: "sign_up", href: `/sign-up?${params.toString()}`, label, note: LIFETIME_COPY.noTrial };
  }
  const plan = me?.entitlement.planKey;
  const subscriber = state.base === "member" && (plan === "monthly" || plan === "yearly");
  const note = subscriber ? LIFETIME_COPY.switchNote : LIFETIME_COPY.noTrial;
  if (me && !me.user.onboarded) return { kind: "onboarding", href: "/onboarding?plan=lifetime", label, note };
  return { kind: "checkout", label, note };
}

/** The checkout `source` for this page view (CT http/billing CHECKOUT_SOURCES). */
export function pricingCheckoutSource(state: PricingState): "pricing" | "paywall" | "renew" {
  if (state.banner === "ended") return "renew";
  if (state.banner === "required") return "paywall";
  return "pricing";
}

export type PricingHeadline = { h1: string; sub: string };

/** h1 and sub-line (V3Pricing `{{sub}}`): the trial copy until the trial is used, the member heading for members. */
export function pricingHeadline(base: PricingBase): PricingHeadline {
  if (base === "free") return { h1: "Free for now", sub: FREE_FOR_NOW.sub };
  if (base === "lifetime") return { h1: "Your membership", sub: "Lifetime access, everything included. Nothing renews." };
  if (isMemberBase(base)) return { h1: "Your membership", sub: "One membership, everything included. Cancel any time." };
  if (base === "trial_used") return { h1: "Coaching built from your own games.", sub: "One membership, everything included. Cancel any time." };
  return {
    h1: "Coaching built from your own games.",
    sub: "7 days free, then one membership with everything included. Cancel any time.",
  };
}

/** The note under a paid (no trial) CTA. */
export const TRIAL_USED_NOTE = "Your free trial has been used. Billing starts today.";

/**
 * Paths that only hold a dynamic segment and have no page of their own (`/game/<ref>` has a page, `/game` does not).
 * pricing-state.test.ts checks every entry against the app directory, so a new index page shows up there.
 */
export const NO_INDEX_PAGE: ReadonlySet<string> = new Set([
  "/game",
  "/join",
  "/join-tournament",
  "/position",
  "/review",
  "/tournament",
  "/train/session",
  "/blog/author",
  "/blog/category",
  "/analysis",
  "/r",
  // Phases 8 and 9 (merged after Phase 11 was built).
  "/learn/lessons",
  "/learn/openings/drill",
  "/legacy/position",
  "/openings/eco",
  "/play/friend",
  "/play/legend",
  "/s",
  "/og/challenge",
  "/og/position",
  // Phase 10: /profile became a page (307 to /@{username}); /u/{username} and /p/{username} (the /@ rewrites) have none.
  "/u",
  "/p",
  // Phase 12: /t/{slug} (the v3 tournament pages) has no /t page.
  "/t",
]);

/**
 * The nearest parent page of a return path for the required banner's "Go back" (`/train/bank/session` → `/train/bank`; `/play/legend/x` → `/play`, since `/play/legend` is not a page;
 * `/play` → `/`; `/review/<ref>` → `/`, since `/review` is not a page: FIX-1, verify-1 UI m2). Null when there is no
 * safe return path (the island then calls `history.back()`).
 */
export function goBackHref(redirectUrl: string | null, opts: { accountV3?: boolean } = {}): string | null {
  if (!redirectUrl) return null;
  // P10-WP5 swap (lib/p11/settings-adapter.ts): /settings is a page exactly when `account-v3` is on for the viewer.
  const pageless = pagelessSettings(opts.accountV3 === true);
  const pathname = redirectUrl.split(/[?#]/)[0] ?? "";
  const parts = pathname.split("/").filter(Boolean);
  if (parts.length === 0) return null;
  for (let n = parts.length - 1; n > 0; n--) {
    const parent = `/${parts.slice(0, n).join("/")}`;
    if (!NO_INDEX_PAGE.has(parent) && !pageless.has(parent)) return parent;
  }
  return "/";
}

/** The paywall-off copy (fix-r23 B): plain, no price, no promise about when or what billing will be. */
export const FREE_FOR_NOW = {
  tag: "Free for now",
  line: "Everything is included. There is nothing to pay.",
  sub: "Membership is free for now. Everything is included and there is nothing to pay.",
} as const;

/** The plan column of the `free` base: no price of theirs, the tag says why. */
export function freeForNowSummary(): MembershipSummary {
  return { price: "Free", per: "for now", line: FREE_FOR_NOW.line, note: null, tag: FREE_FOR_NOW.tag };
}

export type MembershipSummary = {
  /** "$5" / "$50" / "$200" (the price the member pays, from the entitlement when known). */
  price: string;
  /** "/ month", "/ year" or "once" (lifetime). */
  per: string;
  /** "Monthly · renews 12 Nov" ("· renewal being confirmed" once the end has passed), "Lifetime · paid once", "Trial · 5 days left". */
  line: string;
  /** Trials only: "First charge $5 on 6 Nov". */
  note: string | null;
  /** The column's tag; default "Your plan" (the `free` base: "Free for now"). */
  tag?: string;
};

/**
 * The member column (V3Pricing `member`; plan S2 `member`; and the lifetime purchase): the plan the viewer holds, its renewal (or end)
 * date, and during a trial the days left and the first charge (`trialMembershipCopy`). `formatDate` renders a date as
 * "12 Nov" in the viewer's zone (the island runs on the client only). The renewal follows the profile's rule
 * (copy.ts renewalPhrase, tester F3): a period end already past is "renewal being confirmed" / "ending now".
 */
export function membershipSummary(
  e: PricingViewer["entitlement"],
  formatDate: (iso: string) => string | null,
  now: number = Date.now(),
): MembershipSummary {
  if (e.planKey === "lifetime") {
    // Nothing renews: no date, no trial line (lifetime has no trial).
    return { price: formatPrice(e.priceCents ?? LIFETIME_PRODUCT.priceCents), per: LIFETIME_COPY.per, line: "Lifetime · paid once", note: null };
  }
  const yearly = e.interval === "year" || e.planKey === "yearly";
  const cents = e.priceCents ?? (yearly ? BILLING_PLANS.yearly.priceCents : BILLING_PLANS.monthly.priceCents);
  const price = formatPrice(cents);
  const per = yearly ? "/ year" : "/ month";
  const renewal = renewalPhrase(e.currentPeriodEnd, e.cancelAtPeriodEnd, formatDate, now);
  const when = renewal ? ` · ${renewal}` : "";
  if (e.trial.active && e.trial.daysLeft !== null) {
    const ends = e.trial.endsAt ? formatDate(e.trial.endsAt) : null;
    const days = e.trial.daysLeft;
    return {
      price,
      per,
      line: `Trial · ${days} day${days === 1 ? "" : "s"} left`,
      note: ends ? (e.cancelAtPeriodEnd ? `Trial ends ${ends}. You won't be charged.` : `First charge ${price} on ${ends}`) : null,
    };
  }
  return { price, per, line: `${yearly ? "Yearly" : "Monthly"}${when}`, note: null };
}

/** The ended banner's date ("12 Nov"), from the end of the last paid period; null when unknown. */
export function endedOnLabel(e: PricingViewer["entitlement"] | null | undefined, formatDate: (iso: string) => string | null): string | null {
  return e?.currentPeriodEnd ? formatDate(e.currentPeriodEnd) : null;
}

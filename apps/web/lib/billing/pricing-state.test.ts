import { existsSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  derivePricingState,
  endedOnLabel,
  membershipSummary,
  goBackHref,
  lifetimeOffer,
  NO_INDEX_PAGE,
  planFromQuery,
  pricingCheckoutSource,
  pricingCta,
  pricingSignupSource,
  pricingHeadline,
  freeForNowSummary,
  showsSummary,
  type PricingStateInput,
  type PricingViewer,
} from "./pricing-state";

type Ent = PricingViewer["entitlement"];

const NO_TRIAL: Ent["trial"] = { active: false, used: false, endsAt: null, daysLeft: null, eligible: true };

function viewer(e: Partial<Ent> = {}, user: Partial<PricingViewer["user"]> = {}): PricingViewer {
  return {
    user: { role: "user", onboarded: true, ...user },
    entitlement: {
      state: "none",
      entitled: false,
      paywall: true,
      planKey: null,
      interval: null,
      priceCents: null,
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
      trial: NO_TRIAL,
      paymentIssue: null,
      hasBillingPortal: true,
      ...e,
    },
  };
}

const MEMBER: Partial<Ent> = { state: "member", entitled: true, planKey: "monthly", interval: "month", priceCents: 500, currentPeriodEnd: "2026-12-12T00:00:00.000Z", trial: { ...NO_TRIAL, used: true, eligible: false } };
// The lifetime purchase (DESIGN "Lifetime"): entitled, no period end, no interval.
const LIFETIME: Partial<Ent> = { ...MEMBER, planKey: "lifetime", interval: null, priceCents: 20000, currentPeriodEnd: null };
const TRIAL_USED: Partial<Ent> = { state: "none", trial: { ...NO_TRIAL, used: true, eligible: false } };
const LAPSED: Partial<Ent> = { state: "lapsed", currentPeriodEnd: "2026-11-09T00:00:00.000Z", trial: { ...NO_TRIAL, used: true, eligible: false } };
const ISSUE: Ent["paymentIssue"] = { state: "banner", accessEndsAt: "2026-11-23T00:00:00.000Z", accessEndsAtLabel: "Nov 23" };

function run(input: Partial<PricingStateInput>) {
  return derivePricingState({ signedIn: true, me: null, meStatus: "success", query: {}, ...input });
}

describe("derivePricingState (plan §8.1)", () => {
  it("not signed in → logged_out; required / checkout_failed banners; never ended", () => {
    assert.deepEqual(run({ signedIn: false }), { base: "logged_out", banner: null, plan: "monthly", resolving: false, devTag: null });
    assert.equal(run({ signedIn: false, query: { reason: "required" } }).banner, "required");
    assert.equal(run({ signedIn: false, query: { checkout: "failed" } }).banner, "checkout_failed");
    assert.equal(run({ signedIn: false, query: { status: "failed" } }).banner, "checkout_failed", "status=failed alias");
    assert.equal(run({ signedIn: false, query: { reason: "ended" } }).banner, null, "ended needs a session");
    assert.equal(run({ signedIn: false, query: { reason: "required", checkout: "failed" } }).banner, "checkout_failed");
  });

  it("signed in, viewer loading → the previous base (or logged_out) with resolving", () => {
    assert.deepEqual(run({ meStatus: "loading" }), { base: "logged_out", banner: null, plan: "monthly", resolving: true, devTag: null });
    assert.equal(run({ meStatus: "idle" }).resolving, true);
    assert.equal(run({ meStatus: "loading", previous: "member" }).base, "member");
    assert.equal(run({ meStatus: "loading", query: { reason: "required" } }).banner, "required");
  });

  it("signed in, viewer error → the signed-out CTA, never member", () => {
    const s = run({ meStatus: "error", me: viewer(MEMBER), previous: "member" });
    assert.equal(s.base, "logged_out");
    assert.equal(s.resolving, false);
    assert.equal(run({ meStatus: "error", query: { checkout: "failed" } }).banner, "checkout_failed");
  });

  it("lifetime and entitled → lifetime (also for an admin); already_member on a stale 402", () => {
    assert.equal(run({ me: viewer(LIFETIME) }).base, "lifetime");
    assert.equal(run({ me: viewer(LIFETIME) }).banner, null);
    assert.equal(run({ me: viewer(LIFETIME), query: { reason: "required" } }).banner, "already_member");
    assert.equal(run({ me: viewer(LIFETIME, { role: "admin" }) }).base, "lifetime");
    assert.equal(run({ me: viewer({}, { role: "admin" }) }).base, "member", "an admin without a plan keeps the member view");
  });

  it("entitled (member, trial, grace, cancelling) → member; already_member on a stale 402; payment_issue first", () => {
    for (const state of ["member", "trial", "grace", "cancelling"] as const) {
      assert.equal(run({ me: viewer({ ...MEMBER, state }) }).base, "member", state);
    }
    assert.equal(run({ me: viewer(MEMBER), query: { reason: "required" } }).banner, "already_member");
    assert.equal(run({ me: viewer(MEMBER), query: { reason: "ended" } }).banner, "already_member");
    assert.equal(run({ me: viewer({ ...MEMBER, state: "grace", paymentIssue: ISSUE }), query: { reason: "ended" } }).banner, "payment_issue");
  });

  it("not entitled, trial used → trial_used; ended when lapsed or reason=ended; required; checkout_failed", () => {
    assert.deepEqual(run({ me: viewer(TRIAL_USED) }), { base: "trial_used", banner: null, plan: "monthly", resolving: false, devTag: null });
    assert.equal(run({ me: viewer(LAPSED) }).banner, "ended", "lapsed state");
    assert.equal(run({ me: viewer(TRIAL_USED), query: { reason: "ended" } }).banner, "ended", "reason=ended");
    assert.equal(run({ me: viewer(TRIAL_USED), query: { reason: "required" } }).banner, "required");
    assert.equal(run({ me: viewer(LAPSED), query: { checkout: "failed" } }).banner, "checkout_failed");
    assert.equal(run({ me: viewer({ ...LAPSED, paymentIssue: { ...ISSUE, state: "expired" } }) }).banner, "payment_issue", "a failed renewal ended it: portal first");
  });

  it("paused (P10 reason) ends like expired: the ended banner", () => {
    assert.equal(run({ me: viewer({ ...TRIAL_USED, state: "lapsed" }), query: { reason: "ended" } }).banner, "ended");
  });

  it("not entitled, trial eligible → logged_in; required; checkout_failed; ended never", () => {
    assert.equal(run({ me: viewer() }).base, "logged_in");
    assert.equal(run({ me: viewer(), query: { reason: "required" } }).banner, "required");
    assert.equal(run({ me: viewer(), query: { status: "failed" } }).banner, "checkout_failed");
    assert.equal(run({ me: viewer(), query: { reason: "ended" } }).banner, null);
  });

  it("admin and BILLING_PAYWALL=off → member with a dev tag", () => {
    const admin = run({ me: viewer({}, { role: "admin" }) });
    assert.equal(admin.base, "member");
    assert.equal(admin.devTag, "admin");
    // BILLING_PAYWALL=off for someone who holds a plan: their plan, with the dev tag. Without a plan: `free` (below).
    const off = run({ me: viewer({ ...MEMBER, paywall: false }) });
    assert.equal(off.base, "member");
    assert.equal(off.devTag, "paywall_off");
  });

  it("plan: valid ?plan= wins, anything else is the monthly default", () => {
    assert.equal(planFromQuery("yearly"), "yearly");
    assert.equal(planFromQuery("monthly"), "monthly");
    assert.equal(planFromQuery("weekly"), "monthly");
    assert.equal(planFromQuery(undefined), "monthly");
    assert.equal(run({ signedIn: false, query: { plan: "yearly" } }).plan, "yearly");
    assert.equal(run({ signedIn: false, query: { plan: "YEARLY" } }).plan, "monthly");
  });
});

describe("pricingCta", () => {
  it("signed out → sign-up with plan, source and the safe redirect", () => {
    const s = run({ signedIn: false, query: { plan: "yearly" } });
    assert.deepEqual(pricingCta(s, null, "/play"), {
      kind: "sign_up",
      href: "/sign-up?plan=yearly&source=pricing&redirect_url=%2Fplay",
      label: "Start 7-day free trial",
      trial: true,
    });
    assert.equal((pricingCta(s, null, null) as { href: string }).href, "/sign-up?plan=yearly&source=pricing");
    // fix-r28: a visitor from a shared review keeps `share` through to sign-up; nothing else is taken from the query.
    assert.equal((pricingCta(s, null, null, { signupSource: pricingSignupSource("share") }) as { href: string }).href, "/sign-up?plan=yearly&source=share");
    assert.equal((lifetimeOffer(s, null, null, pricingSignupSource("share")) as { href: string }).href, "/sign-up?plan=lifetime&source=share");
    for (const raw of [null, undefined, "", "pricing", "evil", "landing_hero", "SHARE"]) assert.equal(pricingSignupSource(raw), "pricing");
  });

  it("logged_in → checkout with the trial; trial_used → Start Coaching; not onboarded → onboarding", () => {
    assert.deepEqual(pricingCta(run({ me: viewer() }), viewer(), null), { kind: "checkout", label: "Start 7-day free trial", trial: true });
    assert.deepEqual(pricingCta(run({ me: viewer(TRIAL_USED) }), viewer(TRIAL_USED), null), { kind: "checkout", label: "Start Coaching", trial: false });
    const fresh = viewer({}, { onboarded: false });
    assert.deepEqual(pricingCta(run({ me: fresh }), fresh, null), { kind: "onboarding", href: "/onboarding?plan=monthly", label: "Start 7-day free trial", trial: true });
  });

  it("member/lifetime → Manage Billing; resolving → skeleton", () => {
    assert.deepEqual(pricingCta(run({ me: viewer(MEMBER) }), viewer(MEMBER), null), { kind: "manage", href: "/api/customer-portal", label: "Manage Billing", external: true });
    assert.equal(pricingCta(run({ me: viewer(LIFETIME) }), viewer(LIFETIME), null).kind, "manage");
    assert.equal(pricingCta(run({ meStatus: "loading" }), null, null).kind, "skeleton");
    // P10 (WP4, P11 swap): Settings › Membership while `account-v3` is on.
    assert.deepEqual(pricingCta(run({ me: viewer(MEMBER) }), viewer(MEMBER), null, { accountV3: true }), {
      kind: "manage",
      href: "/settings/membership",
      label: "Manage Billing",
      external: false,
    });
  });

  it("tester F1 (975dac41): a member without a provider customer gets the support line, never the portal route", () => {
    const none = viewer({ ...MEMBER, hasBillingPortal: false });
    assert.deepEqual(pricingCta(run({ me: none }), none, null), {
      kind: "billing_support",
      line: "Billing for this membership is handled by support: hello@playchess.tech",
    });
    const lifetime = viewer({ ...LIFETIME, hasBillingPortal: false });
    assert.equal(pricingCta(run({ me: lifetime }), lifetime, null).kind, "billing_support");
    // The membership page hides its own portal actions, so with the flag on it stays the target.
    assert.equal(pricingCta(run({ me: none }), none, null, { accountV3: true }).kind, "manage");
  });
});

describe("portal notice (tester F1: /api/customer-portal → /pricing?portal=unavailable)", () => {
  it("a signed-in viewer sees the portal_unavailable banner; it outranks everything but a failed checkout", () => {
    assert.equal(run({ me: viewer(MEMBER), query: { portal: "unavailable" } }).banner, "portal_unavailable");
    assert.equal(run({ me: viewer({ ...MEMBER, paymentIssue: ISSUE }), query: { portal: "unavailable" } }).banner, "portal_unavailable");
    assert.equal(run({ me: viewer(TRIAL_USED), query: { portal: "unavailable" } }).banner, "portal_unavailable");
    assert.equal(run({ me: viewer(), query: { portal: "unavailable", checkout: "failed" } }).banner, "checkout_failed");
    assert.equal(run({ me: viewer({}, { role: "admin" }), query: { portal: "unavailable" } }).banner, "portal_unavailable");
    assert.equal(run({ me: viewer(MEMBER), query: { portal: "anything" } }).banner, null);
    // Signed out the route answers 401, never this redirect: no banner.
    assert.equal(run({ signedIn: false, query: { portal: "unavailable" } }).banner, null);
  });
});

describe("pricing copy helpers", () => {
  it("checkout source: paywall for required, renew for ended, else pricing", () => {
    assert.equal(pricingCheckoutSource(run({ me: viewer(), query: { reason: "required" } })), "paywall");
    assert.equal(pricingCheckoutSource(run({ me: viewer(LAPSED) })), "renew");
    assert.equal(pricingCheckoutSource(run({ me: viewer() })), "pricing");
  });

  it("headline per base (V3Pricing h1 and sub)", () => {
    assert.equal(pricingHeadline("logged_out").h1, "Coaching built from your own games.");
    assert.match(pricingHeadline("logged_in").sub, /^7 days free/);
    assert.equal(pricingHeadline("trial_used").sub, "One membership, everything included. Cancel any time.");
    assert.equal(pricingHeadline("member").h1, "Your membership");
    assert.equal(pricingHeadline("lifetime").h1, "Your membership");
    assert.equal(pricingHeadline("lifetime").sub, "Lifetime access, everything included. Nothing renews.");
  });

  it("Go back → the parent of the destination, null without one", () => {
    // Phase 8: /play/legend/<slug> has no index page, so the parent is /play.
    assert.equal(goBackHref("/play/legend/kasparov-topalov-1999?x=1"), "/play");
    assert.equal(goBackHref("/play"), "/");
    assert.equal(goBackHref(null), null);
    assert.equal(goBackHref("/"), null);
    // FIX-1 (verify-1 UI m2): a parent with no page of its own is skipped.
    assert.equal(goBackHref("/game/cm3x9q2k10001abcdefghij"), "/");
    // P10's /settings hub is a page exactly with `account-v3` on (lib/p11/settings-adapter.ts, P10-WP5 swap).
    assert.equal(goBackHref("/settings/membership"), "/");
    assert.equal(goBackHref("/settings/connected"), "/");
    assert.equal(goBackHref("/settings/membership", { accountV3: true }), "/settings");
    assert.equal(goBackHref("/settings/account?modal=delete-account", { accountV3: true }), "/settings");
    assert.equal(goBackHref("/review/cm3x9q2k10001abcdefghij?m=2"), "/");
    assert.equal(goBackHref("/train/session/abc"), "/train");
    assert.equal(goBackHref("/train/bank/session"), "/train/bank");
  });

  it("NO_INDEX_PAGE names exactly the parents of dynamic routes that have no page (app directory)", () => {
    const app = fileURLToPath(new URL("../../app", import.meta.url));
    // A page of this URL may sit in a child route group (`/legends` is `legends/(catalogue)/page.tsx`).
    const pageIn = (dir: string): boolean =>
      ["page.tsx", "page.ts"].some((f) => existsSync(join(dir, f))) ||
      readdirSync(dir, { withFileTypes: true }).some((e) => e.isDirectory() && /^\(.*\)$/.test(e.name) && pageIn(join(dir, e.name)));
    // Route groups `(x)` add no segment; `api` is not a page tree.
    const urlOf = (rel: string) => "/" + rel.split(sep).filter((p) => !/^\(.*\)$/.test(p)).join("/");
    const found = new Set<string>();
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        if (!e.isDirectory() || e.name === "api" || e.name.startsWith("_")) continue;
        const child = join(dir, e.name);
        if (/^\[.*\]$/.test(e.name) && dir !== app && !pageIn(dir)) found.add(urlOf(relative(app, dir)));
        walk(child);
      }
    };
    walk(app);
    assert.deepEqual([...found].sort(), [...NO_INDEX_PAGE].sort());
  });
});

describe("lifetimeOffer (owner: $200 once, no trial, no renewals)", () => {
  const NO_TRIAL_NOTE = "No free trial; the 15-day money-back guarantee applies.";
  const SWITCH_NOTE = "Your subscription ends when you switch; unused days of your last payment are refunded.";

  it("a lifetime member has it: no buy button", () => {
    assert.deepEqual(lifetimeOffer(run({ me: viewer(LIFETIME) }), viewer(LIFETIME), null), { kind: "owned", label: "You have lifetime access" });
  });

  it("an entitled subscriber may buy it, with the switch note", () => {
    for (const state of ["member", "trial", "grace", "cancelling"] as const) {
      const me = viewer({ ...MEMBER, state });
      assert.deepEqual(lifetimeOffer(run({ me }), me, null), { kind: "checkout", label: "Get lifetime · $200", note: SWITCH_NOTE }, state);
    }
  });

  it("everyone else: beside the trial offer (sign up, onboarding or checkout), the no-trial note", () => {
    assert.deepEqual(lifetimeOffer(run({ signedIn: false }), null, "/play"), {
      kind: "sign_up",
      href: "/sign-up?plan=lifetime&source=pricing&redirect_url=%2Fplay",
      label: "Get lifetime · $200",
      note: NO_TRIAL_NOTE,
    });
    assert.deepEqual(lifetimeOffer(run({ me: viewer() }), viewer(), null), { kind: "checkout", label: "Get lifetime · $200", note: NO_TRIAL_NOTE });
    assert.deepEqual(lifetimeOffer(run({ me: viewer(TRIAL_USED) }), viewer(TRIAL_USED), null), { kind: "checkout", label: "Get lifetime · $200", note: NO_TRIAL_NOTE });
    assert.deepEqual(lifetimeOffer(run({ me: viewer(LAPSED) }), viewer(LAPSED), null).kind, "checkout");
    const fresh = viewer({}, { onboarded: false });
    assert.deepEqual(lifetimeOffer(run({ me: fresh }), fresh, null), { kind: "onboarding", href: "/onboarding?plan=lifetime", label: "Get lifetime · $200", note: NO_TRIAL_NOTE });
    assert.deepEqual(lifetimeOffer(run({ meStatus: "loading" }), null, null), { kind: "skeleton" });
  });
});

describe("membershipSummary (S2 member, lifetime, trial)", () => {
  const fmt = (iso: string) => new Date(iso).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });

  // Before MEMBER's period end (12 Dec 2026).
  const NOW = Date.parse("2026-11-20T10:00:00.000Z");

  it("monthly and yearly members: their plan and the renewal date; cancelling says ends", () => {
    assert.deepEqual(membershipSummary(viewer(MEMBER).entitlement, fmt, NOW), { price: "$5", per: "/ month", line: "Monthly · renews 12 Dec", note: null });
    const yearly = viewer({ ...MEMBER, planKey: "yearly", interval: "year", priceCents: 5000 }).entitlement;
    assert.deepEqual(membershipSummary(yearly, fmt, NOW), { price: "$50", per: "/ year", line: "Yearly · renews 12 Dec", note: null });
    assert.equal(membershipSummary(viewer({ ...MEMBER, cancelAtPeriodEnd: true }).entitlement, fmt, NOW).line, "Monthly · ends 12 Dec");
  });

  it("tester F3 (975dac41): a period end already past is never 'renews <date>' — the profile's rule", () => {
    const after = Date.parse("2026-12-24T10:00:00.000Z");
    assert.equal(membershipSummary(viewer(MEMBER).entitlement, fmt, after).line, "Monthly · renewal being confirmed");
    assert.equal(membershipSummary(viewer({ ...MEMBER, cancelAtPeriodEnd: true }).entitlement, fmt, after).line, "Monthly · ending now");
  });

  it("lifetime: $200 once, paid once, no renewal date", () => {
    assert.deepEqual(membershipSummary(viewer(LIFETIME).entitlement, fmt), { price: "$200", per: "once", line: "Lifetime · paid once", note: null });
    assert.equal(membershipSummary(viewer({ ...LIFETIME, priceCents: null }).entitlement, fmt).price, "$200");
  });

  it("trial: days left and the first charge", () => {
    const trial = viewer({ ...MEMBER, state: "trial", trial: { active: true, used: true, endsAt: "2026-11-06T12:00:00.000Z", daysLeft: 5, eligible: false } }).entitlement;
    assert.deepEqual(membershipSummary(trial, fmt), { price: "$5", per: "/ month", line: "Trial · 5 days left", note: "First charge $5 on 6 Nov" });
    const one = { ...trial, trial: { ...trial.trial, daysLeft: 1 } };
    assert.equal(membershipSummary(one, fmt).line, "Trial · 1 day left");
    assert.equal(membershipSummary({ ...trial, cancelAtPeriodEnd: true }, fmt).note, "Trial ends 6 Nov. You won't be charged.");
  });

  it("ended on: the end of the last paid period", () => {
    assert.equal(endedOnLabel(viewer(LAPSED).entitlement, fmt), "9 Nov");
    assert.equal(endedOnLabel(viewer(TRIAL_USED).entitlement, fmt), null);
    assert.equal(endedOnLabel(null, fmt), null);
  });
});

// fix-r23 B: production (BILLING_PAYWALL=off until the billing provider approves the account) showed a signed-in user
// without a plan "Your membership · YOUR PLAN · $5 / month · Monthly · Manage Billing" and a "Get lifetime · $200"
// button, although the account has no plan and no billing customer (/api/me: state none, member true, entitled false).
describe("paywall off, no plan held (fix-r23 B)", () => {
  const FREE = viewer({ paywall: false, hasBillingPortal: false });
  it("the base is free: not a member base, no dev tag, no banner", () => {
    const s = run({ me: FREE });
    assert.deepEqual(s, { base: "free", banner: null, plan: "monthly", resolving: false, devTag: null });
    assert.equal(showsSummary(s.base), true);
  });
  it("also after the trial or a lapsed plan, and for an admin: the route opens for them and nothing is charged", () => {
    assert.equal(run({ me: viewer({ ...TRIAL_USED, paywall: false }) }).base, "free");
    assert.equal(run({ me: viewer({ ...LAPSED, paywall: false }) }).base, "free");
    assert.equal(run({ me: viewer({ paywall: false }, { role: "admin" }) }).base, "free");
  });
  it("says plainly that membership is free for now: no plan price, no 'Your plan'", () => {
    const h = pricingHeadline("free");
    assert.equal(h.h1, "Free for now");
    assert.match(h.sub, /free for now/i);
    const sum = freeForNowSummary();
    assert.equal(sum.tag, "Free for now");
    for (const text of [h.h1, h.sub, sum.price, sum.per, sum.line, sum.tag ?? ""]) {
      assert.doesNotMatch(text, /\$|your plan|monthly|yearly|trial/i, text);
    }
  });
  it("no Manage Billing (no customer behind it) and nothing to buy: the CTA goes on, the lifetime offer is gone", () => {
    const s = run({ me: FREE });
    for (const accountV3 of [false, true]) {
      const cta = pricingCta(s, FREE, null, { accountV3 });
      assert.deepEqual(cta, { kind: "open", href: "/home", label: "Go to Home" });
    }
    assert.deepEqual(pricingCta(s, FREE, "/play/legend/opera-game"), { kind: "open", href: "/play/legend/opera-game", label: "Continue" });
    assert.deepEqual(lifetimeOffer(s, FREE, null), { kind: "none" });
  });
  it("a stale 402 link reads 'already a member' (the route lets them in)", () => {
    assert.equal(run({ me: FREE, query: { reason: "required" } }).banner, "already_member");
  });
  it("the paywall on: the same viewer is the ordinary trial offer", () => {
    assert.equal(run({ me: viewer({ hasBillingPortal: false }) }).base, "logged_in");
  });
});

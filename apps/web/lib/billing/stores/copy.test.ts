// A membership a store bills, on every web surface that shows one: who bills it, never a price of ours, never an action
// only the store can take. (The server refuses those actions too: managed_by_store, ../membership-actions.server.ts.)
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DELETE_COPY } from "@/features/account/copy";
import { DEMO_CATALOG, DEMO_NOW, DEMO_ROWS, DEMO_TZ } from "@/features/membership/fixtures";
import { lifetimeOfferNote, pastDueBanner, planActions, planCardCopy } from "@/features/membership/copy";
import { cancelFlowEntry, deriveMembershipView, type MembershipRow } from "@/lib/billing/membership-view";
import { lifetimeOffer, membershipSummary, pricingCta, type PricingState, type PricingViewer } from "@/lib/billing/pricing-state";
import { storeProductId, type StoreId } from "./ids";
import { storeBillingCopy, storePaymentBanner } from "./copy";

const ctx = { timeZone: DEMO_TZ, now: DEMO_NOW };
const PLAN = { active: "monthly", active_yearly: "yearly", trial: "monthly", trial_cancelled: "monthly", cancelling: "monthly", past_due: "monthly", lifetime: "lifetime", expired: "monthly" } as const;
const row = (state: keyof typeof PLAN, store: StoreId, extra: Partial<MembershipRow> = {}): MembershipRow => ({
  ...DEMO_ROWS[state]!,
  subscriptionId: `${store}:2000000000000001`,
  subscriptionProductId: storeProductId(store, PLAN[state]),
  ...extra,
});
const view = (state: keyof typeof PLAN, store: StoreId = "app_store", extra: Partial<MembershipRow> = {}) =>
  deriveMembershipView(row(state, store, extra), DEMO_NOW, { catalog: DEMO_CATALOG, pauseMode: "defer", timeZone: DEMO_TZ });

describe("the membership page", () => {
  it("every live state: who bills it, one link to the store, no price and no action of ours", () => {
    for (const store of ["app_store", "google_play"] as const) {
      const s = storeBillingCopy(store);
      for (const state of ["active", "active_yearly", "trial", "trial_cancelled", "cancelling", "past_due"] as const) {
        const v = view(state, store);
        assert.equal(v.managedBy, store);
        assert.equal(v.plan.priceCents, null);
        const card = planCardCopy(v, ctx);
        assert.doesNotMatch(`${card.title} ${card.line} ${card.sub}`, /\$/, state);
        assert.deepEqual(planActions(v, ctx), [{ key: "manage_store", label: s.manage, tone: "primary", href: s.href, external: true }], state);
        assert.equal(cancelFlowEntry(v), null, `${state}: ?modal=cancel opens nothing`);
        assert.equal(lifetimeOfferNote(v), null);
        const { renew, startTrial, switchTo, ...rest } = v.actions;
        assert.deepEqual([renew, startTrial, switchTo], [false, false, []]);
        for (const [k, on] of Object.entries(rest)) assert.equal(on, false, `${state}.${k}`);
      }
    }
    assert.deepEqual(planCardCopy(view("active"), ctx), { title: "Coaching", line: "Billed by the App Store", sub: "Renews on 12 Nov 2026" });
    assert.equal(planCardCopy(view("trial", "google_play"), ctx).sub, "Billed by Google Play from 21 Oct. Cancel there at least a day before and you won't be charged.");
    assert.equal(pastDueBanner(view("past_due"), ctx), "The App Store couldn't take your last payment. Update your payment method there. You keep your membership until 12 Nov.");
  });

  it("lifetime: nothing to manage; ended: it can start again here, unless the store may still collect", () => {
    assert.deepEqual(planActions(view("lifetime"), ctx), []);
    assert.equal(planCardCopy(view("lifetime"), ctx).sub, "Bought with the App Store. Your receipt and refunds are there.");
    assert.equal(planActions(view("expired"), ctx)[0]!.key, "renew");
    const held = view("expired", "google_play", { subscriptionStatus: "on_hold" });
    assert.equal(held.actions.renew, false);
    assert.deepEqual(planActions(held, ctx).map((a) => a.key), ["manage_store"]);
  });

  it("a web membership is untouched", () => {
    const web = deriveMembershipView(DEMO_ROWS.active!, DEMO_NOW, { catalog: DEMO_CATALOG, pauseMode: "defer", timeZone: DEMO_TZ });
    assert.equal(web.managedBy, "web");
    assert.equal(planCardCopy(web, ctx).line, "$5 a month");
    assert.equal(planActions(web, ctx).some((a) => a.key === "manage_store"), false);
  });
});

describe("the pricing page, the shell banner and the delete dialog", () => {
  const me = (managedBy?: StoreId, planKey: "monthly" | "lifetime" = "monthly"): PricingViewer => ({
    user: { role: "user", onboarded: true },
    entitlement: {
      state: "member",
      entitled: true,
      paywall: true,
      planKey,
      interval: planKey === "lifetime" ? null : "month",
      priceCents: managedBy ? null : 500,
      currentPeriodEnd: "2026-11-12T09:00:00.000Z",
      cancelAtPeriodEnd: false,
      trial: { active: false, daysLeft: null, endsAt: null, eligible: false, used: false },
      paymentIssue: null,
      hasBillingPortal: false,
      ...(managedBy ? { managedBy } : {}),
    } as PricingViewer["entitlement"],
  });
  const state: PricingState = { base: "member", banner: null, plan: "monthly", resolving: false, devTag: null };

  it("pricing: the store's page instead of our portal, and no lifetime beside a store subscription", () => {
    assert.deepEqual(pricingCta(state, me("app_store"), null), { kind: "manage", href: "https://apps.apple.com/account/subscriptions", label: "Manage in the App Store", external: true });
    assert.equal(lifetimeOffer(state, me("google_play"), null).kind, "in_store");
    assert.equal(lifetimeOffer(state, me(), null).kind, "checkout", "a web subscriber may still buy it");
    const s = membershipSummary(me("app_store").entitlement, () => "12 Nov", DEMO_NOW.getTime());
    assert.deepEqual(s, { price: "Monthly", per: "", line: "Billed by the App Store · renews 12 Nov", note: null });
    assert.equal(membershipSummary(me("app_store", "lifetime").entitlement, () => null).line, "Paid once with the App Store");
    assert.equal(membershipSummary(me().entitlement, () => "12 Nov", DEMO_NOW.getTime()).price, "$5");
  });

  it("the shell banner names the store", () => {
    assert.equal(storePaymentBanner("google_play", false, "Nov 12"), "Google Play couldn't take your last payment. You keep access until Nov 12. Update your payment method in Google Play.");
    assert.equal(storePaymentBanner("app_store", true, "Nov 12"), "The App Store couldn't take your last payment. Your membership is on hold. Update your payment method in the App Store.");
  });

  it("the delete dialog says the store goes on billing", () => {
    const d = DELETE_COPY.inStore("app_store");
    assert.equal(`${d.strong} ${d.note}`, "Your membership is billed by the App Store. Deleting your account does not cancel it. Cancel it there first.");
  });
});

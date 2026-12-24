"use client";

// The pricing demo's client half: fixtures for every board state fed to the page's own PricingView (no network). The
// fixture viewers have the `/api/me` shape (`PricingViewer`), so `derivePricingState()` decides each state exactly as
// on the page.
import { useState } from "react";
import { PricingView } from "@/app/(marketing)/pricing/_components/PricingView";
import { formatShortDate } from "@/lib/billing/copy";
import type { PlanKey } from "@/lib/billing/plans";
import {
  derivePricingState,
  endedOnLabel,
  isMemberBase,
  lifetimeOffer,
  membershipSummary,
  pricingCta,
  type PricingQuery,
  type PricingViewer,
} from "@/lib/billing/pricing-state";
import type { PricingDemoState } from "./states";


const DAY = 86_400_000;
const at = (days: number) => new Date(Date.now() + days * DAY).toISOString();
const TRIAL_OPEN = { active: false, used: false, endsAt: null, daysLeft: null, eligible: true };
const TRIAL_GONE = { active: false, used: true, endsAt: null, daysLeft: null, eligible: false };

function viewer(e: Partial<PricingViewer["entitlement"]>, role: "user" | "admin" = "user"): PricingViewer {
  return {
    user: { role, onboarded: true },
    entitlement: {
      state: "none",
      entitled: false,
      paywall: true,
      planKey: null,
      interval: null,
      priceCents: null,
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
      trial: TRIAL_OPEN,
      paymentIssue: null,
      hasBillingPortal: true,
      ...e,
    },
  };
}

const MEMBER = { state: "member" as const, entitled: true, planKey: "monthly" as const, interval: "month" as const, priceCents: 500, currentPeriodEnd: at(23), trial: TRIAL_GONE };

function fixture(state: PricingDemoState): { signedIn: boolean; me: PricingViewer | null; query: PricingQuery; resolving?: boolean } {
  switch (state) {
    case "logged_out":
      return { signedIn: false, me: null, query: {} };
    case "required":
      return { signedIn: false, me: null, query: { reason: "required" } };
    case "checkout_failed":
      return { signedIn: true, me: viewer({}), query: { checkout: "failed" } };
    case "logged_in":
    case "pending":
    case "not_configured":
      return { signedIn: true, me: viewer({}), query: {} };
    case "trial_used":
      return { signedIn: true, me: viewer({ trial: TRIAL_GONE }), query: {} };
    case "member":
    case "lifetime_pending":
      return { signedIn: true, me: viewer(MEMBER), query: {} };
    case "lifetime":
      return { signedIn: true, me: viewer({ ...MEMBER, planKey: "lifetime", interval: null, priceCents: 20000, currentPeriodEnd: null }), query: {} };
    case "payment_issue":
      return {
        signedIn: true,
        me: viewer({ ...MEMBER, state: "grace", paymentIssue: { state: "banner", accessEndsAt: at(4), accessEndsAtLabel: "in 4 days" } }),
        query: {},
      };
    case "ended":
      return { signedIn: true, me: viewer({ state: "lapsed", currentPeriodEnd: at(-10), trial: TRIAL_GONE }), query: { reason: "ended" } };
    case "already_member":
      return { signedIn: true, me: viewer(MEMBER), query: { reason: "required" } };
    case "resolving":
      return { signedIn: true, me: null, query: {}, resolving: true };
    case "trial_member":
      return {
        signedIn: true,
        me: viewer({ ...MEMBER, state: "trial", currentPeriodEnd: at(5), trial: { active: true, used: true, endsAt: at(5), daysLeft: 5, eligible: false } }),
        query: {},
      };
    case "admin":
      return { signedIn: true, me: viewer({}, "admin"), query: {} };
  }
}

const shortDate = (iso: string) => formatShortDate(new Date(iso));
const noop = () => {};

export function PricingDemo({ state: demo, plan: initialPlan, footer }: { state: PricingDemoState; plan: PlanKey; footer?: React.ReactNode }) {
  const [plan, setPlan] = useState<PlanKey>(initialPlan);
  const f = fixture(demo);
  const state = derivePricingState({
    signedIn: f.signedIn,
    me: f.me,
    meStatus: f.resolving ? "loading" : f.signedIn ? "success" : "idle",
    query: { ...f.query, plan },
  });
  const cta = pricingCta(state, f.me, "/play");
  const membership = isMemberBase(state.base) && f.me ? membershipSummary(f.me.entitlement, shortDate) : null;
  return (
    <PricingView
      state={state}
      model={{
        cta,
        plan: state.plan,
        pending: demo === "pending",
        onCheckout: noop,
        onHover: noop,
        staticRender: false,
        error:
          demo === "not_configured" ? (
            <p role="alert" className="m-0 text-xs text-cb-bad" data-testid="pricing-checkout-error">
              This plan is not available right now.
            </p>
          ) : null,
      }}
      lifetime={{ offer: lifetimeOffer(state, f.me, "/play"), pending: demo === "lifetime_pending", onCheckout: noop, error: null }}
      membership={membership}
      onPlanChange={setPlan}
      footer={footer}
      banner={{
        destination: "Play · Kasparov vs Topalov",
        startPhrase: state.base === "trial_used" ? "Start your membership" : "Start your 7-day free trial",
        goBackHref: "/",
        onRetry: noop,
        endedOn: endedOnLabel(f.me?.entitlement, shortDate),
        continueHref: "/play",
        portalAvailable: f.me?.entitlement.hasBillingPortal !== false,
      }}
    />
  );
}

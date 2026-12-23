// Membership fixtures for the dev demo route and the unit tests (phase-10 plan §4.0 "Demo routes", §4.15-4.17). Every
// view is DERIVED by the product's own `deriveMembershipView` from a fixture users row (never a hand-written view), at
// a fixed clock (16 Oct 2026, Europe/London), so the board's dates come out: "Renews on 12 Nov 2026", "DAY 3 OF 7 ·
// FIRST CHARGE 21 OCT", "Ends on 12 Nov 2026", "$50 a year until 30 Oct 2027". Real rows reach these states in the
// e2e specs through the p10 billing personas and DEV-1; the demo covers the ones real data cannot reach on demand.
import type { BillingDetails, MembershipView, PlanChangePreviewData } from "@repo/contracts/http/billing";
import { deriveMembershipView, type MembershipRow } from "@/lib/billing/membership-view";
import { BILLING_PLANS, LIFETIME_PRODUCT, type ProductCatalog } from "@/lib/billing/plans";
import { estimateProration } from "@/lib/billing/proration-estimate";

export const DEMO_NOW = new Date("2026-10-16T10:00:00.000Z");
export const DEMO_TZ = "Europe/London";
export const DEMO_CATALOG: ProductCatalog = { monthly: "pdt_monthly", yearly: "pdt_yearly", lifetime: "pdt_lifetime" };
const MONTHLY = BILLING_PLANS.monthly.priceCents;
const YEARLY = BILLING_PLANS.yearly.priceCents;

const d = (iso: string) => new Date(iso);

const BASE: MembershipRow = {
  plan: "player",
  planInterval: "month",
  subscriptionId: "sub_demo",
  subscriptionStatus: "active",
  subscriptionProductId: "pdt_monthly",
  currentPeriodEnd: d("2026-11-12T09:00:00Z"),
  cancelAtPeriodEnd: false,
  subscriptionUpdatedAt: d("2026-10-12T09:00:00Z"),
  trialStartedAt: null,
  trialEndsAt: null,
  role: "USER",
  billingCustomerId: "cus_demo",
};

/** The fixture row of each server state (+ `paused_scheduled`, the pause before it starts). */
export const DEMO_ROWS: Record<string, MembershipRow> = {
  active: BASE,
  active_yearly: { ...BASE, planInterval: "year", subscriptionProductId: "pdt_yearly", currentPeriodEnd: d("2027-10-30T09:00:00Z") },
  trial: { ...BASE, trialStartedAt: d("2026-10-14T08:00:00Z"), trialEndsAt: d("2026-10-21T08:00:00Z"), currentPeriodEnd: d("2026-10-21T08:00:00Z") },
  trial_cancelled: {
    ...BASE,
    trialStartedAt: d("2026-10-14T08:00:00Z"),
    trialEndsAt: d("2026-10-21T08:00:00Z"),
    currentPeriodEnd: d("2026-10-21T08:00:00Z"),
    cancelAtPeriodEnd: true,
  },
  cancelling: { ...BASE, cancelAtPeriodEnd: true },
  switching: {
    ...BASE,
    planInterval: "year",
    subscriptionProductId: "pdt_yearly",
    currentPeriodEnd: d("2027-10-30T09:00:00Z"),
    scheduledPlanKey: "monthly",
    scheduledChangeAt: d("2027-10-30T09:00:00Z"),
  },
  past_due: { ...BASE, subscriptionStatus: "on_hold", lastPaymentFailedAt: d("2026-10-12T09:00:00Z"), lastPaymentFailureReason: "card_declined" },
  // The lifetime purchase (DESIGN "Lifetime"): the order in the entitlement columns, no period end, nothing renews.
  lifetime: {
    ...BASE,
    planInterval: "lifetime",
    subscriptionId: "ord_demo",
    subscriptionProductId: "pdt_lifetime",
    currentPeriodEnd: null,
    subscriptionUpdatedAt: d("2026-10-02T09:00:00Z"),
  },
  expired: {
    ...BASE,
    plan: null,
    subscriptionStatus: "expired",
    currentPeriodEnd: d("2026-10-12T09:00:00Z"),
    trialStartedAt: d("2026-09-05T08:00:00Z"),
    trialEndsAt: d("2026-09-12T08:00:00Z"),
    membershipEndedAt: d("2026-10-12T09:00:00Z"),
  },
  free: { ...BASE, plan: null, subscriptionId: null, subscriptionStatus: null, subscriptionProductId: null, currentPeriodEnd: null, billingCustomerId: null },
  paused: {
    ...BASE,
    currentPeriodEnd: d("2026-11-14T09:00:00Z"),
    pausedFrom: d("2026-10-14T09:00:00Z"),
    pausedUntil: d("2026-11-14T09:00:00Z"),
    lastPausedAt: d("2026-09-20T09:00:00Z"),
  },
  paused_scheduled: {
    ...BASE,
    currentPeriodEnd: d("2026-12-12T09:00:00Z"),
    pausedFrom: d("2026-11-12T09:00:00Z"),
    pausedUntil: d("2026-12-12T09:00:00Z"),
    lastPausedAt: d("2026-10-15T09:00:00Z"),
  },
};

/** The derived view of a demo state (`cancelledAt` as the audit log would know it). */
export function demoView(state: string): MembershipView {
  const row = DEMO_ROWS[state] ?? BASE;
  return deriveMembershipView(row, DEMO_NOW, {
    catalog: DEMO_CATALOG,
    pauseMode: "defer",
    cancelledAt: state === "cancelling" ? d("2026-10-15T09:00:00Z") : null,
    timeZone: DEMO_TZ,
  });
}

/** The billing card's fixture (board: Visa 4242, three monthly invoices; trial: the synthetic row). */
export function demoDetails(state: string): BillingDetails {
  const trial = state === "trial" || state === "trial_cancelled";
  if (trial) {
    return {
      card: { network: "visa", last4: "4242", expMonth: "08", expYear: "2028", declined: false },
      invoices: [{ paymentId: "trial-start", date: "2026-10-14T08:00:00.000Z", description: "Trial started · card saved", amountCents: 0, currency: "USD", status: "no_charge", invoiceUrl: null }],
      degraded: false,
    };
  }
  if (state === "lifetime") {
    return {
      card: { network: "visa", last4: "4242", expMonth: "08", expYear: "2028", declined: false },
      invoices: [
        { paymentId: "pay_demo_lifetime", date: "2026-10-02T09:00:00.000Z", description: "Coaching · lifetime", amountCents: LIFETIME_PRODUCT.priceCents, currency: "USD", status: "paid", invoiceUrl: null },
        { paymentId: "pay_demo_2", date: "2026-09-12T09:00:00.000Z", description: "Coaching · monthly", amountCents: MONTHLY, currency: "USD", status: "paid", invoiceUrl: null },
      ],
      degraded: false,
    };
  }
  const yearly = state === "active_yearly" || state === "switching";
  const first = yearly ? YEARLY : MONTHLY;
  const desc = yearly ? "Coaching · yearly" : "Coaching · monthly";
  return {
    card: { network: "visa", last4: "4242", expMonth: "08", expYear: "2028", declined: state === "past_due" },
    invoices: [
      { paymentId: "pay_demo_3", date: "2026-10-12T09:00:00.000Z", description: desc, amountCents: first, currency: "USD", status: state === "past_due" ? "failed" : "paid", invoiceUrl: null },
      { paymentId: "pay_demo_2", date: "2026-09-12T09:00:00.000Z", description: "Coaching · monthly", amountCents: MONTHLY, currency: "USD", status: "paid", invoiceUrl: null },
      { paymentId: "pay_demo_1", date: "2026-08-12T09:00:00.000Z", description: "Coaching · monthly", amountCents: MONTHLY, currency: "USD", status: "paid", invoiceUrl: null },
    ],
    degraded: false,
  };
}

/** The demo member's monthly → yearly estimate at DEMO_NOW (the local estimate, §8.3: $50 minus the unused monthly time). */
const DEMO_ESTIMATE = estimateProration({
  currentPriceCents: MONTHLY,
  currentInterval: "month",
  targetPriceCents: YEARLY,
  periodEnd: new Date("2026-11-12T09:00:00.000Z"),
  now: DEMO_NOW,
});

/**
 * An exact provider preview. The billing provider has no proration preview, so `preview_unavailable` (the local
 * estimate) is the normal state; this fixture keeps the board's exact-preview state reachable on the demo route.
 */
export const DEMO_PREVIEW: PlanChangePreviewData = {
  preview: {
    immediateChargeCents: DEMO_ESTIMATE.estimateCents,
    currency: "USD",
    taxCents: 0,
    customerCreditsCents: -DEMO_ESTIMATE.creditCents,
    effectiveAt: "2026-10-16T10:00:00.000Z",
    lineItems: [],
    newPlan: { productId: "pdt_yearly", planKey: "yearly", interval: "year", priceCents: YEARLY, nextBillingDate: "2027-10-30T09:00:00.000Z", status: "active" },
  },
  change: "upgrade",
  estimate: { amountCents: DEMO_ESTIMATE.estimateCents, currency: "USD", effectiveAt: "2026-10-16T10:00:00.000Z" },
};

/** The provider's normal answer: no exact preview, the local estimate only. */
export const DEMO_ESTIMATE_ONLY: PlanChangePreviewData = { ...DEMO_PREVIEW, preview: null };

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { StoreSubscription } from "@/lib/stores/useUserStore";
import type { EntitlementSummary } from "./entitlement-rules";
import {
  CANCELLATION_FEEDBACK_VALUES,
  availablePlanChanges,
  cancellationRejection,
  decidePlanChange,
  formatMembershipDate,
  formatMinorUnits,
  estimatedPlanChangePreview,
  isPlanChangeRejection,
  mergeEntitlementIntoStore,
  normalizeCancellationFeedback,
  resumeRejection,
} from "./subscription-action-rules";

describe("availablePlanChanges", () => {
  it("offers monthly members a prorated upgrade to yearly", () => {
    assert.deepEqual(availablePlanChanges("monthly"), [
      {
        target: "yearly",
        kind: "upgrade",
        effectiveAt: "immediately",
        timing: "now",
      },
    ]);
  });

  it("offers yearly members a downgrade that waits for renewal", () => {
    assert.deepEqual(availablePlanChanges("yearly"), [
      {
        target: "monthly",
        kind: "downgrade",
        effectiveAt: "next_billing_date",
        timing: "period_end",
      },
    ]);
  });

  it("offers nothing to a lifetime member or without a recognised plan", () => {
    assert.deepEqual(availablePlanChanges("lifetime"), []);
    assert.deepEqual(availablePlanChanges("lifetime", { inTrial: true }), []);
    assert.deepEqual(availablePlanChanges(null), []);
  });

  it("during a trial every switch waits for the first charge date", () => {
    assert.deepEqual(availablePlanChanges("monthly", { inTrial: true }).map((c) => [c.target, c.timing, c.effectiveAt]), [["yearly", "period_end", "next_billing_date"]]);
  });
});

describe("decidePlanChange", () => {
  it("rejects switching to the current plan", () => {
    const decision = decidePlanChange("monthly", "active", "monthly");
    assert.ok(isPlanChangeRejection(decision));
    assert.equal(decision.status, 409);
    assert.equal(decision.code, "same_plan");
  });

  it("rejects changes on subscriptions that are not active", () => {
    for (const status of ["on_hold", "past_due", "paused", "cancelled", null]) {
      const decision = decidePlanChange("monthly", status, "yearly");
      assert.ok(isPlanChangeRejection(decision), `status ${status}`);
      assert.equal(decision.code, "not_active");
    }
    const held = decidePlanChange("monthly", "on_hold", "yearly");
    assert.ok(isPlanChangeRejection(held));
    assert.match(held.message, /payment/i);
  });

  it("upgrades monthly to yearly immediately with proration", () => {
    const decision = decidePlanChange("monthly", "active", "yearly");
    assert.ok(!isPlanChangeRejection(decision));
    assert.equal(decision.kind, "upgrade");
    assert.equal(decision.effectiveAt, "immediately");
    assert.equal(decision.timing, "now");
  });

  it("schedules yearly to monthly for the next billing date without billing", () => {
    const decision = decidePlanChange("yearly", "active", "monthly");
    assert.ok(!isPlanChangeRejection(decision));
    assert.equal(decision.kind, "downgrade");
    assert.equal(decision.effectiveAt, "next_billing_date");
    assert.equal(decision.timing, "period_end");
  });

  it("moves an unknown product to a catalogue plan immediately", () => {
    const decision = decidePlanChange(null, "active", "monthly");
    assert.ok(!isPlanChangeRejection(decision));
    assert.equal(decision.kind, "upgrade");
    assert.equal(decision.target, "monthly");
  });

  it("refuses any switch for a lifetime member", () => {
    for (const target of ["monthly", "yearly"] as const) {
      const decision = decidePlanChange("lifetime", "active", target);
      assert.ok(isPlanChangeRejection(decision));
      assert.equal(decision.code, "lifetime_member");
    }
  });
});

describe("cancellation and resume guards", () => {
  it("only cancels once, and never an ended subscription", () => {
    assert.equal(cancellationRejection("active", false), null);
    assert.equal(cancellationRejection("on_hold", false), null);
    assert.equal(cancellationRejection("active", true)?.status, 409);
    assert.equal(cancellationRejection("expired", false)?.status, 409);
    assert.equal(cancellationRejection("cancelled", false)?.status, 409);
  });

  it("only resumes a scheduled cancellation", () => {
    assert.equal(resumeRejection("active", true), null);
    assert.equal(resumeRejection("active", false)?.status, 409);
    assert.match(resumeRejection("cancelled", true)?.message ?? "", /pricing/);
    assert.equal(resumeRejection("expired", true)?.status, 409);
  });
});

describe("normalizeCancellationFeedback", () => {
  it("accepts only the listed feedback values", () => {
    for (const value of CANCELLATION_FEEDBACK_VALUES) {
      assert.equal(normalizeCancellationFeedback(value), value);
    }
    assert.equal(normalizeCancellationFeedback("TOO_EXPENSIVE"), undefined);
    assert.equal(normalizeCancellationFeedback(""), undefined);
    assert.equal(normalizeCancellationFeedback(42), undefined);
    assert.equal(normalizeCancellationFeedback(undefined), undefined);
  });
});

describe("estimatedPlanChangePreview (the provider has no exact preview)", () => {
  const now = new Date("2026-09-10T12:00:00Z");
  const periodEnd = new Date("2026-09-23T12:00:00Z");
  const yearly = { productId: "pdt_y", planKey: "yearly" as const, interval: "year" as const, priceCents: 5000 };

  it("an upgrade charges about the estimate today, marked as an estimate", () => {
    const change = decidePlanChange("monthly", "active", "yearly");
    assert.ok(!isPlanChangeRejection(change));
    const preview = estimatedPlanChangePreview({ change, target: yearly, estimateCents: 4784, periodEnd, now });
    assert.equal(preview.estimate, true);
    assert.equal(preview.immediateChargeCents, 4784);
    assert.equal(preview.currency, "USD");
    assert.equal(preview.effectiveAt, now.toISOString());
    assert.deepEqual(preview.lineItems, []);
    assert.equal(preview.newPlan.planKey, "yearly");
    assert.equal(preview.newPlan.priceCents, 5000);
  });

  it("a downgrade or a trial switch charges nothing today and takes effect at the period end", () => {
    const change = decidePlanChange("yearly", "active", "monthly");
    assert.ok(!isPlanChangeRejection(change));
    const monthly = { productId: "pdt_m", planKey: "monthly" as const, interval: "month" as const, priceCents: 500 };
    const preview = estimatedPlanChangePreview({ change, target: monthly, estimateCents: null, periodEnd, now });
    assert.equal(preview.immediateChargeCents, 0);
    assert.equal(preview.effectiveAt, periodEnd.toISOString());
  });
});

describe("formatting", () => {
  it("formats minor units in the given currency", () => {
    assert.equal(formatMinorUnits(4501, "USD"), "$45.01");
    assert.equal(formatMinorUnits(5000, null), "$50.00");
    assert.equal(formatMinorUnits(1234, "not-a-currency"), "12.34 not-a-currency");
  });

  it("formats membership dates and tolerates bad input", () => {
    assert.equal(formatMembershipDate("2026-09-10T12:00:00.000Z"), "Sep 10, 2026");
    assert.equal(formatMembershipDate("nope"), "—");
    assert.equal(formatMembershipDate(null), "—");
  });
});

describe("mergeEntitlementIntoStore", () => {
  const entitlement: EntitlementSummary = {
    entitled: true,
    plan: "player",
    planKey: "yearly",
    interval: "year",
    priceCents: 5000,
    status: "active",
    subscriptionId: "sub_1",
    currentPeriodEnd: "2027-09-10T12:00:00.000Z",
    cancelAtPeriodEnd: false,
    trial: { active: false, used: false, endsAt: null, daysLeft: 0 },
  };

  it("keeps store-only fields and rewrites the entitlement ones", () => {
    const current: StoreSubscription = {
      plan: "player",
      entitled: true,
      paywall: true,
      customerId: "cus_1",
      status: "active",
      cancelAtPeriodEnd: true,
      subscription: {
        id: "sub_1",
        status: "active",
        productId: "pdt_m",
        nextBillingDate: "2026-10-10T12:00:00.000Z",
        planKey: "monthly",
        interval: "month",
        priceCents: 499,
      },
    };
    const merged = mergeEntitlementIntoStore(current, entitlement);
    assert.equal(merged.customerId, "cus_1");
    assert.equal(merged.paywall, true);
    assert.equal(merged.cancelAtPeriodEnd, false);
    assert.equal(merged.currentPeriodEnd, entitlement.currentPeriodEnd);
    assert.equal(merged.subscription?.planKey, "yearly");
    assert.equal(merged.subscription?.priceCents, 5000);
    assert.equal(merged.subscription?.productId, "pdt_m");
    assert.equal(merged.subscription?.nextBillingDate, entitlement.currentPeriodEnd);
  });

  it("builds a store entry from nothing and drops details when access ends", () => {
    const fresh = mergeEntitlementIntoStore(null, entitlement);
    assert.equal(fresh.entitled, true);
    assert.equal(fresh.subscription?.id, "sub_1");
    assert.equal(fresh.subscription?.productId, "");

    const ended = mergeEntitlementIntoStore(fresh, {
      ...entitlement,
      entitled: false,
      plan: null,
      status: null,
      subscriptionId: null,
    });
    assert.equal(ended.entitled, false);
    assert.equal(ended.subscription, undefined);
  });
});

describe("plan changes during the free trial", () => {
  it("never bills today: every switch waits for the first charge date", async () => {
    const { availablePlanChanges, decidePlanChange } = await import("./subscription-action-rules");
    for (const change of availablePlanChanges("monthly", { inTrial: true })) {
      assert.equal(change.effectiveAt, "next_billing_date");
      assert.equal(change.timing, "period_end");
    }
    const decision = decidePlanChange("monthly", "active", "yearly", { inTrial: true });
    assert.ok(!("status" in decision));
    if (!("status" in decision)) {
      assert.equal(decision.effectiveAt, "next_billing_date");
      assert.equal(decision.timing, "period_end");
    }
  });

  it("outside the trial, monthly to yearly still applies now with proration", async () => {
    const { decidePlanChange } = await import("./subscription-action-rules");
    const decision = decidePlanChange("monthly", "active", "yearly");
    assert.ok(!("status" in decision));
    if (!("status" in decision)) assert.equal(decision.timing, "now");
  });
});

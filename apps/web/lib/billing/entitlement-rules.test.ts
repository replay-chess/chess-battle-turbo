import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  fieldsFromSnapshot,
  isEntitled,
  isInPauseWindow,
  pickPrimarySubscription,
  shouldApplySnapshot,
  summarizeEntitlement,
  type EntitlementRecord,
  type SubscriptionSnapshot,
} from "./entitlement-rules";

const NOW = new Date("2026-09-10T12:00:00Z");
const FUTURE = new Date("2026-10-10T12:00:00Z");
const PAST = new Date("2026-08-10T12:00:00Z");

const catalog = { monthly: "pdt_m", yearly: "pdt_y", legacy: ["pdt_old"] };

function record(overrides: Partial<EntitlementRecord> = {}): EntitlementRecord {
  return {
    plan: null,
    planInterval: null,
    subscriptionId: null,
    subscriptionStatus: null,
    subscriptionProductId: null,
    currentPeriodEnd: null,
    cancelAtPeriodEnd: false,
    subscriptionUpdatedAt: null,
    ...overrides,
  };
}

function snapshot(overrides: Partial<SubscriptionSnapshot> = {}): SubscriptionSnapshot {
  return {
    subscription_id: "sub_1",
    product_id: "pdt_m",
    status: "active",
    next_billing_date: FUTURE.toISOString(),
    cancel_at_next_billing_date: false,
    created_at: PAST.toISOString(),
    payment_frequency_interval: "Month",
    customer: { customer_id: "cus_1", email: "a@b.c" },
    ...overrides,
  };
}

describe("isEntitled", () => {
  it("grants access to active subscriptions", () => {
    assert.equal(isEntitled(record({ subscriptionStatus: "active" }), NOW), true);
  });

  it("keeps access until the period ends after a failed renewal", () => {
    for (const status of ["on_hold", "past_due"]) {
      assert.equal(
        isEntitled(record({ subscriptionStatus: status, currentPeriodEnd: FUTURE }), NOW),
        true,
        status,
      );
      assert.equal(
        isEntitled(record({ subscriptionStatus: status, currentPeriodEnd: PAST }), NOW),
        false,
        status,
      );
    }
  });

  it("revokes access for an immediate cancellation even before the period ends", () => {
    // Immediate cancel / refund: Dodo reports `cancelled` with
    // cancel_at_next_billing_date=false and a future next_billing_date.
    assert.equal(
      isEntitled(
        record({ subscriptionStatus: "cancelled", currentPeriodEnd: FUTURE, cancelAtPeriodEnd: false }),
        NOW,
      ),
      false,
    );
  });

  it("keeps access until the period ends for a scheduled cancellation", () => {
    assert.equal(
      isEntitled(
        record({ subscriptionStatus: "cancelled", currentPeriodEnd: FUTURE, cancelAtPeriodEnd: true }),
        NOW,
      ),
      true,
    );
    assert.equal(
      isEntitled(
        record({ subscriptionStatus: "cancelled", currentPeriodEnd: PAST, cancelAtPeriodEnd: true }),
        NOW,
      ),
      false,
    );
    assert.equal(
      isEntitled(
        record({ subscriptionStatus: "cancelled", currentPeriodEnd: null, cancelAtPeriodEnd: true }),
        NOW,
      ),
      false,
    );
  });

  it("denies everything else", () => {
    for (const status of [null, "pending", "paused", "expired", "failed"]) {
      assert.equal(
        isEntitled(record({ subscriptionStatus: status, currentPeriodEnd: FUTURE }), NOW),
        false,
        String(status),
      );
    }
  });
});

describe("fieldsFromSnapshot", () => {
  it("maps a yearly subscription onto the user row", () => {
    const fields = fieldsFromSnapshot(
      snapshot({ product_id: "pdt_y", payment_frequency_interval: "Year" }),
      catalog,
    );
    assert.equal(fields.plan, "player");
    assert.equal(fields.planInterval, "year");
    assert.equal(fields.subscriptionStatus, "active");
    assert.equal(fields.currentPeriodEnd?.toISOString(), FUTURE.toISOString());
    // No timestamps: the writer stamps the write time and the provider time, never now() here.
    assert.equal("subscriptionUpdatedAt" in fields, false);
    assert.equal("subscriptionSourceAt" in fields, false);
  });

  it("falls back to the billing interval for unknown products", () => {
    const fields = fieldsFromSnapshot(
      snapshot({ product_id: "pdt_other", payment_frequency_interval: "Year" }),
      catalog,
    );
    assert.equal(fields.planInterval, "year");
    assert.equal(fields.plan, "player");
  });

  it("clears the plan for expired subscriptions", () => {
    assert.equal(fieldsFromSnapshot(snapshot({ status: "expired" }), catalog).plan, null);
  });

  it("clears the plan for an immediate cancellation but keeps it for a scheduled one", () => {
    const immediate = fieldsFromSnapshot(
      snapshot({ status: "cancelled", cancel_at_next_billing_date: false }),
      catalog,
    );
    assert.equal(immediate.plan, null);
    assert.equal(immediate.cancelAtPeriodEnd, false);

    const scheduled = fieldsFromSnapshot(
      snapshot({ status: "cancelled", cancel_at_next_billing_date: true }),
      catalog,
    );
    assert.equal(scheduled.plan, "player");
    assert.equal(scheduled.cancelAtPeriodEnd, true);
  });
});

describe("shouldApplySnapshot", () => {
  it("applies when nothing is stored", () => {
    assert.equal(shouldApplySnapshot(record(), snapshot(), NOW, NOW), true);
  });

  it("ignores older events for the same subscription", () => {
    const current = record({ subscriptionId: "sub_1", subscriptionUpdatedAt: NOW });
    assert.equal(shouldApplySnapshot(current, snapshot(), PAST, NOW), false);
    assert.equal(shouldApplySnapshot(current, snapshot(), FUTURE, NOW), true);
    assert.equal(shouldApplySnapshot(current, snapshot(), null, NOW), true);
  });

  it("orders by subscriptionSourceAt when set, falling back to subscriptionUpdatedAt", () => {
    // Written by an API refresh after a webhook: updatedAt is the write time, sourceAt the webhook's time.
    const current = record({ subscriptionId: "sub_1", subscriptionUpdatedAt: FUTURE, subscriptionSourceAt: PAST });
    assert.equal(shouldApplySnapshot(current, snapshot(), NOW, NOW), true, "newer than sourceAt applies");
    const older = new Date(PAST.getTime() - 1000);
    assert.equal(shouldApplySnapshot(current, snapshot(), older, NOW), false, "older than sourceAt is stale");
    assert.equal(shouldApplySnapshot(current, snapshot(), PAST, NOW), true, "equal time applies (no-op later)");
  });

  it("does not let an old expired subscription overwrite a new active one", () => {
    const current = record({
      subscriptionId: "sub_new",
      subscriptionStatus: "active",
      currentPeriodEnd: FUTURE,
      subscriptionUpdatedAt: NOW,
    });
    const old = snapshot({ subscription_id: "sub_old", status: "expired" });
    assert.equal(shouldApplySnapshot(current, old, FUTURE, NOW), false);
  });

  it("lets a new active subscription replace an expired one", () => {
    const current = record({
      subscriptionId: "sub_old",
      subscriptionStatus: "expired",
      currentPeriodEnd: PAST,
      subscriptionUpdatedAt: PAST,
    });
    assert.equal(shouldApplySnapshot(current, snapshot({ subscription_id: "sub_new" }), NOW, NOW), true);
  });
});

describe("pickPrimarySubscription", () => {
  it("prefers active, then grace period, then newest", () => {
    const expired = snapshot({ subscription_id: "expired", status: "expired", created_at: FUTURE.toISOString() });
    const grace = snapshot({
      subscription_id: "grace",
      status: "cancelled",
      cancel_at_next_billing_date: true,
    });
    const active = snapshot({ subscription_id: "active" });
    assert.equal(pickPrimarySubscription([expired, grace, active], NOW)?.subscription_id, "active");
    assert.equal(pickPrimarySubscription([expired, grace], NOW)?.subscription_id, "grace");
    assert.equal(pickPrimarySubscription([expired], NOW)?.subscription_id, "expired");
    assert.equal(pickPrimarySubscription([], NOW), null);
  });

  it("does not rank an immediately cancelled subscription above a newer ended one", () => {
    const immediate = snapshot({
      subscription_id: "immediate",
      status: "cancelled",
      cancel_at_next_billing_date: false,
      created_at: PAST.toISOString(),
    });
    const expired = snapshot({ subscription_id: "expired", status: "expired", created_at: NOW.toISOString() });
    assert.equal(pickPrimarySubscription([immediate, expired], NOW)?.subscription_id, "expired");
  });
});

describe("summarizeEntitlement", () => {
  it("produces a client-safe summary", () => {
    const summary = summarizeEntitlement(
      record({
        subscriptionId: "sub_1",
        subscriptionStatus: "cancelled",
        subscriptionProductId: "pdt_y",
        planInterval: "year",
        currentPeriodEnd: FUTURE,
        cancelAtPeriodEnd: true,
      }),
      catalog,
      NOW,
    );
    assert.deepEqual(summary, {
      entitled: true,
      plan: "player",
      planKey: "yearly",
      interval: "year",
      priceCents: 5000,
      status: "cancelled",
      subscriptionId: "sub_1",
      currentPeriodEnd: FUTURE.toISOString(),
      cancelAtPeriodEnd: true,
      trial: { active: false, used: false, endsAt: null, daysLeft: 0 },
    });
  });

  it("reports an active trial with days left", () => {
    const start = new Date(NOW.getTime() - 2 * 86_400_000);
    const end = new Date(NOW.getTime() + 5 * 86_400_000);
    const summary = summarizeEntitlement(
      {
        ...record({
          subscriptionId: "sub_t",
          subscriptionStatus: "active",
          subscriptionProductId: "pdt_m",
          planInterval: "month",
          currentPeriodEnd: end,
        }),
        trialStartedAt: start,
        trialEndsAt: end,
      },
      catalog,
      NOW,
    );
    assert.equal(summary.entitled, true);
    assert.deepEqual(summary.trial, { active: true, used: true, endsAt: end.toISOString(), daysLeft: 5 });
  });

  it("a trial cancelled during the window keeps access to the end and never reads as active once lapsed", () => {
    const start = new Date(NOW.getTime() - 9 * 86_400_000);
    const end = new Date(NOW.getTime() - 2 * 86_400_000);
    const summary = summarizeEntitlement(
      {
        ...record({
          subscriptionId: "sub_t",
          subscriptionStatus: "cancelled",
          subscriptionProductId: "pdt_m",
          planInterval: "month",
          currentPeriodEnd: end,
          cancelAtPeriodEnd: true,
        }),
        trialStartedAt: start,
        trialEndsAt: end,
      },
      catalog,
      NOW,
    );
    assert.equal(summary.entitled, false);
    assert.equal(summary.trial.active, false);
    assert.equal(summary.trial.used, true);
  });
});

describe("isEntitled inside a pause window (P10 D6)", () => {
  const FROM = new Date("2026-11-12T00:00:00Z");
  const UNTIL = new Date("2026-12-12T00:00:00Z");
  const paused = (overrides: Partial<EntitlementRecord> = {}) =>
    record({ subscriptionStatus: "active", currentPeriodEnd: UNTIL, pausedFrom: FROM, pausedUntil: UNTIL, ...overrides });

  it("is true before the window starts", () => {
    assert.equal(isEntitled(paused(), new Date(FROM.getTime() - 1)), true);
  });

  it("is false from the first millisecond of the window up to the last", () => {
    assert.equal(isEntitled(paused(), FROM), false);
    assert.equal(isEntitled(paused(), new Date("2026-11-30T12:00:00Z")), false);
    assert.equal(isEntitled(paused(), new Date(UNTIL.getTime() - 1)), false);
  });

  it("is true again at pausedUntil (the window is half open)", () => {
    assert.equal(isEntitled(paused(), UNTIL), true);
  });

  it("ignores a half-set window", () => {
    const at = new Date("2026-11-20T00:00:00Z");
    assert.equal(isEntitled(paused({ pausedUntil: null }), at), true);
    assert.equal(isEntitled(paused({ pausedFrom: null }), at), true);
  });

  it("removes access for grace and scheduled-cancel statuses inside the window too", () => {
    const at = new Date("2026-11-20T00:00:00Z");
    assert.equal(isEntitled(paused({ subscriptionStatus: "on_hold" }), at), false);
    assert.equal(isEntitled(paused({ subscriptionStatus: "cancelled", cancelAtPeriodEnd: true }), at), false);
  });

  it("leaves rows without pause columns exactly as before", () => {
    assert.equal(isEntitled(record({ subscriptionStatus: "active" }), NOW), true);
    assert.equal(isEntitled(record({ subscriptionStatus: "paused" }), NOW), false);
  });

  it("isInPauseWindow reports the same half-open window", () => {
    assert.equal(isInPauseWindow({ pausedFrom: FROM, pausedUntil: UNTIL }, new Date(FROM.getTime() - 1)), false);
    assert.equal(isInPauseWindow({ pausedFrom: FROM, pausedUntil: UNTIL }, FROM), true);
    assert.equal(isInPauseWindow({ pausedFrom: FROM, pausedUntil: UNTIL }, UNTIL), false);
    assert.equal(isInPauseWindow({ pausedFrom: null, pausedUntil: null }, FROM), false);
  });
});

describe("p10FieldsFromSnapshot (P10 §7.5)", () => {
  const catalog = { monthly: "pdt_m", yearly: "pdt_y" };
  const snap = (over: Partial<import("./entitlement-rules").SubscriptionSnapshot> = {}) => ({
    subscription_id: "sub_1",
    product_id: "pdt_y",
    status: "active",
    next_billing_date: "2027-10-30T09:00:00.000Z",
    cancel_at_next_billing_date: false,
    customer: { customer_id: "cus_1", email: "a@example.com" },
    ...over,
  });
  const none = { pausedFrom: null, pausedUntil: null };

  it("a scheduled change to a sold plan → its key and date; none → cleared; absent key → untouched", async () => {
    const { p10FieldsFromSnapshot } = await import("./entitlement-rules");
    assert.deepEqual(p10FieldsFromSnapshot(snap({ scheduled_change: { product_id: "pdt_m", effective_at: "2027-10-30T09:00:00.000Z" } }), catalog, none), {
      scheduledPlanKey: "monthly",
      scheduledChangeAt: new Date("2027-10-30T09:00:00.000Z"),
    });
    assert.deepEqual(p10FieldsFromSnapshot(snap({ scheduled_change: null }), catalog, none), { scheduledPlanKey: null, scheduledChangeAt: null });
    assert.deepEqual(p10FieldsFromSnapshot(snap({ scheduled_change: { product_id: "pdt_other", effective_at: "2027-10-30T09:00:00.000Z" } }), catalog, none), {
      scheduledPlanKey: null,
      scheduledChangeAt: null,
    });
    assert.deepEqual(p10FieldsFromSnapshot(snap(), catalog, none), {});
  });

  it("the provider's paused-at; the pause window cleared after a renewal past pausedUntil or a terminal status, kept otherwise", async () => {
    const { p10FieldsFromSnapshot } = await import("./entitlement-rules");
    const window = { pausedFrom: new Date("2026-11-12T09:00:00Z"), pausedUntil: new Date("2026-12-12T09:00:00Z") };
    assert.deepEqual(p10FieldsFromSnapshot(snap({ paused_at: "2026-11-12T09:00:00Z" }), catalog, none), { pausedAt: new Date("2026-11-12T09:00:00Z") });
    // The D6 deferral itself (next billing = pausedUntil) keeps the window.
    assert.deepEqual(p10FieldsFromSnapshot(snap({ next_billing_date: "2026-12-12T09:00:00Z" }), catalog, window), {});
    assert.deepEqual(p10FieldsFromSnapshot(snap({ next_billing_date: "2027-01-12T09:00:00Z" }), catalog, window), { pausedFrom: null, pausedUntil: null });
    assert.deepEqual(p10FieldsFromSnapshot(snap({ status: "cancelled", next_billing_date: "2026-12-12T09:00:00Z" }), catalog, window), { pausedFrom: null, pausedUntil: null });
  });

  it("summarizeEntitlement marks `paused` only inside the window (absent otherwise, so P4's summaries are unchanged)", async () => {
    const { summarizeEntitlement } = await import("./entitlement-rules");
    const record = {
      plan: "player",
      planInterval: "month",
      subscriptionId: "sub_1",
      subscriptionStatus: "active",
      subscriptionProductId: "pdt_m",
      currentPeriodEnd: new Date("2026-12-12T09:00:00Z"),
      cancelAtPeriodEnd: false,
      subscriptionUpdatedAt: null,
      pausedFrom: new Date("2026-11-12T09:00:00Z"),
      pausedUntil: new Date("2026-12-12T09:00:00Z"),
    };
    const inside = summarizeEntitlement(record, catalog, new Date("2026-11-20T00:00:00Z"));
    assert.equal(inside.paused, true);
    assert.equal(inside.entitled, false);
    const before = summarizeEntitlement(record, catalog, new Date("2026-11-01T00:00:00Z"));
    assert.equal("paused" in before, false);
    assert.equal(before.entitled, true);
  });
});

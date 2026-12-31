import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as contract from "@repo/contracts/http/billing";
import {
  cancelFlowEntry,
  deriveMembershipView,
  MEMBERSHIP_CLIENT_STATES,
  MEMBERSHIP_VIEW_STATES,
  membershipPill,
  planDisplayName,
  type MembershipActions,
  type MembershipRow,
  type MembershipViewOptions,
} from "./membership-view";

const DAY = 24 * 60 * 60 * 1000;
const NOW = new Date("2026-10-30T10:00:00Z");
const PERIOD_END = new Date("2026-11-12T00:00:00Z");
const catalog = { monthly: "pdt_m", yearly: "pdt_y", lifetime: "pdt_life" };
/** A lifetime purchase (DESIGN "Lifetime"): active, no period end, planInterval `lifetime`, subscriptionId = the order. */
const LIFETIME: Partial<MembershipRow> = {
  planInterval: "lifetime",
  subscriptionId: "ord_1",
  subscriptionProductId: "pdt_life",
  currentPeriodEnd: null,
};
const OPTS: MembershipViewOptions = { catalog, locale: "en-GB", timeZone: "UTC" };

function row(overrides: Partial<MembershipRow> = {}): MembershipRow {
  return {
    plan: "player",
    planInterval: "month",
    subscriptionId: "sub_1",
    subscriptionStatus: "active",
    subscriptionProductId: "pdt_m",
    currentPeriodEnd: PERIOD_END,
    cancelAtPeriodEnd: false,
    subscriptionUpdatedAt: new Date("2026-10-12T00:00:00Z"),
    trialStartedAt: null,
    trialEndsAt: null,
    role: "USER",
    billingCustomerId: "cus_1",
    scheduledPlanKey: null,
    scheduledChangeAt: null,
    pausedFrom: null,
    pausedUntil: null,
    lastPausedAt: null,
    lastPaymentFailedAt: null,
    lastPaymentFailureReason: null,
    membershipEndedAt: null,
    ...overrides,
  };
}

const view = (overrides: Partial<MembershipRow> = {}, now = NOW, opts: Partial<MembershipViewOptions> = {}) =>
  deriveMembershipView(row(overrides), now, { ...OPTS, ...opts });

const NONE: MembershipActions = {
  switchTo: [],
  cancel: false,
  resume: false,
  keepYearly: false,
  pause: false,
  cancelPause: false,
  resumeNow: false,
  updatePayment: false,
  portal: true,
  renew: false,
  startTrial: false,
};

// A trial that started 2.4 days before NOW and ends 4.6 days after it.
const TRIAL_START = new Date(NOW.getTime() - 2.4 * DAY);
const TRIAL_END = new Date(TRIAL_START.getTime() + 7 * DAY);
const trialRow: Partial<MembershipRow> = { trialStartedAt: TRIAL_START, trialEndsAt: TRIAL_END, currentPeriodEnd: TRIAL_END };

describe("state enumeration", () => {
  it("agrees with the contract's state list", () => {
    assert.deepEqual([...MEMBERSHIP_VIEW_STATES], [...contract.MEMBERSHIP_VIEW_STATES]);
    assert.deepEqual([...MEMBERSHIP_CLIENT_STATES], [...contract.MEMBERSHIP_CLIENT_STATES]);
  });

  it("lists 11 server states and 2 client states: the 13 designed states", () => {
    assert.equal(MEMBERSHIP_VIEW_STATES.length, 11);
    assert.deepEqual([...MEMBERSHIP_CLIENT_STATES], ["loading", "error"]);
    assert.equal(new Set([...MEMBERSHIP_VIEW_STATES, ...MEMBERSHIP_CLIENT_STATES]).size, 13);
  });
});

describe("deriveMembershipView: §8.1 rows in precedence order", () => {
  it("1. no subscription: free, or expired once a trial was used", () => {
    assert.equal(view({ subscriptionId: null, subscriptionStatus: null }).state, "free");
    const usedTrial = view({ subscriptionId: null, subscriptionStatus: null, currentPeriodEnd: null, trialStartedAt: TRIAL_START, trialEndsAt: TRIAL_END });
    assert.equal(usedTrial.state, "expired");
    // verify-1 UI 3: the ended trial's own end is the "Ended on" date (no period end, no ended-at column).
    assert.equal(usedTrial.periodEnd, TRIAL_END.toISOString());
  });

  it("2. a pending checkout is free (and still offers the trial)", () => {
    const v = view({ subscriptionStatus: "pending" });
    assert.equal(v.state, "free");
    assert.equal(v.actions.startTrial, true);
    assert.equal(v.plan.key, null);
  });

  it("3. a pause window (scheduled or active) or a provider pause is paused, before trial and past due", () => {
    const from = new Date(NOW.getTime() + 5 * DAY);
    const until = new Date(from.getTime() + 30 * DAY);
    const scheduled = view({ pausedFrom: from, pausedUntil: until });
    assert.equal(scheduled.state, "paused");
    assert.equal(scheduled.pause?.phase, "scheduled");
    const active = view({ pausedFrom: from, pausedUntil: until }, new Date(from.getTime() + DAY));
    assert.equal(active.state, "paused");
    assert.equal(active.pause?.phase, "active");
    assert.equal(view({ subscriptionStatus: "paused", pausedAt: NOW }).state, "paused");
    // Precedence: a paused row that is also past due or cancelling still reads paused.
    assert.equal(view({ pausedFrom: from, pausedUntil: until, subscriptionStatus: "on_hold" }).state, "paused");
    assert.equal(view({ pausedFrom: from, pausedUntil: until, cancelAtPeriodEnd: true }).state, "paused");
  });

  it("4. trial + cancelAtPeriodEnd is trial_cancelled", () => {
    assert.equal(view({ ...trialRow, cancelAtPeriodEnd: true }).state, "trial_cancelled");
  });

  it("5. an entitled trial is trial", () => {
    assert.equal(view(trialRow).state, "trial");
  });

  it("6. entitled + on_hold/past_due is past_due", () => {
    assert.equal(view({ subscriptionStatus: "on_hold" }).state, "past_due");
    assert.equal(view({ subscriptionStatus: "past_due" }).state, "past_due");
  });

  it("7. entitled + cancelAtPeriodEnd is cancelling (active or provider-cancelled at period end)", () => {
    assert.equal(view({ cancelAtPeriodEnd: true }).state, "cancelling");
    assert.equal(view({ subscriptionStatus: "cancelled", cancelAtPeriodEnd: true }).state, "cancelling");
  });

  it("8. entitled + a future scheduled change is switching; a past one is ignored", () => {
    const yearly = { subscriptionProductId: "pdt_y", planInterval: "year" } as const;
    const v = view({ ...yearly, scheduledPlanKey: "monthly", scheduledChangeAt: PERIOD_END });
    assert.equal(v.state, "switching");
    assert.deepEqual(v.scheduledChange, { planKey: "monthly", effectiveAt: PERIOD_END.toISOString() });
    const past = view({ ...yearly, scheduledPlanKey: "monthly", scheduledChangeAt: new Date(NOW.getTime() - 1) });
    assert.equal(past.state, "active_yearly");
    assert.equal(past.scheduledChange, null);
  });

  it("9. not entitled is expired (ended period, immediate cancel, failed)", () => {
    assert.equal(view({ currentPeriodEnd: new Date(NOW.getTime() - DAY), subscriptionStatus: "on_hold" }).state, "expired");
    assert.equal(view({ subscriptionStatus: "cancelled", cancelAtPeriodEnd: false }).state, "expired");
    assert.equal(view({ subscriptionStatus: "expired" }).state, "expired");
    assert.equal(view({ subscriptionStatus: "failed" }).state, "expired");
  });

  it("a lifetime purchase is lifetime: no renewal date, US$200, nothing to switch, cancel or pause", () => {
    const v = view(LIFETIME);
    assert.equal(v.state, "lifetime");
    assert.deepEqual(v.plan, { key: "lifetime", name: "Coaching Lifetime", priceCents: 20000, currency: "USD", interval: null });
    assert.equal(v.periodEnd, null);
    assert.deepEqual(v.actions, NONE, "only the portal (billing history)");
    // A lifetime row on a product this environment's catalogue does not list is still the lifetime plan.
    assert.equal(view({ ...LIFETIME, subscriptionProductId: "pdt_other_env" }).state, "lifetime");
    assert.equal(view({ ...LIFETIME, billingCustomerId: null }).actions.portal, false);
  });

  it("a refunded lifetime purchase is expired", () => {
    const ended = new Date(NOW.getTime() - DAY);
    const v = view({ ...LIFETIME, plan: null, subscriptionStatus: "cancelled", currentPeriodEnd: ended });
    assert.equal(v.state, "expired");
    assert.equal(v.actions.renew, true);
  });

  it("10. an unknown product reads by its stored interval, without a price or a switch", () => {
    const unknown = view({ subscriptionProductId: "pdt_mystery" });
    assert.equal(unknown.state, "active");
    assert.equal(unknown.plan.key, null);
    assert.equal(unknown.plan.priceCents, null);
    assert.deepEqual(unknown.actions.switchTo, []);
  });

  it("11. yearly interval is active_yearly", () => {
    const v = view({ subscriptionProductId: "pdt_y", planInterval: "year" });
    assert.equal(v.state, "active_yearly");
    assert.equal(v.plan.priceCents, 5000);
  });

  it("12. otherwise active", () => {
    const v = view();
    assert.equal(v.state, "active");
    assert.deepEqual(v.plan, { key: "monthly", name: "Coaching", priceCents: 500, currency: "USD", interval: "month" });
  });
});

describe("boundary instants", () => {
  it("trialEndsAt − 1 ms is the trial; trialEndsAt itself is not", () => {
    const before = view(trialRow, new Date(TRIAL_END.getTime() - 1));
    assert.equal(before.state, "trial");
    assert.equal(before.trial.day, 7);
    assert.equal(before.trial.daysLeft, 1);
    const at = view({ ...trialRow, currentPeriodEnd: new Date(TRIAL_END.getTime() + 30 * DAY) }, TRIAL_END);
    assert.equal(at.state, "active");
    assert.equal(at.trial.active, false);
    assert.equal(at.trial.used, true);
    assert.equal(at.trial.day, null);
    assert.equal(at.trial.daysLeft, 0);
  });

  it("pausedFrom − 1 ms is scheduled, pausedFrom is active, pausedUntil is no longer paused", () => {
    const from = new Date("2026-11-12T00:00:00Z");
    const until = new Date("2026-12-12T00:00:00Z");
    const r = { pausedFrom: from, pausedUntil: until, currentPeriodEnd: from, lastPausedAt: NOW };
    assert.equal(view(r, new Date(from.getTime() - 1)).pause?.phase, "scheduled");
    assert.equal(view(r, from).pause?.phase, "active");
    assert.equal(view(r, new Date(from.getTime() + 1)).pause?.phase, "active");
    // At pausedUntil the window is over; the renewal webhook has not moved the period yet, so access is gone.
    const after = view(r, until);
    assert.notEqual(after.state, "paused");
    assert.equal(after.pause, null);
    // Once the renewal lands (period end past the window) the member is active again.
    assert.equal(view({ ...r, currentPeriodEnd: new Date("2027-01-12T00:00:00Z") }, until).state, "active");
  });
});

describe("actions per state (§8.1 table)", () => {
  const cases: [string, Partial<MembershipRow>, Partial<MembershipActions>, Date?][] = [
    ["active", {}, { switchTo: ["yearly"], cancel: true, pause: true }],
    ["active_yearly", { subscriptionProductId: "pdt_y", planInterval: "year" }, { switchTo: ["monthly"], cancel: true, pause: true }],
    ["lifetime", LIFETIME, {}],
    ["trial", trialRow, { switchTo: ["yearly"], cancel: true }],
    ["trial", { ...trialRow, subscriptionProductId: "pdt_y", planInterval: "year" }, { switchTo: ["monthly"], cancel: true }],
    ["trial_cancelled", { ...trialRow, cancelAtPeriodEnd: true }, { resume: true }],
    ["cancelling", { cancelAtPeriodEnd: true }, { resume: true }],
    [
      "switching",
      { subscriptionProductId: "pdt_y", planInterval: "year", scheduledPlanKey: "monthly", scheduledChangeAt: PERIOD_END },
      { keepYearly: true },
    ],
    ["past_due", { subscriptionStatus: "on_hold" }, { updatePayment: true }],
    ["paused", { pausedFrom: PERIOD_END, pausedUntil: new Date(PERIOD_END.getTime() + 30 * DAY) }, { cancelPause: true }],
    [
      "paused",
      { pausedFrom: PERIOD_END, pausedUntil: new Date(PERIOD_END.getTime() + 30 * DAY) },
      { resumeNow: true },
      new Date(PERIOD_END.getTime() + DAY),
    ],
    ["expired", { subscriptionStatus: "expired" }, { renew: true }],
    ["free", { subscriptionId: null, subscriptionStatus: null, billingCustomerId: null }, { startTrial: true, portal: false }],
  ];
  for (const [state, overrides, expected, at] of cases) {
    it(`${state}${at ? " (active pause)" : ""}${overrides.planInterval === "year" && state === "trial" ? " (yearly trial)" : ""}`, () => {
      const v = view(overrides, at ?? NOW);
      assert.equal(v.state, state);
      assert.deepEqual(v.actions, { ...NONE, ...expected });
    });
  }

  it("free after a used trial (expired) renews; free with a never-started subscription still starts a trial", () => {
    assert.equal(view({ subscriptionId: null, subscriptionStatus: null, trialStartedAt: TRIAL_START, trialEndsAt: TRIAL_END }).actions.renew, true);
    const used = view({ subscriptionStatus: "pending", trialStartedAt: TRIAL_START, trialEndsAt: TRIAL_END });
    assert.equal(used.state, "free");
    assert.equal(used.actions.startTrial, false);
    assert.equal(used.actions.renew, true);
  });

  it("portal follows the provider customer id", () => {
    assert.equal(view({ billingCustomerId: null }).actions.portal, false);
    assert.equal(view({ billingCustomerId: "cus_9" }).actions.portal, true);
  });
});

describe("pauseEligible", () => {
  it("paused 364 days ago: no pause; 366 days ago: pause", () => {
    assert.equal(view({ lastPausedAt: new Date(NOW.getTime() - 364 * DAY) }).actions.pause, false);
    assert.equal(view({ lastPausedAt: new Date(NOW.getTime() - 366 * DAY) }).actions.pause, true);
  });

  it("PAUSE_MODE=off hides it; an unknown product (no price) hides it", () => {
    assert.equal(view({}, NOW, { pauseMode: "off" }).actions.pause, false);
    assert.equal(view({}, NOW, { pauseMode: "provider" }).actions.pause, true);
    assert.equal(view({ subscriptionProductId: "pdt_mystery" }).actions.pause, false);
  });
});

describe("notes", () => {
  it("admin without a membership", () => {
    assert.deepEqual(view({ role: "ADMIN", subscriptionId: null, subscriptionStatus: null }).notes, ["admin_no_membership"]);
    assert.deepEqual(view({ role: "ADMIN", subscriptionStatus: "expired" }).notes, ["admin_no_membership"]);
    assert.deepEqual(view({ role: "ADMIN" }).notes, []);
  });

  it("paywall off", () => {
    assert.deepEqual(view({}, NOW, { paywallOff: true }).notes, ["paywall_off"]);
  });
});

describe("summary and pill", () => {
  it("matches the boards' M.summary rule", () => {
    assert.equal(view({ subscriptionId: null, subscriptionStatus: null }).summary, "No membership");
    assert.equal(view(trialRow).summary, "Coaching · trial");
    assert.equal(view({ ...trialRow, cancelAtPeriodEnd: true }).summary, "Coaching · trial");
    assert.equal(view({ pausedFrom: PERIOD_END, pausedUntil: new Date(PERIOD_END.getTime() + 30 * DAY) }).summary, "Coaching · paused");
    assert.equal(view().summary, "Coaching · active");
    assert.equal(view({ subscriptionProductId: "pdt_y", planInterval: "year" }).summary, "Coaching · yearly · active");
    assert.equal(view(LIFETIME).summary, "Coaching · lifetime");
    assert.equal(view({ subscriptionStatus: "on_hold" }).summary, "Coaching · payment issue");
    assert.equal(view({ cancelAtPeriodEnd: true }).summary, "Coaching · cancels 12 Nov");
    assert.equal(view({ subscriptionStatus: "expired" }).summary, "Coaching · ended");
    assert.equal(
      view({ subscriptionProductId: "pdt_y", planInterval: "year", scheduledPlanKey: "monthly", scheduledChangeAt: PERIOD_END }).summary,
      "Coaching · yearly · switching",
    );
  });

  it("pill dates follow the member's zone and drop the year only inside the current year", () => {
    const v = view({ cancelAtPeriodEnd: true, currentPeriodEnd: new Date("2026-11-11T19:00:00Z") });
    assert.equal(membershipPill(v, { locale: "en-GB", timeZone: "Asia/Kolkata", now: NOW }).text, "Cancels 12 Nov");
    assert.equal(membershipPill(v, { locale: "en-GB", timeZone: "UTC", now: NOW }).text, "Cancels 11 Nov");
    assert.equal(membershipPill(v, { locale: "en-GB", timeZone: "UTC", now: new Date("2025-12-01T00:00:00Z") }).text, "Cancels 11 Nov 2026");
    assert.equal(membershipPill(view({ ...trialRow, cancelAtPeriodEnd: true }), { now: NOW, timeZone: "UTC" }).text, "Trial ends 4 Nov");
    assert.equal(membershipPill(view({ subscriptionStatus: "on_hold" })).tone, "bad");
  });

  it("plan display names", () => {
    assert.equal(planDisplayName(view()), "Coaching");
    assert.equal(planDisplayName(view({ subscriptionProductId: "pdt_y", planInterval: "year" })), "Coaching · yearly");
    assert.equal(planDisplayName(view(LIFETIME)), "Coaching Lifetime");
    assert.equal(planDisplayName(view({ subscriptionId: null, subscriptionStatus: null })), "No membership");
  });
});

describe("contract", () => {
  it("every derived view parses with the MembershipView schema", () => {
    const rows: Partial<MembershipRow>[] = [
      {},
      { subscriptionId: null, subscriptionStatus: null },
      { subscriptionStatus: "pending" },
      trialRow,
      { ...trialRow, cancelAtPeriodEnd: true },
      { cancelAtPeriodEnd: true },
      { subscriptionProductId: "pdt_y", planInterval: "year", scheduledPlanKey: "monthly", scheduledChangeAt: PERIOD_END },
      { subscriptionStatus: "on_hold", lastPaymentFailedAt: NOW, lastPaymentFailureReason: "x".repeat(400) },
      LIFETIME,
      { subscriptionProductId: "pdt_mystery" },
      { subscriptionStatus: "expired", role: "ADMIN" },
      { pausedFrom: PERIOD_END, pausedUntil: new Date(PERIOD_END.getTime() + 30 * DAY) },
      { subscriptionStatus: "paused", pausedAt: NOW },
    ];
    for (const r of rows) {
      const v = view(r, NOW, { paywallOff: true });
      const parsed = contract.MembershipView.safeParse(v);
      assert.equal(parsed.success, true, `${v.state}: ${parsed.success ? "" : parsed.error.message}`);
    }
  });
});

describe("view fields", () => {
  it("trial block: day 3 of 7 with 5 days left", () => {
    const v = view(trialRow);
    assert.deepEqual(v.trial, {
      active: true,
      used: true,
      startedAt: TRIAL_START.toISOString(),
      endsAt: TRIAL_END.toISOString(),
      day: 3,
      daysLeft: 5,
    });
  });

  it("payment, freshness, cancelledAt, expired period end", () => {
    const failed = new Date("2026-10-12T08:00:00Z");
    const v = view(
      { subscriptionStatus: "on_hold", lastPaymentFailedAt: failed, lastPaymentFailureReason: "card_declined" },
      NOW,
      { nextRetryAt: new Date("2026-11-01T00:00:00Z") },
    );
    assert.deepEqual(v.payment, { lastFailedAt: failed.toISOString(), reason: "card_declined", nextRetryAt: "2026-11-01T00:00:00.000Z" });
    assert.deepEqual(v.freshness, { source: "db", subscriptionUpdatedAt: "2026-10-12T00:00:00.000Z" });
    const asked = new Date("2026-10-30T09:00:00Z");
    assert.equal(view({ cancelAtPeriodEnd: true }, NOW, { cancelledAt: asked }).cancelledAt, asked.toISOString());
    assert.equal(view({}, NOW, { cancelledAt: asked }).cancelledAt, null);
    const ended = new Date("2026-10-12T00:00:00Z");
    assert.equal(view({ subscriptionStatus: "expired", membershipEndedAt: ended }).periodEnd, ended.toISOString());
  });
});

describe("legacy viewFromStore vectors (MembershipSection.tsx:65)", () => {
  // The old section read the store's flattened view: !entitled → not a member; on_hold/past_due → payment issue;
  // cancelled without cancelAtPeriodEnd, expired, failed → terminal; cancelAtPeriodEnd and not terminal → cancelling;
  // a scheduled change → downgrade pending; trial.active → trial. (Its `legacy` vector, the retired $8 plan, is gone.)
  const vectors: [string, Partial<MembershipRow>, string][] = [
    ["not entitled, never subscribed", { subscriptionId: null, subscriptionStatus: null }, "free"],
    ["entitled active monthly", {}, "active"],
    ["entitled active yearly", { subscriptionProductId: "pdt_y", planInterval: "year" }, "active_yearly"],
    ["payment issue on_hold", { subscriptionStatus: "on_hold" }, "past_due"],
    ["payment issue past_due", { subscriptionStatus: "past_due" }, "past_due"],
    ["payment issue after period end", { subscriptionStatus: "past_due", currentPeriodEnd: new Date(NOW.getTime() - 1) }, "expired"],
    ["immediate cancel is terminal", { subscriptionStatus: "cancelled" }, "expired"],
    ["status expired is terminal", { subscriptionStatus: "expired" }, "expired"],
    ["status failed is terminal", { subscriptionStatus: "failed" }, "expired"],
    ["scheduled cancel", { cancelAtPeriodEnd: true }, "cancelling"],
    ["provider-cancelled at period end", { subscriptionStatus: "cancelled", cancelAtPeriodEnd: true }, "cancelling"],
    ["trial", trialRow, "trial"],
    ["trial cancelling", { ...trialRow, cancelAtPeriodEnd: true }, "trial_cancelled"],
    ["lifetime purchase", LIFETIME, "lifetime"],
    ["paused by provider (no access today)", { subscriptionStatus: "paused" }, "paused"],
  ];
  for (const [name, overrides, state] of vectors) {
    it(name, () => assert.equal(view(overrides).state, state));
  }
});

describe("cancel flow entry (§8.5)", () => {
  it("monthly: both offers; yearly: pause only; trial: trial_offer; lifetime and others closed", () => {
    assert.deepEqual(cancelFlowEntry(view()), { step: "offer", offers: { pause: true, yearly: true }, offerShown: "both" });
    assert.deepEqual(cancelFlowEntry(view({ subscriptionProductId: "pdt_y", planInterval: "year" })), {
      step: "offer",
      offers: { pause: true, yearly: false },
      offerShown: "pause",
    });
    assert.equal(cancelFlowEntry(view(LIFETIME)), null);
    assert.equal(cancelFlowEntry(view(trialRow))?.step, "trial_offer");
    assert.equal(cancelFlowEntry(view({ cancelAtPeriodEnd: true })), null);
    assert.equal(cancelFlowEntry(view({ subscriptionStatus: "on_hold" })), null);
  });

  it("yearly member who paused recently opens at the reason step (Step 1 of 1)", () => {
    const v = view({ subscriptionProductId: "pdt_y", planInterval: "year", lastPausedAt: new Date(NOW.getTime() - 10 * DAY) });
    assert.deepEqual(cancelFlowEntry(v), { step: "reason", offers: { pause: false, yearly: false }, offerShown: "none" });
  });
});

// fix-r23 B: production runs with BILLING_PAYWALL=off; a signed-in user without a plan (no subscription, no customer)
// saw "No membership · Checkout not finished · Start your 7-day free trial", an Inactive pill and a trial to start.
describe("paywall off, no plan held: free for now (fix-r23 B)", () => {
  const FREE_ROW: Partial<MembershipRow> = { plan: null, planInterval: null, subscriptionId: null, subscriptionStatus: null, subscriptionProductId: null, currentPeriodEnd: null, billingCustomerId: null };
  it("free state, nothing to start, renew or manage; the pill and the Settings row say Free for now", () => {
    const v = view(FREE_ROW, NOW, { paywallOff: true });
    assert.equal(v.state, "free");
    assert.deepEqual(v.actions, { ...NONE, portal: false }, "no customer: no portal either");
    assert.equal(v.summary, "Free for now");
    assert.deepEqual(membershipPill(v), { text: "Free for now", tone: "good" });
    assert.equal(v.plan.priceCents, null);
  });
  it("after a used trial too", () => {
    const v = view({ ...FREE_ROW, trialStartedAt: new Date("2026-09-01T00:00:00Z"), trialEndsAt: new Date("2026-09-08T00:00:00Z") }, NOW, { paywallOff: true });
    assert.equal(v.state, "expired", "a used trial is an ended membership, not free");
  });
  it("the paywall on: the ordinary free state (trial to start, No membership)", () => {
    const v = view(FREE_ROW);
    assert.equal(v.actions.startTrial, true);
    assert.equal(v.summary, "No membership");
    assert.deepEqual(membershipPill(v), { text: "Inactive", tone: "neutral" });
  });
  it("a paying member keeps their plan while the paywall is off", () => {
    const v = view({}, NOW, { paywallOff: true });
    assert.equal(v.state, "active");
    assert.equal(v.actions.cancel, true);
    assert.equal(v.actions.portal, true);
  });
});

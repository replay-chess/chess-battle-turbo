import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BILLING_PLANS } from "@/lib/billing/plans";
import {
  formatTrialPrice,
  TRIAL_ENDING_URL,
  TRIAL_PLAN_PRICES,
  trialBackstopWindow,
  trialEndingDedupeKey,
  trialEndingNotification,
  trialEndingRunAt,
  trialSendDecision,
} from "./trial-ending";

const endsAt = new Date("2026-12-09T20:00:00Z"); // 10 Dec 01:30 in Kolkata

describe("trial-ending reminder (§8.17)", () => {
  it("runAt = trialEndsAt − 48 h", () => {
    assert.equal(trialEndingRunAt(endsAt).toISOString(), "2026-12-07T20:00:00.000Z");
  });

  it("one dedupe key per trial", () => {
    assert.equal(trialEndingDedupeKey("u_ref1", endsAt), "trial_ending:u_ref1:2026-12-09");
    assert.notEqual(trialEndingDedupeKey("u_ref1", endsAt), trialEndingDedupeKey("u_ref1", new Date("2027-03-01T00:00:00Z")));
  });

  it("the row: date in the member's zone, the price, the membership link; push only with a device", () => {
    const row = trialEndingNotification({ userRef: "u_ref1", trialEndsAt: endsAt, priceCents: 500, hasPushSubscription: true, timeZone: "Asia/Kolkata" });
    assert.deepEqual(row, {
      kind: "TRIAL_ENDING",
      dedupeKey: "trial_ending:u_ref1:2026-12-09",
      runAt: new Date("2026-12-07T20:00:00Z"),
      title: "Your trial ends on 10 Dec 2026",
      body: "On 10 Dec 2026 we charge $5 for Coaching unless you cancel. Everything stays as it is until then.",
      url: TRIAL_ENDING_URL,
      emailStatus: "PENDING",
      pushStatus: "PENDING",
    });
    assert.equal(TRIAL_ENDING_URL, "/settings/membership");
    const noDevice = trialEndingNotification({ userRef: "u_ref1", trialEndsAt: endsAt, priceCents: 500, hasPushSubscription: false, timeZone: "America/New_York" });
    assert.equal(noDevice.pushStatus, "SKIPPED");
    assert.equal(noDevice.title, "Your trial ends on 9 Dec 2026");
  });

  it("an unknown zone falls back to UTC", () => {
    assert.equal(trialEndingNotification({ userRef: "u", trialEndsAt: endsAt, priceCents: 500, hasPushSubscription: false, timeZone: "Mars/Olympus" }).title, "Your trial ends on 9 Dec 2026");
  });

  it("prices agree with the billing plans and format like the membership screens", () => {
    assert.equal(TRIAL_PLAN_PRICES.monthly, BILLING_PLANS.monthly.priceCents);
    assert.equal(TRIAL_PLAN_PRICES.yearly, BILLING_PLANS.yearly.priceCents);
    assert.equal(formatTrialPrice(500), "$5");
    assert.equal(formatTrialPrice(450), "$4.50");
    assert.equal(formatTrialPrice(5000), "$50");
  });

  it("the backstop covers trials ending in 24-72 h", () => {
    const w = trialBackstopWindow(new Date("2026-12-02T03:00:00Z"));
    assert.equal(w.from.toISOString(), "2026-12-03T03:00:00.000Z");
    assert.equal(w.to.toISOString(), "2026-12-05T03:00:00.000Z");
  });
});

describe("send-time decision", () => {
  const now = new Date("2026-12-07T20:00:00Z");
  const trial = { trialStartedAt: new Date("2026-12-02T20:00:00Z"), trialEndsAt: endsAt, cancelAtPeriodEnd: false, planKey: "monthly" as const };

  it("a running monthly trial sends with the monthly price", () => {
    assert.deepEqual(trialSendDecision(trial, now), { send: true, priceCents: 500, planKey: "monthly" });
  });

  it("a cancelled trial or one that is over is skipped as no_longer_trialing", () => {
    assert.deepEqual(trialSendDecision({ ...trial, cancelAtPeriodEnd: true }, now), { send: false, reason: "no_longer_trialing" });
    assert.deepEqual(trialSendDecision(trial, endsAt), { send: false, reason: "no_longer_trialing" });
    assert.deepEqual(trialSendDecision({ ...trial, trialStartedAt: null }, now), { send: false, reason: "no_longer_trialing" });
  });

  it("a switch to yearly during the trial still sends, with the yearly price", () => {
    assert.deepEqual(trialSendDecision({ ...trial, scheduledPlanKey: "yearly" }, now), { send: true, priceCents: 5000, planKey: "yearly" });
    assert.deepEqual(trialSendDecision({ ...trial, planKey: "yearly" }, now), { send: true, priceCents: 5000, planKey: "yearly" });
  });

  it("a deleted account is skipped", () => {
    assert.deepEqual(trialSendDecision(null, now), { send: false, reason: "account_gone" });
  });
});

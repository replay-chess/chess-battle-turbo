import { test } from "node:test";
import assert from "node:assert/strict";
import {
  TRIAL_DAYS,
  isInTrial,
  isTrialEligible,
  trialDaysLeft,
  trialFieldsFromSnapshot,
  trialDayNumber,
  decideTrial,
  earlyTrialEndFromSnapshot,
  EARLY_CHARGE_MIN_MS,
  isSubscriptionInTrial,
  NEVER_STARTED_STATUSES,
} from "./trial-rules";

const now = new Date("2026-11-01T12:00:00Z");
const day = 24 * 60 * 60 * 1000;

test("trial is 7 days", () => {
  assert.equal(TRIAL_DAYS, 7);
});

test("a brand-new user is eligible for the trial", () => {
  assert.equal(isTrialEligible({ trialStartedAt: null, trialEndsAt: null, subscriptionId: null }), true);
});

test("a user who started a trial is never eligible again, even after cancelling", () => {
  assert.equal(
    isTrialEligible({ trialStartedAt: new Date(now.getTime() - 30 * day), trialEndsAt: null, subscriptionId: null }),
    false,
  );
});

test("a user who ever held a subscription is not eligible", () => {
  assert.equal(isTrialEligible({ trialStartedAt: null, trialEndsAt: null, subscriptionId: "sub_1" }), false);
});

test("isInTrial is true only inside the window", () => {
  const rec = { trialStartedAt: new Date(now.getTime() - 2 * day), trialEndsAt: new Date(now.getTime() + 5 * day) };
  assert.equal(isInTrial(rec, now), true);
  assert.equal(isInTrial(rec, new Date(now.getTime() + 6 * day)), false);
  assert.equal(isInTrial({ trialStartedAt: null, trialEndsAt: null }, now), false);
});

test("days left rounds up and never goes negative", () => {
  assert.equal(trialDaysLeft(new Date(now.getTime() + 5 * day), now), 5);
  assert.equal(trialDaysLeft(new Date(now.getTime() + 4.2 * day), now), 5);
  assert.equal(trialDaysLeft(new Date(now.getTime() + 60_000), now), 1);
  assert.equal(trialDaysLeft(new Date(now.getTime() - day), now), 0);
  assert.equal(trialDaysLeft(null, now), 0);
});

const TRIAL = { start: new Date("2026-11-01T00:00:00Z"), end: new Date("2026-11-08T00:00:00Z") };

test("first trial snapshot records start and end from the snapshot's trial window", () => {
  assert.deepEqual(trialFieldsFromSnapshot({ trialStartedAt: null }, { trial: TRIAL, status: "active" }), {
    trialStartedAt: new Date("2026-11-01T00:00:00Z"),
    trialEndsAt: new Date("2026-11-08T00:00:00Z"),
  });
  // A caller without a status (no never-started check) records it too.
  assert.deepEqual(trialFieldsFromSnapshot({ trialStartedAt: null }, { trial: TRIAL }), { trialStartedAt: TRIAL.start, trialEndsAt: TRIAL.end });
});

test("snapshot without a trial records nothing", () => {
  assert.equal(trialFieldsFromSnapshot({ trialStartedAt: null }, { trial: null, status: "active" }), null);
});

test("an already-recorded trial is never moved by later snapshots", () => {
  assert.equal(trialFieldsFromSnapshot({ trialStartedAt: new Date("2026-10-01T00:00:00Z") }, { trial: TRIAL, status: "active" }), null);
});

test("a subscription that never started (failed, pending) records no trial, so the retry still gets one (FIX-2)", () => {
  for (const status of ["failed", "pending"]) {
    assert.ok(NEVER_STARTED_STATUSES.has(status), status);
    assert.equal(trialFieldsFromSnapshot({ trialStartedAt: null }, { trial: TRIAL, status }), null, status);
  }
  // Every other status of a subscription that started records it (a revoked trial still used the trial).
  for (const status of ["active", "past_due", "on_hold", "paused", "cancelled", "expired"]) {
    assert.ok(trialFieldsFromSnapshot({ trialStartedAt: null }, { trial: TRIAL, status }), status);
  }
});

test("a subscription is in trial only inside its trial window", () => {
  assert.equal(isSubscriptionInTrial({ trial: TRIAL }, new Date("2026-11-05T00:00:00Z")), true);
  assert.equal(isSubscriptionInTrial({ trial: TRIAL }, TRIAL.start), true, "the start instant is inside");
  assert.equal(isSubscriptionInTrial({ trial: TRIAL }, TRIAL.end), false, "the end instant is outside");
  assert.equal(isSubscriptionInTrial({ trial: TRIAL }, new Date("2026-11-08T00:00:01Z")), false);
  assert.equal(isSubscriptionInTrial({ trial: TRIAL }, new Date("2026-10-31T23:59:59Z")), false);
  assert.equal(isSubscriptionInTrial({ trial: null }, new Date("2026-11-02T00:00:00Z")), false);
});

// ── Phase 4 (plan 8.4.3): the ledger joins the eligibility rule ───────────────────────────────────────────────────
test("isTrialEligible with a ledger hit is false; without one the row decides", () => {
  const fresh = { trialStartedAt: null, trialEndsAt: null, subscriptionId: null };
  assert.equal(isTrialEligible(fresh, { ledgerHit: true }), false);
  assert.equal(isTrialEligible(fresh, { ledgerHit: false }), true);
  assert.equal(isTrialEligible({ ...fresh, subscriptionId: "sub_1" }, { ledgerHit: false }), false);
});

test("decideTrial asks the ledger only when the row is eligible", async () => {
  let probes = 0;
  const probe = (hit: boolean, kind: "email" | "handle" | null) => async () => {
    probes++;
    return { hit, kind };
  };
  const fresh = { trialStartedAt: null, trialEndsAt: null, subscriptionId: null };
  assert.deepEqual(await decideTrial(fresh, probe(false, null)), { trial: true, ledger: "miss" });
  assert.deepEqual(await decideTrial(fresh, probe(true, "email")), { trial: false, reason: "ledger", kind: "email" });
  assert.deepEqual(await decideTrial(fresh, probe(true, "handle")), { trial: false, reason: "ledger", kind: "handle" });
  assert.equal(probes, 3);
  assert.deepEqual(await decideTrial({ ...fresh, trialStartedAt: now }, probe(true, "email")), { trial: false, reason: "row" });
  assert.equal(probes, 3, "a returning member costs no ledger statement");
});

test("trialDayNumber is floor(elapsed days) + 1 (P10 §8.2)", () => {
  const start = new Date("2026-10-14T09:30:00Z");
  assert.equal(trialDayNumber(start, start), 1);
  assert.equal(trialDayNumber(start, new Date(start.getTime() + day - 1)), 1);
  assert.equal(trialDayNumber(start, new Date(start.getTime() + day)), 2);
  assert.equal(trialDayNumber(start, new Date(start.getTime() + 2.4 * day)), 3);
  assert.equal(trialDayNumber(null, now), null);
  assert.equal(trialDayNumber(start, new Date(start.getTime() - 5_000)), 1);
});

test("trialDayNumber + trialDaysLeft = 8 for every non-integer elapsed time of a 7-day trial", () => {
  const start = new Date("2026-10-14T09:30:00Z");
  const end = new Date(start.getTime() + TRIAL_DAYS * day);
  for (let h = 1; h < TRIAL_DAYS * 24; h += 5) {
    const at = new Date(start.getTime() + h * 60 * 60 * 1000 + 17_000);
    assert.equal(trialDayNumber(start, at)! + trialDaysLeft(end, at), 8, `hour ${h}`);
  }
});

test("trialDayNumber caps at day 7, also after the trial ended", () => {
  const start = new Date("2026-10-14T09:30:00Z");
  assert.equal(trialDayNumber(start, new Date(start.getTime() + 6.99 * day)), 7);
  assert.equal(trialDayNumber(start, new Date(start.getTime() + 7 * day)), 7);
  assert.equal(trialDayNumber(start, new Date(start.getTime() + 30 * day)), 7);
});

test("trialDayNumber and trialDaysLeft ignore a DST change inside the trial (America/New_York, 1 Nov 2026)", () => {
  // Starts 19:00 EDT on 29 Oct (23:00 UTC); clocks go back at 02:00 EDT on Sun 1 Nov. 24-hour days, not local days.
  const start = new Date("2026-10-29T23:00:00Z");
  const end = new Date(start.getTime() + TRIAL_DAYS * day);
  const afterChange = new Date("2026-11-02T22:59:00Z"); // 17:59 EST on 2 Nov = 3 days 23 h 59 min after the start
  assert.equal(trialDayNumber(start, afterChange), 4);
  assert.equal(trialDaysLeft(end, afterChange), 4);
  const exactlyFour = new Date(start.getTime() + 4 * day); // 18:00 EST: one wall-clock hour earlier than the start time
  assert.equal(trialDayNumber(start, exactlyFour), 5);
  assert.equal(trialDaysLeft(end, exactlyFour), 3);
});

test("P13-D28: a charge before the recorded trial end ends the trial at the charge; never extends or restarts", () => {
  const started = new Date("2026-12-16T10:00:00Z");
  const ends = new Date(started.getTime() + 7 * day);
  const row = { trialStartedAt: started, trialEndsAt: ends, subscriptionId: "sub_1" };
  const charged = new Date(started.getTime() + 30_000);
  const snap = { subscriptionId: "sub_1", status: "active", trial: null, currentPeriodStart: charged as Date | null };
  assert.deepEqual(earlyTrialEndFromSnapshot(row, snap), { trialEndsAt: charged });
  // The trial's own start (the provider stamps the period start at creation): no change.
  assert.equal(earlyTrialEndFromSnapshot(row, { ...snap, currentPeriodStart: new Date(started.getTime() + EARLY_CHARGE_MIN_MS - 1) }), null);
  // The regular first charge at (or after) the trial end: nothing to shorten.
  assert.equal(earlyTrialEndFromSnapshot(row, { ...snap, currentPeriodStart: ends }), null);
  // Another subscription (a duplicate, a later re-subscription), a never-started one, or no charge date: untouched.
  assert.equal(earlyTrialEndFromSnapshot(row, { ...snap, subscriptionId: "sub_2" }), null);
  assert.equal(earlyTrialEndFromSnapshot(row, { ...snap, status: "failed" }), null);
  assert.equal(earlyTrialEndFromSnapshot(row, { ...snap, currentPeriodStart: null }), null);
  // No recorded trial: this rule never records one.
  assert.equal(earlyTrialEndFromSnapshot({ trialStartedAt: null, trialEndsAt: null, subscriptionId: "sub_1" }, snap), null);
  // Already shortened: a redelivery of the same charge changes nothing (charged is not before the stored end).
  assert.equal(earlyTrialEndFromSnapshot({ ...row, trialEndsAt: charged }, snap), null);
});

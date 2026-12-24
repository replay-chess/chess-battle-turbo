import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CHANNEL_DEFAULTS, NOTIFICATION_KINDS, PUSH_MAX_FAILURES } from "@repo/contracts/http/notifications.plain";
import { optIns } from "@/lib/prefs/derived";
import { DISPATCH_RULES, initialDelivery, isBulkEmail, optInKinds, pushOutcome, pushStatusFromDevices } from "./dispatch-rules";

describe("dispatch table (§8.11)", () => {
  it("covers every NotificationKind", () => {
    assert.deepEqual(Object.keys(DISPATCH_RULES).sort(), [...NOTIFICATION_KINDS].sort());
  });

  it("push TTLs", () => {
    assert.equal(DISPATCH_RULES.TEST.pushTtlSec, 60);
    assert.equal(DISPATCH_RULES.MISTAKES_DUE.pushTtlSec, 4 * 3600);
    assert.equal(DISPATCH_RULES.WEEKLY_PROGRESS.pushTtlSec, 24 * 3600);
    assert.equal(DISPATCH_RULES.REVIEW_READY.pushTtlSec, 12 * 3600);
    assert.equal(DISPATCH_RULES.CHALLENGE.pushTtlSec, 3600);
    assert.equal(DISPATCH_RULES.PAYMENT_FAILED.pushTtlSec, 24 * 3600);
    assert.equal(DISPATCH_RULES.TRIAL_ENDING.pushTtlSec, 24 * 3600);
    assert.equal(DISPATCH_RULES.TOURNAMENT_STARTING.pushTtlSec, 300);
    assert.equal(DISPATCH_RULES.TOURNAMENT_NEW.pushTtlSec, 24 * 3600);
  });

  it("quiet hours never hold the pushes that say something starts now", () => {
    const now = NOTIFICATION_KINDS.filter((k) => DISPATCH_RULES[k].push !== "never" && !DISPATCH_RULES[k].quiet.push);
    assert.deepEqual([...now].sort(), ["CHALLENGE", "TEST", "TOURNAMENT_STARTING"]);
    assert.equal(DISPATCH_RULES.CHALLENGE.quiet.email, true, "its email still waits for the morning");
  });

  it("bulk emails: weekly, reminders, product news, review ready; transactional: account and billing", () => {
    for (const k of ["WEEKLY_PROGRESS", "MISTAKES_DUE", "PRODUCT_NEWS", "REVIEW_READY"] as const) assert.equal(isBulkEmail(k), true, k);
    for (const k of ["ACCOUNT", "PAYMENT_FAILED", "TRIAL_ENDING", "TEST"] as const) assert.equal(isBulkEmail(k), false, k);
    assert.equal(DISPATCH_RULES.ACCOUNT.emailClass, "transactional");
  });
});

describe("initialDelivery", () => {
  const off = {};
  it("channel kinds follow the member's switches; push needs a device", () => {
    const on = { mistakes_due: { push: true, email: true } };
    assert.deepEqual(initialDelivery("MISTAKES_DUE", on, true), { pushStatus: "PENDING", emailStatus: "PENDING" });
    assert.deepEqual(initialDelivery("MISTAKES_DUE", on, false), { pushStatus: "SKIPPED", emailStatus: "PENDING" });
    assert.deepEqual(initialDelivery("MISTAKES_DUE", off, true), { pushStatus: "SKIPPED", emailStatus: "SKIPPED" });
    assert.deepEqual(initialDelivery("CHALLENGE", { challenge: { push: true } }, true), { pushStatus: "PENDING", emailStatus: "SKIPPED" });
  });

  it("transactional kinds ignore the switches", () => {
    assert.deepEqual(initialDelivery("ACCOUNT", off, true), { pushStatus: "SKIPPED", emailStatus: "PENDING" });
    assert.deepEqual(initialDelivery("PAYMENT_FAILED", off, true), { pushStatus: "PENDING", emailStatus: "PENDING" });
    assert.deepEqual(initialDelivery("PAYMENT_FAILED", off, false), { pushStatus: "SKIPPED", emailStatus: "PENDING" });
    assert.deepEqual(initialDelivery("TRIAL_ENDING", off, true), { pushStatus: "PENDING", emailStatus: "PENDING" });
    assert.deepEqual(initialDelivery("TRIAL_ENDING", off, false), { pushStatus: "SKIPPED", emailStatus: "PENDING" });
    assert.deepEqual(initialDelivery("TEST", off, true), { pushStatus: "PENDING", emailStatus: "SKIPPED" });
  });

  it("the opt-in arrays agree with the prefs writer's derived columns", () => {
    const channels = { ...CHANNEL_DEFAULTS, product_news: { push: true, email: true } };
    for (const medium of ["push", "email"] as const) {
      assert.deepEqual(optInKinds(channels, medium), optIns({ channels }, medium), medium);
    }
    assert.deepEqual(optInKinds(CHANNEL_DEFAULTS, "email"), ["TOURNAMENT_STARTING", "WEEKLY_PROGRESS"]);
  });
});

describe("push send outcome (§8.11)", () => {
  it("201 → sent and failures reset", () => {
    assert.deepEqual(pushOutcome(201, 3), { action: "sent", failures: 0 });
  });

  it("404 and 410 delete the subscription", () => {
    assert.deepEqual(pushOutcome(404, 0), { action: "delete_subscription" });
    assert.deepEqual(pushOutcome(410, 4), { action: "delete_subscription" });
  });

  it("413 truncates and retries once, then counts a failure", () => {
    assert.deepEqual(pushOutcome(413, 0), { action: "truncate_and_retry_once" });
    assert.deepEqual(pushOutcome(413, 0, true), { action: "failed", failures: 1, disable: false });
  });

  it("429 and 5xx back off; the fifth consecutive failure disables the device", () => {
    assert.deepEqual(pushOutcome(429, 0), { action: "retry", failures: 1, retryInSec: 60, disable: false });
    assert.deepEqual(pushOutcome(503, 1), { action: "retry", failures: 2, retryInSec: 300, disable: false });
    assert.deepEqual(pushOutcome(500, PUSH_MAX_FAILURES - 1), { action: "retry", failures: 5, retryInSec: 3600, disable: true });
    assert.equal(PUSH_MAX_FAILURES, 5);
  });

  it("a notification is SENT once any device accepted it", () => {
    assert.equal(pushStatusFromDevices(1, 2), "SENT");
    assert.equal(pushStatusFromDevices(0, 1), "PENDING");
    assert.equal(pushStatusFromDevices(0, 0), "FAILED");
  });
});

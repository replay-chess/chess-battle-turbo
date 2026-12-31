import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { NOTIFICATION_KINDS } from "@repo/contracts/http/notifications.plain";
import { isQuietTime, quietHoursDecision, respectsQuietHours } from "./quiet-hours";

const at = (iso: string) => new Date(iso);
const decide = (iso: string, timeZone = "Asia/Kolkata", kind: (typeof NOTIFICATION_KINDS)[number] = "MISTAKES_DUE", medium: "push" | "email" = "push") =>
  quietHoursDecision({ kind, medium, at: at(iso), timeZone, enabled: true });

describe("quiet window [22:00, 08:00) local (§8.11)", () => {
  it("21:59 sends, 22:00 is deferred to 08:00 the next morning", () => {
    assert.deepEqual(decide("2026-12-02T16:29:00Z"), { defer: false }); // 21:59 IST
    assert.deepEqual(decide("2026-12-02T16:30:00Z"), { defer: true, runAt: at("2026-12-03T02:30:00Z") }); // 22:00 → 08:00 IST
  });

  it("07:59 is deferred to 08:00 the same morning, 08:00 sends", () => {
    assert.deepEqual(decide("2026-12-03T02:29:00Z"), { defer: true, runAt: at("2026-12-03T02:30:00Z") });
    assert.deepEqual(decide("2026-12-03T02:30:00Z"), { defer: false });
  });

  it("the window follows the member's zone, not UTC", () => {
    // 23:00 UTC is 18:00 in New York (sends) and 04:30 in Kolkata (deferred).
    assert.equal(isQuietTime(at("2026-12-02T23:00:00Z"), "America/New_York"), false);
    assert.equal(isQuietTime(at("2026-12-02T23:00:00Z"), "Asia/Kolkata"), true);
  });

  it("DST nights in New York: deferred to 08:00 local of the new offset", () => {
    // 31 Oct 23:30 EDT → 1 Nov 08:00 EST (13:00 UTC; the night is an hour longer).
    assert.deepEqual(decide("2026-11-01T03:30:00Z", "America/New_York"), { defer: true, runAt: at("2026-11-01T13:00:00Z") });
    // 7 Mar 23:00 EST → 8 Mar 08:00 EDT (12:00 UTC; the night is an hour shorter).
    assert.deepEqual(decide("2026-03-08T04:00:00Z", "America/New_York"), { defer: true, runAt: at("2026-03-08T12:00:00Z") });
    // 01:30 on the repeated hour is quiet either way.
    assert.equal(isQuietTime(at("2026-11-01T05:30:00Z"), "America/New_York"), true);
    assert.equal(isQuietTime(at("2026-11-01T06:30:00Z"), "America/New_York"), true);
  });

  it("TOURNAMENT_STARTING, ACCOUNT, TEST and the billing emails bypass the window", () => {
    const night = "2026-12-02T18:00:00Z"; // 23:30 IST
    assert.deepEqual(decide(night, "Asia/Kolkata", "TOURNAMENT_STARTING"), { defer: false });
    assert.deepEqual(decide(night, "Asia/Kolkata", "ACCOUNT", "email"), { defer: false });
    assert.deepEqual(decide(night, "Asia/Kolkata", "TEST"), { defer: false });
    assert.deepEqual(decide(night, "Asia/Kolkata", "TRIAL_ENDING", "email"), { defer: false });
    assert.deepEqual(decide(night, "Asia/Kolkata", "PAYMENT_FAILED", "email"), { defer: false });
    // … while their push respects it.
    assert.equal(decide(night, "Asia/Kolkata", "TRIAL_ENDING", "push").defer, true);
    assert.equal(decide(night, "Asia/Kolkata", "PAYMENT_FAILED", "push").defer, true);
  });

  it("quiet hours switched off: nothing is deferred", () => {
    assert.deepEqual(
      quietHoursDecision({ kind: "MISTAKES_DUE", medium: "push", at: at("2026-12-02T18:00:00Z"), timeZone: "Asia/Kolkata", enabled: false }),
      { defer: false },
    );
  });

  it("the reminder times 08:00 and 21:30 lie outside the window by construction", () => {
    assert.equal(isQuietTime(at("2026-12-03T02:30:00Z"), "Asia/Kolkata"), false); // 08:00
    assert.equal(isQuietTime(at("2026-12-02T16:00:00Z"), "Asia/Kolkata"), false); // 21:30
  });

  it("every kind declares whether each medium respects the window", () => {
    for (const kind of NOTIFICATION_KINDS) {
      assert.equal(typeof respectsQuietHours(kind, "push"), "boolean");
      assert.equal(typeof respectsQuietHours(kind, "email"), "boolean");
    }
  });
});

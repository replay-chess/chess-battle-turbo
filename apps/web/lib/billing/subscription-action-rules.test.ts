import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as pause from "./pause-rules";
import * as proration from "./proration-estimate";
import * as rules from "./subscription-action-rules";

describe("subscription-action-rules (P10 additions)", () => {
  it("re-exports the pause and proration rules (one implementation)", () => {
    assert.equal(rules.decidePause, pause.decidePause);
    assert.equal(rules.decideUnpause, pause.decideUnpause);
    assert.equal(rules.isPauseEligible, pause.isPauseEligible);
    assert.equal(rules.addMonthsUtc, pause.addMonthsUtc);
    assert.equal(rules.estimateProration, proration.estimateProration);
  });

  it("decidePause through the routes' import: monthly member pauses from the period end for one month", () => {
    const d = rules.decidePause(
      { state: "active", trial: { active: false } },
      { lastPausedAt: null, currentPeriodEnd: new Date("2027-01-31T00:00:00Z") },
      new Date("2027-01-10T00:00:00Z"),
    );
    assert.equal(d.ok, true);
    if (d.ok) assert.equal(d.until.toISOString(), "2027-02-28T00:00:00.000Z");
  });

  it("formatMembershipDate takes a locale and a time zone and keeps the legacy default", () => {
    assert.equal(rules.formatMembershipDate("2026-11-11T19:00:00Z", "en-GB", "Asia/Kolkata"), "12 Nov 2026");
    assert.equal(rules.formatMembershipDate("2026-09-10T12:00:00Z"), "Sep 10, 2026");
    assert.equal(rules.formatMembershipDate(undefined), "—");
  });

  it("the cancellation reasons agree with the contract's list", async () => {
    const contract = await import("@repo/contracts/http/billing.plain");
    assert.deepEqual([...rules.CANCELLATION_FEEDBACK_VALUES], [...contract.CANCEL_FEEDBACK_VALUES]);
  });
});

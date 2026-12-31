import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { estimateProration, periodStartOf } from "./proration-estimate";

const DAY = 24 * 60 * 60 * 1000;

describe("estimateProration (§8.3 preview_unavailable)", () => {
  it("the board example: 13 of 30 days unused on $4.99 → $2.16 credit → $47.84", () => {
    const periodEnd = new Date("2026-12-12T00:00:00Z"); // period 12 Nov → 12 Dec: 30 days
    const now = new Date(periodEnd.getTime() - 13 * DAY);
    const e = estimateProration({ currentPriceCents: 499, currentInterval: "month", targetPriceCents: 5000, periodEnd, now });
    assert.equal(e.periodStart.toISOString(), "2026-11-12T00:00:00.000Z");
    assert.equal(e.unusedDays, 13);
    assert.equal(e.creditCents, 216);
    assert.equal(e.estimateCents, 4784);
    assert.equal(e.creditDollarsRounded, 2);
  });

  it("clamps the unused fraction to [0, 1]", () => {
    const periodEnd = new Date("2026-12-12T00:00:00Z");
    const before = estimateProration({
      currentPriceCents: 499,
      currentInterval: "month",
      targetPriceCents: 5000,
      periodEnd,
      now: new Date("2026-10-01T00:00:00Z"),
    });
    assert.equal(before.unusedFraction, 1);
    assert.equal(before.creditCents, 499);
    assert.equal(before.estimateCents, 4501);
    const after = estimateProration({
      currentPriceCents: 499,
      currentInterval: "month",
      targetPriceCents: 5000,
      periodEnd,
      now: new Date("2026-12-20T00:00:00Z"),
    });
    assert.equal(after.unusedFraction, 0);
    assert.equal(after.unusedDays, 0);
    assert.equal(after.estimateCents, 5000);
  });

  it("legacy 800 ¢: half a 30-day month unused → $4 credit → $46", () => {
    const periodEnd = new Date("2026-12-12T00:00:00Z");
    const e = estimateProration({
      currentPriceCents: 800,
      currentInterval: "month",
      targetPriceCents: 5000,
      periodEnd,
      now: new Date(periodEnd.getTime() - 15 * DAY),
    });
    assert.equal(e.creditCents, 400);
    assert.equal(e.estimateCents, 4600);
    assert.equal(e.creditDollarsRounded, 4);
  });

  it("a yearly period starts one calendar year earlier", () => {
    assert.equal(periodStartOf(new Date("2027-10-30T00:00:00Z"), "year").toISOString(), "2026-10-30T00:00:00.000Z");
    assert.equal(periodStartOf(new Date("2027-03-31T00:00:00Z"), "month").toISOString(), "2027-02-28T00:00:00.000Z");
  });
});

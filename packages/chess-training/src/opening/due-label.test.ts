// opening/due-label.ts: "Tomorrow 08:00" / "Fri 08:00" / "Nov 6" in the member's zone, on the training day (phase-08
// plan §8.8 dueLabel; P5-FZ-4).
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { nextDueLine, openingDueLabel, reviewQueueLine } from "./due-label";

const at = (s: string) => new Date(s);
// Thursday 2026-11-19, 10:00 UTC.
const NOW = at("2026-11-19T10:00:00Z");

describe("openingDueLabel", () => {
  it("next training day → Tomorrow + time", () => {
    assert.equal(openingDueLabel(at("2026-11-20T08:00:00Z"), NOW, "UTC"), "Tomorrow 08:00");
  });

  it("within 6 days → the short weekday + time", () => {
    assert.equal(openingDueLabel(at("2026-11-20T08:00:00Z"), at("2026-11-18T10:00:00Z"), "UTC"), "Fri 08:00");
    assert.equal(openingDueLabel(at("2026-11-21T08:00:00Z"), NOW, "UTC"), "Sat 08:00");
    assert.equal(openingDueLabel(at("2026-11-25T08:00:00Z"), NOW, "UTC"), "Wed 08:00", "6 days ahead");
  });

  it("beyond 6 days → the month and day only", () => {
    assert.equal(openingDueLabel(at("2026-11-26T08:00:00Z"), NOW, "UTC"), "Nov 26");
    assert.equal(openingDueLabel(at("2027-01-06T08:00:00Z"), NOW, "UTC"), "Jan 6");
  });

  it("later today (a runner learning step) → Today + time; already due → Now", () => {
    assert.equal(openingDueLabel(at("2026-11-19T14:35:00Z"), NOW, "UTC"), "Today 14:35");
    assert.equal(openingDueLabel(NOW, NOW, "UTC"), "Now");
    assert.equal(openingDueLabel(at("2026-11-18T08:00:00Z"), NOW, "UTC"), "Now");
  });

  it("formats in the member's zone, not the server's", () => {
    // 08:00 IST = 02:30Z; at 10:00Z (15:30 IST) Thursday the next morning is Friday's.
    assert.equal(openingDueLabel(at("2026-11-20T02:30:00Z"), NOW, "Asia/Kolkata"), "Tomorrow 08:00");
    // Europe/London after the October change: 08:00 GMT = 08:00Z; before it 08:00 BST = 07:00Z.
    assert.equal(openingDueLabel(at("2026-10-27T08:00:00Z"), at("2026-10-23T18:00:00Z"), "Europe/London"), "Tue 08:00");
    assert.equal(openingDueLabel(at("2026-10-24T07:00:00Z"), at("2026-10-23T18:00:00Z"), "Europe/London"), "Tomorrow 08:00");
  });

  it("words the day by the calendar date of the due instant (P6 FIX-5): at 01:00 Sunday the 08:00 Sunday release is today's", () => {
    const oneAm = at("2026-11-22T01:00:00Z");
    assert.equal(openingDueLabel(at("2026-11-22T08:00:00Z"), oneAm, "UTC"), "Today 08:00");
    assert.equal(openingDueLabel(at("2026-11-22T08:00:00Z"), oneAm, "UTC", { dayStartHour: 0 }), "Today 08:00");
    assert.equal(openingDueLabel(at("2026-11-22T08:00:00Z"), oneAm, "UTC", { todayKey: "2026-11-21" }), "Today 08:00", "a pinned training day does not change a clock time's day word");
    assert.equal(openingDueLabel(at("2026-11-23T08:00:00Z"), oneAm, "UTC"), "Tomorrow 08:00");
  });
});

describe("lines", () => {
  it("the drill's complete_member line", () => {
    assert.equal(reviewQueueLine("Fri 08:00"), "Line complete. In your review queue · Fri 08:00.");
  });

  it("the hub's next-due line, or null without a card", () => {
    assert.equal(nextDueLine(at("2026-11-21T08:00:00Z"), NOW, "UTC"), "Next due Sat 08:00");
    assert.equal(nextDueLine(null, NOW, "UTC"), null);
  });
});

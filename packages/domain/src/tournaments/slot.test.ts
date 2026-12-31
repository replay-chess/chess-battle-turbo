import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { nextSlotAt, sliceMs, slotAt } from "./slot";

const MIN = 60_000;
const scheduled = new Date("2026-11-01T19:00:00Z");
const at = (d: Date, deltaMs: number) => new Date(d.getTime() + deltaMs);

describe("slotAt (plan §8.6)", () => {
  it("n = 1: always slot 0", () => {
    const t = { startedAt: scheduled, durationMinutes: 60, positionsCount: 1 };
    assert.equal(slotAt(t, scheduled), 0);
    assert.equal(slotAt(t, at(scheduled, 59 * MIN)), 0);
    assert.equal(slotAt(t, at(scheduled, 300 * MIN)), 0);
    assert.equal(nextSlotAt(t, scheduled), null);
  });

  it("n = 5 over 60 min: 12-minute slices, exact at each boundary", () => {
    const t = { startedAt: scheduled, durationMinutes: 60, positionsCount: 5 };
    assert.equal(sliceMs(t), 12 * MIN);
    for (let i = 0; i < 5; i++) {
      assert.equal(slotAt(t, at(scheduled, i * 12 * MIN)), i, `start of slice ${i}`);
      if (i > 0) assert.equal(slotAt(t, at(scheduled, i * 12 * MIN - 1)), i - 1, `1 ms before slice ${i}`);
      assert.equal(slotAt(t, at(scheduled, (i + 1) * 12 * MIN - 1)), i, `end of slice ${i}`);
    }
  });

  it("a host start 7 min early moves every slice with it", () => {
    const early = at(scheduled, -7 * MIN);
    const t = { startedAt: early, durationMinutes: 60, positionsCount: 5 };
    assert.equal(slotAt(t, scheduled), 0); // 7 min in
    assert.equal(slotAt(t, at(scheduled, 5 * MIN - 1)), 0); // 11:59 in
    assert.equal(slotAt(t, at(scheduled, 5 * MIN)), 1); // 12:00 in
    assert.equal(nextSlotAt(t, scheduled)!.getTime(), at(early, 12 * MIN).getTime());
  });

  it("now past endsAt clamps to n − 1; before the start (lobby) is slot 0", () => {
    const t = { startedAt: scheduled, durationMinutes: 60, positionsCount: 5 };
    assert.equal(slotAt(t, at(scheduled, 60 * MIN)), 4);
    assert.equal(slotAt(t, at(scheduled, 75 * MIN)), 4);
    assert.equal(slotAt(t, at(scheduled, -1)), 0);
    assert.equal(slotAt({ ...t, startedAt: null }, at(scheduled, 30 * MIN)), 0);
    assert.equal(nextSlotAt({ ...t, startedAt: null }, scheduled), null);
    assert.equal(nextSlotAt(t, at(scheduled, 50 * MIN)), null);
  });

  it("uneven slices (90 min / 7): slotAt(nextSlotAt) is always the next slot", () => {
    const t = { startedAt: scheduled.getTime(), durationMinutes: 90, positionsCount: 7 };
    let now = scheduled.getTime();
    for (let i = 0; i < 6; i++) {
      const next = nextSlotAt(t, now)!;
      assert.equal(slotAt(t, next), i + 1);
      assert.equal(slotAt(t, next.getTime() - 1), i);
      now = next.getTime();
    }
    assert.equal(nextSlotAt(t, now), null);
  });

  it("accepts the snapshot's ISO strings", () => {
    const t = { startedAt: scheduled.toISOString(), durationMinutes: 30, positionsCount: 3 };
    assert.equal(slotAt(t, at(scheduled, 10 * MIN).toISOString()), 1);
  });

  it("refuses no positions or a non-positive duration", () => {
    assert.throws(() => slotAt({ startedAt: scheduled, durationMinutes: 60, positionsCount: 0 }, scheduled), RangeError);
    assert.throws(() => slotAt({ startedAt: scheduled, durationMinutes: 0, positionsCount: 2 }, scheduled), RangeError);
  });
});

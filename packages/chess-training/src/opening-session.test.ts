// The OPENINGS session build (phase-08 plan §8.8, D8-10): the due OPENING cards, oldest due first, at most 10, never
// the bank cap. Pure: card fixtures only.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildSession, dueOpeningCards, OPENINGS_SESSION_MAX, type OpeningCardIn } from "./session";

const NOW = new Date("2026-11-12T19:00:00.000Z");
const at = (minutes: number) => new Date(NOW.getTime() + minutes * 60_000);
const card = (key: string, dueMin: number, suspendedMin: number | null = null): OpeningCardIn => ({
  key,
  due: at(dueMin),
  suspendedUntil: suspendedMin === null ? null : at(suspendedMin),
});

describe("buildSession: openings", () => {
  it("takes the due cards by due ascending (ties by key) and leaves future ones out", () => {
    const plan = buildSession("openings", {
      now: NOW,
      cards: [card("o_c", -10), card("o_a", -60), card("o_future", 30), card("o_b", -10), card("o_now", 0)],
    });
    assert.equal(plan.kind, "openings");
    assert.deepEqual(
      plan.items.map((i) => i.key),
      ["o_a", "o_b", "o_c", "o_now"],
    );
    assert.deepEqual(
      plan.items.map((i) => i.itemId),
      ["i1", "i2", "i3", "i4"],
    );
    assert.ok(plan.items.every((i) => i.kind === "OPENING_LINE" && i.pass === 1 && i.previews));
    assert.equal(plan.empty, null);
  });

  it("never counts toward the bank cap", () => {
    const plan = buildSession("openings", { now: NOW, cards: [card("o_a", -1)] });
    assert.equal(plan.countsTowardCap, false);
    assert.equal(plan.stream, false);
    assert.equal(plan.targetCount, null);
    assert.equal(plan.theme, null);
  });

  it("holds at most 10 lines, the 10 oldest due", () => {
    const cards = Array.from({ length: 14 }, (_, i) => card(`o_${String(i).padStart(2, "0")}`, -(i + 1)));
    const plan = buildSession("openings", { now: NOW, cards });
    assert.equal(OPENINGS_SESSION_MAX, 10);
    assert.equal(plan.items.length, 10);
    assert.deepEqual(
      plan.items.map((i) => i.key),
      ["o_13", "o_12", "o_11", "o_10", "o_09", "o_08", "o_07", "o_06", "o_05", "o_04"],
    );
  });

  it("a card skipped for today waits until its skip passes", () => {
    assert.deepEqual(
      dueOpeningCards([card("o_skip", -60, 120), card("o_passed", -60, -5)], NOW).map((c) => c.key),
      ["o_passed"],
    );
  });

  it("nothing due → an empty session, caught up", () => {
    const plan = buildSession("openings", { now: NOW, cards: [card("o_a", 60)] });
    assert.deepEqual(plan.items, []);
    assert.equal(plan.empty, "caughtup");
  });
});

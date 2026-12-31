// The phone starter (phase-07 plan §4.2.8, §4.2.7, §12.1 `starter.test.ts`).
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { starterText } from "./starter";

describe("starterText", () => {
  it("the miss case is the board's copy", () => {
    assert.deepEqual(starterText({ kind: "error", opponent: "tal_fan_77", prevMove: "18…Bg3", move: "19.Qd2", severity: "miss" }).sentences, [
      "I’ve been through your game against tal_fan_77. This is the moment that mattered: after 18…Bg3 you played 19.Qd2, and the review marked it a miss.",
      "Ask me why, pick a question, or play a move on the board to ask “what if”. Every answer is checked against the engine before you see it.",
    ]);
  });
  it("uses “an” before a vowel and drops “after” at the first ply", () => {
    const s = starterText({ kind: "error", opponent: "x", prevMove: null, move: "1.f3", severity: "inaccuracy" }).sentences[0]!;
    assert.match(s, /you played 1\.f3, and the review marked it an inaccuracy\.$/);
    assert.doesNotMatch(s, /after/);
  });
  it("the clean case", () => {
    assert.deepEqual(starterText({ kind: "clean", opponent: "Engine 1200", bestMove: "16.Qb8+" }).sentences[0],
      "I’ve been through your game against Engine 1200. No mistakes went into your Mistake Bank. Your best decision: 16.Qb8+.");
    assert.equal(starterText({ kind: "clean", opponent: "a", bestMove: null }).sentences[0], "I’ve been through your game against a. No mistakes went into your Mistake Bank.");
  });
  it("any other position, and a missing name", () => {
    assert.deepEqual(starterText({ kind: "position", opponent: "  " }).sentences[0], "I’ve been through your game against your opponent.");
  });
});

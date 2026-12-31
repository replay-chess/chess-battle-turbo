// lesson/stars.ts: stars = max(1, 3 − hints − shown) (phase-08 plan §8.7, §12.1 TRN/lesson/stars.test).
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { clampCounts, countResults, starsFor, starsForResults, starsLabel } from "./stars";

describe("starsFor", () => {
  it("is max(1, 3 − hints − shown)", () => {
    assert.equal(starsFor({ hints: 0, shown: 0 }), 3);
    assert.equal(starsFor({ hints: 1, shown: 0 }), 2);
    assert.equal(starsFor({ hints: 0, shown: 1 }), 2);
    assert.equal(starsFor({ hints: 1, shown: 1 }), 1);
    assert.equal(starsFor({ hints: 2, shown: 1 }), 1, "the floor");
    assert.equal(starsFor({ hints: 0, shown: 3 }), 1);
  });

  it("treats bad inputs as whole non-negative counts", () => {
    assert.equal(starsFor({ hints: -2, shown: 0 }), 3);
    assert.equal(starsFor({ hints: 1.7, shown: 0 }), 2);
  });
});

describe("countResults / starsForResults", () => {
  it("counts each result kind; after_wrong costs nothing", () => {
    assert.deepEqual(countResults({ 25: "after_wrong", 31: "after_wrong", 33: "after_wrong" }), { hints: 0, shown: 0, firstTry: 0, afterWrong: 3 });
    assert.equal(starsForResults({ 25: "after_wrong", 31: "after_wrong", 33: "after_wrong" }), 3);
  });

  it("scores the design's run {25: first_try, 31: hint, 33: first_try} at 2 stars", () => {
    assert.deepEqual(countResults({ 25: "first_try", 31: "hint", 33: "first_try" }), { hints: 1, shown: 0, firstTry: 2, afterWrong: 0 });
    assert.equal(starsForResults({ 25: "first_try", 31: "hint", 33: "first_try" }), 2);
  });

  it("an empty run (no checkpoint answered) is 3 stars", () => {
    assert.equal(starsForResults({}), 3);
  });
});

describe("clampCounts", () => {
  it("keeps valid counts", () => {
    assert.deepEqual(clampCounts({ hints: 1, shown: 0, firstTry: 2 }, 3), { hints: 1, shown: 0, firstTry: 2 });
  });

  it("clamps each count and their sum to the checkpoint count", () => {
    assert.deepEqual(clampCounts({ hints: 5, shown: 5, firstTry: 5 }, 3), { hints: 3, shown: 0, firstTry: 0 });
    assert.deepEqual(clampCounts({ hints: 1, shown: 4, firstTry: 9 }, 3), { hints: 1, shown: 2, firstTry: 0 });
    assert.deepEqual(clampCounts({ hints: -1, shown: Number.NaN, firstTry: 2.9 }, 3), { hints: 0, shown: 0, firstTry: 2 });
  });
});

describe("starsLabel", () => {
  it("names the rating for StarRating's role=img", () => {
    assert.equal(starsLabel(2), "2 of 3 stars");
  });
});

// lesson/sentence.ts: the S8 sentence (phase-08 plan S8, §8.7, §12.1 TRN/lesson/sentence.test). The steps are the
// Opera Game's checkpoint plies 25, 31, 33 (13.Rxd7, 16.Qb8+, 17.Rd8#) and two plies around them.
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { buildCompleteSentence, joinList, moveLabel, possessive } from "./sentence";
import { starsForResults } from "./stars";

const cp = { prompt: "p", hint: "h", correctText: "c", badge: "best", alsoAccept: [] };
const STEPS = [
  { ply: 24, san: "Rd8", checkpoint: null },
  { ply: 25, san: "Rxd7", checkpoint: cp },
  { ply: 26, san: "Rxd7", checkpoint: null },
  { ply: 31, san: "Qb8+", checkpoint: cp },
  { ply: 32, san: "Nxb8", checkpoint: null },
  { ply: 33, san: "Rd8#", checkpoint: cp },
];
const MORPHY = { short: "Morphy" };

describe("buildCompleteSentence", () => {
  it("is the design sentence for {25: first_try, 31: hint, 33: first_try}", () => {
    assert.equal(
      buildCompleteSentence({ 25: "first_try", 31: "hint", 33: "first_try" }, STEPS, MORPHY),
      "You found 2 of Morphy's 3 moves on the first try and used one hint on 16.Qb8+.",
    );
  });

  it("all first try", () => {
    assert.equal(buildCompleteSentence({ 25: "first_try", 31: "first_try", 33: "first_try" }, STEPS, MORPHY), "You found 3 of Morphy's 3 moves on the first try.");
  });

  it("two hints are counted, not listed", () => {
    assert.equal(
      buildCompleteSentence({ 25: "hint", 31: "hint", 33: "first_try" }, STEPS, MORPHY),
      "You found 1 of Morphy's 3 moves on the first try and used 2 hints.",
    );
  });

  it("shown moves are listed after a semicolon", () => {
    assert.equal(
      buildCompleteSentence({ 25: "first_try", 31: "shown", 33: "first_try" }, STEPS, MORPHY),
      "You found 2 of Morphy's 3 moves on the first try; the coach showed you 16.Qb8+.",
    );
    assert.equal(
      buildCompleteSentence({ 25: "shown", 31: "hint", 33: "shown" }, STEPS, MORPHY),
      "You found 0 of Morphy's 3 moves on the first try and used one hint on 16.Qb8+; the coach showed you 13.Rxd7 and 17.Rd8#.",
    );
  });

  // regression: lesson-stars-vs-summary (staging pass 8-9-11 M6): a checkpoint found after a wrong try costs no star
  // (stars.ts), so the sentence names it instead of leaving it out of the count.
  it("after_wrong is neither first try nor a hint: it is named, and the sentence says it cost no star", () => {
    assert.equal(
      buildCompleteSentence({ 25: "after_wrong", 31: "first_try", 33: "after_wrong" }, STEPS, MORPHY),
      "You found 1 of Morphy's 3 moves on the first try and 13.Rxd7 and 17.Rd8# after wrong tries. Wrong tries don't cost a star.",
    );
    // The staging run: h3 then Rxd7, a hint at 16.Qb8+, Rd8# at once → 2 stars.
    assert.equal(
      buildCompleteSentence({ 25: "after_wrong", 31: "hint", 33: "first_try" }, STEPS, MORPHY),
      "You found 1 of Morphy's 3 moves on the first try and 13.Rxd7 after a wrong try, and used one hint on 16.Qb8+. Wrong tries don't cost a star.",
    );
    assert.equal(starsForResults({ 25: "after_wrong", 31: "hint", 33: "first_try" }), 2);
    assert.equal(starsForResults({ 25: "after_wrong", 31: "first_try", 33: "after_wrong" }), 3);
  });

  it("ignores results on plies that are not checkpoints and takes steps in any order", () => {
    assert.equal(
      buildCompleteSentence({ 24: "hint", 25: "first_try", 31: "first_try", 33: "first_try" }, [...STEPS].reverse(), MORPHY),
      "You found 3 of Morphy's 3 moves on the first try.",
    );
  });

  it("a one-checkpoint lesson says move, not moves", () => {
    assert.equal(buildCompleteSentence({ 33: "first_try" }, [STEPS[5]!], { short: "Anderssen" }), "You found 1 of Anderssen's 1 move on the first try.");
  });
});

describe("helpers", () => {
  it("moveLabel numbers White and Black plies", () => {
    assert.equal(moveLabel(31, "Qb8+"), "16.Qb8+");
    assert.equal(moveLabel(32, "Nxb8"), "16…Nxb8");
    assert.equal(moveLabel(1, "e4"), "1.e4");
  });

  it("joinList", () => {
    assert.equal(joinList([]), "");
    assert.equal(joinList(["a"]), "a");
    assert.equal(joinList(["a", "b"]), "a and b");
    assert.equal(joinList(["a", "b", "c"]), "a, b and c");
  });

  it("possessive", () => {
    assert.equal(possessive("Morphy"), "Morphy's");
    assert.equal(possessive("Carlos"), "Carlos'");
  });
});

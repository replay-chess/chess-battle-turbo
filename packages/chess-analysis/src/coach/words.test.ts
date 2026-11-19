// Fixed vocabularies (phase-07 plan §8.1, §8.3, §12.1 `words.test.ts`): band edges, mate words, subject flips,
// boundary slack, severity words, the display form of evals.
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { encodeMate, J } from "../codec";
import { WIN_K } from "../winpct";
import {
  acceptedBands,
  BANNED_SEVERITY_RE,
  bandOfWinPct,
  evalBand,
  evalPhrase,
  evalWords,
  formatEval,
  judgementLabel,
  mateFor,
  SEVERITY_WORDS,
  severityFromLoss,
  severityWord,
  winLoss,
} from "./words";

/** Centipawns (White POV) whose Win% for White is `w` (the inverse of winpct.ts). */
const cpFor = (w: number) => -Math.log(2 / (1 + (w - 50) / 50) - 1) / WIN_K;

describe("eval words", () => {
  it("band edges: 84.99 is clearly better, 85.0 is winning, and so on down", () => {
    assert.equal(bandOfWinPct(84.99), "clearly_better");
    assert.equal(bandOfWinPct(85), "winning");
    assert.equal(bandOfWinPct(65), "clearly_better");
    assert.equal(bandOfWinPct(64.99), "slightly_better");
    assert.equal(bandOfWinPct(55), "slightly_better");
    assert.equal(bandOfWinPct(54.99), "equal");
    assert.equal(bandOfWinPct(45), "equal");
    assert.equal(bandOfWinPct(44.99), "slightly_worse");
    assert.equal(bandOfWinPct(35), "slightly_worse");
    assert.equal(bandOfWinPct(34.99), "clearly_worse");
    assert.equal(bandOfWinPct(15), "clearly_worse");
    assert.equal(bandOfWinPct(14.99), "losing");
  });
  it("words by subject: the same eval flips for the other side", () => {
    assert.equal(evalWords(290, "w"), "clearly better");
    assert.equal(evalWords(290, "b"), "clearly worse");
    assert.equal(evalWords(0, "b"), "about equal");
    assert.equal(evalPhrase(290, "w"), "you are clearly better");
    assert.equal(evalPhrase(-62, "w"), "you are slightly worse");
    assert.equal(evalPhrase(0, "w"), "the position is about equal");
  });
  it("mate words for and against the subject", () => {
    assert.equal(evalBand(encodeMate("w", 3), "w"), "mating");
    assert.equal(evalBand(encodeMate("w", 3), "b"), "mated");
    assert.equal(evalWords(encodeMate("b", 2), "b"), "forced mate");
    assert.equal(evalPhrase(encodeMate("b", 2), "w"), "you are getting mated");
    assert.equal(evalPhrase(encodeMate("w", 1), "w"), "you have a forced mate");
    assert.deepEqual(acceptedBands(encodeMate("w", 3), "w"), ["mating", "winning"]);
    assert.equal(mateFor(encodeMate("w", 3), "w"), 3);
    assert.equal(mateFor(encodeMate("w", 3), "b"), -3);
    assert.equal(mateFor(120, "w"), null);
  });
  it("V9 allows the neighbouring band within 2 Win% of a threshold", () => {
    const near = Math.round(cpFor(65.8));
    assert.deepEqual(acceptedBands(near, "w").sort(), ["clearly_better", "slightly_better"]);
    assert.deepEqual(acceptedBands(290, "w"), ["clearly_better"]);
    assert.deepEqual(acceptedBands(290, "b"), ["clearly_worse"]);
  });
});

describe("severity words", () => {
  it("map each judgement to its words, first = the template's", () => {
    assert.equal(severityWord(J.MISS), "miss");
    assert.equal(severityWord(J.INACCURACY), "inaccuracy");
    assert.equal(severityWord(J.UNGRADED), null);
    assert.deepEqual(SEVERITY_WORDS.MISS, ["miss", "missed chance", "missed win"]);
    assert.equal(judgementLabel(J.MISS), "Miss");
    assert.equal(judgementLabel(J.BOOK), "Book");
  });
  it("ban words outside the table", () => {
    for (const w of ["a disaster", "terrible", "a huge mistake", "catastrophic", "a massive blunder"]) assert.match(w, BANNED_SEVERITY_RE);
    for (const w of ["a mistake", "a blunder", "an inaccuracy", "brilliant"]) assert.doesNotMatch(w, BANNED_SEVERITY_RE);
  });
  it("grade a move without a stored label from its Win% loss (classify.ts thresholds)", () => {
    assert.equal(severityFromLoss(15, false), "BLUNDER");
    assert.equal(severityFromLoss(10, false), "MISTAKE");
    assert.equal(severityFromLoss(5, false), "INACCURACY");
    assert.equal(severityFromLoss(3, false), "GOOD");
    assert.equal(severityFromLoss(1, true), "BEST");
    assert.ok(Math.abs(winLoss(290, -62, "w") - 30.1) < 0.2);
  });
});

describe("formatEval", () => {
  it("writes pawns from White's view with U+2212, and mates", () => {
    assert.equal(formatEval(290), "+2.9");
    assert.equal(formatEval(-62), "−0.6");
    assert.equal(formatEval(-365), "−3.7");
    assert.equal(formatEval(365), "+3.7");
    assert.equal(formatEval(4), "0.0");
    assert.equal(formatEval(encodeMate("w", 3)), "M3");
    assert.equal(formatEval(encodeMate("b", 2)), "−M2");
  });
});

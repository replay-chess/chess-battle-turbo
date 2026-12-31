// Code normalisation (phase-09 plan 8.9, 12.1).
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { normaliseCode } from "./normalise";

describe("normaliseCode", () => {
  it("upper-cases challenge codes and lower-cases share codes", () => {
    assert.equal(normaliseCode("challenge", "8kq2abcd"), "8KQ2ABCD");
    assert.equal(normaliseCode("share", "8KQ2ABCD"), "8kq2abcd");
  });

  it("strips hyphens and spaces; O → 0, I and L → 1", () => {
    assert.equal(normaliseCode("challenge", "8KQ2-ABCD"), "8KQ2ABCD");
    assert.equal(normaliseCode("challenge", " 8kq2 abcd "), "8KQ2ABCD");
    assert.equal(normaliseCode("challenge", "OO-II-LL-o1"), "00111101");
    assert.equal(normaliseCode("share", "oo-ii-ll-o1"), "00111101");
  });

  it("rejects U and wrong lengths", () => {
    assert.equal(normaliseCode("challenge", "8KQ2ABCU"), null);
    assert.equal(normaliseCode("share", "8kq2abcu"), null);
    assert.equal(normaliseCode("challenge", "8KQ2ABC"), null);
    assert.equal(normaliseCode("challenge", "8KQ2ABCDE"), null);
    assert.equal(normaliseCode("challenge", ""), null);
    assert.equal(normaliseCode("challenge", "8KQ2AB!D"), null);
    assert.equal(normaliseCode("challenge", "x".repeat(100)), null);
  });
});

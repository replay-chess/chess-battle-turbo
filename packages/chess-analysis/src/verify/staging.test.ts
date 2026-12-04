// FIX-C: the 2026-12-04 staging findings (fixtures/coach/staging.ts) as a regression gate: every false claim the three
// runs quoted (and the generated negatives of each claim class) is rejected, and every correct answer they quoted is
// accepted. A false rejection is fixed by adding facts, never by loosening a rule (R-VER-03).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { LIVE_CASES, STAGING_FALSE, STAGING_TRUE, generatedCases, stagingScope, type ClaimClass } from "../../fixtures/coach/staging";
import { verifySentence } from "./index";

const reject = (s: string, scope: Parameters<typeof stagingScope>[0]) => verifySentence(s, stagingScope(scope));

describe("staging 2026-12-04: every quoted false claim is rejected", () => {
  for (const c of STAGING_FALSE) {
    it(`${c.id} (${c.source}): ${c.sentence}`, () => {
      const r = reject(c.sentence, c.scope);
      assert.equal(r.ok, false, `accepted: ${c.sentence}`);
    });
  }
});

describe("staging 2026-12-04: every quoted correct answer is accepted", () => {
  for (const c of STAGING_TRUE) {
    it(`${c.id} (${c.source}): ${c.sentence}`, () => {
      const r = reject(c.sentence, c.scope);
      assert.ok(r.ok, `rejected: ${c.sentence} → ${JSON.stringify(r.ok ? [] : r.failures)}`);
    });
  }
});

describe("staging 2026-12-04: generated cases per claim class", () => {
  const cases = generatedCases();
  const classes = new Set<ClaimClass>(cases.filter((c) => c.expect === "reject").map((c) => c.claim));
  it("covers every claim class with at least two negatives", () => {
    for (const k of ["side", "eval-attribution", "relation", "played", "game-story", "line-cut", "unchecked"] as const) {
      assert.ok(classes.has(k), k);
      assert.ok(cases.filter((c) => c.claim === k && c.expect === "reject").length >= 2, k);
    }
  });
  for (const c of cases) {
    it(`${c.id} ${c.expect}: ${c.sentence}`, () => {
      const r = reject(c.sentence, c.scope);
      assert.equal(r.ok, c.expect === "accept", `${c.expect} expected → ${JSON.stringify(r.ok ? r.checks : r.failures)}`);
    });
  }
});

describe("live runs: the drafts the real models wrote, judged against the facts", () => {
  for (const c of LIVE_CASES) {
    it(`${c.id} ${c.expect} (${c.source}): ${c.sentence}`, () => {
      const r = reject(c.sentence, c.scope);
      assert.equal(r.ok, c.expect === "accept", `${c.expect} expected → ${JSON.stringify(r.ok ? r.checks : r.failures)}`);
    });
  }
});

describe("the failure names the claim class", () => {
  const rules = (s: string, scope: Parameters<typeof stagingScope>[0]) => {
    const r = reject(s, scope);
    return r.ok ? [] : r.failures.map((f) => f.rule);
  };
  it("wrong side (V2), wrong ply eval (V3), pin (V5), cut line (V14), played (V13), placeholder (V12)", () => {
    assert.ok(rules("Your opponent's best try after that is 10.e5.", "a9-after-bxa6").includes("V2"));
    assert.ok(rules("After 9.e5 you would be at about −0.8.", "a9-after-bxa6").includes("V3"));
    assert.ok(rules("Your best reply is 21.Qe2, unpinning the knight on f3 that the bishop also eyes.", "a20-after-bxe4").includes("V5"));
    assert.ok(rules("The engine's line after 29.Qf1 is 29…Qxf1+ 30.Kxf1 Rxe5.", "bank29").includes("V14"));
    assert.ok(rules("Your opponent recaptured with 9…Rxa6.", "a9-after-bxa6").includes("V13"));
    assert.ok(rules("[engine line shown: 34.Qh4 (+3.8)]", "a34").includes("V12"));
    assert.ok(rules("Kg5 was a mistake, costing you the game.", "b1-review-moment").includes("V13"));
  });
});

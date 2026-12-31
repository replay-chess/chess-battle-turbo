import assert from "node:assert/strict";
import { test } from "node:test";
import { handleSegments } from "./handle-breaks";

test("a handle wraps at its seams, never inside a word (staging m4: FairChess_on_YouTub / e)", () => {
  assert.deepEqual(handleSegments("FairChess_on_YouTube"), ["FairChess_", "on_", "YouTube"]);
  assert.deepEqual(handleSegments("knightowl_88"), ["knightowl_", "88"]);
  assert.deepEqual(handleSegments("e4-enjoyer.x"), ["e4-", "enjoyer.", "x"]);
});

test("a handle without seams stays whole, and the parts always rejoin to the handle", () => {
  assert.deepEqual(handleSegments("tal"), ["tal"]);
  assert.deepEqual(handleSegments(""), []);
  assert.deepEqual(handleSegments("ABC"), ["ABC"]);
  for (const h of ["FairChess_on_YouTube", "a_", "_a", "x__y", "MagnusCarlsen", "pawn-storm22"]) {
    assert.equal(handleSegments(h).join(""), h);
  }
});

test("with a separator, a capital inside a word is not a seam (staging 2026-12-04: FairChess_on_You / Tube)", () => {
  assert.ok(!handleSegments("FairChess_on_YouTube").includes("Tube"));
  assert.deepEqual(handleSegments("Big-BossMan"), ["Big-", "BossMan"]);
  // a trailing separator is not a seam inside the handle: camel seams still apply
  assert.deepEqual(handleSegments("MagnusCarlsen_"), ["Magnus", "Carlsen_"]);
});

test("without a separator, camel-case seams remain the only seams", () => {
  assert.deepEqual(handleSegments("MagnusCarlsen"), ["Magnus", "Carlsen"]);
  assert.deepEqual(handleSegments("Hikaru"), ["Hikaru"]);
});

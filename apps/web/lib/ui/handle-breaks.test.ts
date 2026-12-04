import assert from "node:assert/strict";
import { test } from "node:test";
import { handleSegments } from "./handle-breaks";

test("a handle wraps at its seams, never inside a word (staging m4: FairChess_on_YouTub / e)", () => {
  assert.deepEqual(handleSegments("FairChess_on_YouTube"), ["Fair", "Chess_", "on_", "You", "Tube"]);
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

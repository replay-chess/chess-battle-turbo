// The other-tab `queue:matched` toast (phase-09 plan §5.5): only a tab that is not searching reacts, the frame's game
// ref is shape-checked, and the searching tab's mark is released exactly once.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isQueueingHere, markQueueingHere, matchedGameRef, MATCH_ELSEWHERE_TOAST, OPEN_GAME } from "./queue";

describe("queue handler", () => {
  it("reads the game ref of a matched frame, refusing anything else", () => {
    assert.equal(matchedGameRef({ gameRef: "cm3p9chl0004slzpfriend7g2", you: "w" }), "cm3p9chl0004slzpfriend7g2");
    assert.equal(matchedGameRef({ gameRef: "../../admin" }), null);
    assert.equal(matchedGameRef({}), null);
    assert.equal(matchedGameRef("x"), null);
  });

  it("the searching tab marks itself; releases are idempotent and nested marks count", () => {
    assert.equal(isQueueingHere(), false);
    const a = markQueueingHere();
    const b = markQueueingHere();
    assert.equal(isQueueingHere(), true);
    a();
    a();
    assert.equal(isQueueingHere(), true, "a double release of one mark does not drop the other");
    b();
    assert.equal(isQueueingHere(), false);
  });

  it("copy", () => {
    assert.equal(MATCH_ELSEWHERE_TOAST, "Match found in another tab");
    assert.equal(OPEN_GAME, "Open Game");
  });
});

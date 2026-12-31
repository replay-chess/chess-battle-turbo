// regression: coach-waits-for-skipped-review (2026-12-04 staging pass, 1024×591): /review/<ref>/coach of a one-move
// legend game ("Too short to review") showed a blank board and "The coach can answer once the review is ready" for
// ever. The coach page now goes to the review (board + "too short") whenever the game will never be analysed.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { tooShortTarget } from "./too-short.server";

describe("coach page of a game too short to review", () => {
  it("goes to the review only for a game that will never be analysed", () => {
    assert.equal(tooShortTarget("cgame1", "none", "SKIPPED"), "/review/cgame1");
    // A live game (D12: the coach never speaks during one) and a review still to come keep the coach's not-ready state.
    assert.equal(tooShortTarget("cgame1", "none", "NONE"), null);
    assert.equal(tooShortTarget("cgame1", "running", "QUEUED"), null);
    assert.equal(tooShortTarget("cgame1", "done", "DONE"), null);
    assert.equal(tooShortTarget("cgame1", "none", null), null);
  });
});

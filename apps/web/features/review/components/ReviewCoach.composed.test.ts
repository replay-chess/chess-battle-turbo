// Round 9 follow-up 3: composed review text (the server's, from verified claims) never shows "THE COACH IS WRITING…".
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { textQueued } from "./ReviewCoach";

describe("textQueued (round 9 follow-up 3)", () => {
  it("only a template with a queued job is 'writing'; composed text never is", () => {
    assert.equal(textQueued({ textStatus: "template", textJobQueued: true }), true);
    assert.equal(textQueued({ textStatus: "composed", textJobQueued: true }), false);
    assert.equal(textQueued({ textStatus: "composed", textJobQueued: false }), false);
  });
});

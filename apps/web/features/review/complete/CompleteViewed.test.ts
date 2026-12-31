// fix-r28: `review_complete_viewed` properties stay inside the registry's schema whatever the view holds.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { parseEvent } from "@repo/analytics";
import { completeViewedProps } from "./CompleteViewed";

describe("review_complete_viewed (fix-r28)", () => {
  it("the counts, clamped to 0–3 and found ≤ moments", () => {
    assert.deepEqual(completeViewedProps(3, 2), { moments: 3, found: 2 });
    assert.deepEqual(completeViewedProps(0, 0), { moments: 0, found: 0 });
    assert.deepEqual(completeViewedProps(7, 9), { moments: 3, found: 3 });
    assert.deepEqual(completeViewedProps(2, 3), { moments: 2, found: 2 });
  });

  it("every value passes the registry", () => {
    for (const [m, f] of [[3, 2], [0, 0], [7, 9], [1, -1]] as const) {
      assert.equal(parseEvent("review_complete_viewed", completeViewedProps(m, f)).ok, true);
    }
  });
});

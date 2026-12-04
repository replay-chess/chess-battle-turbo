// SavedCopyNotice (fix-r2 F3): the page names the worker's saved-copy mark the way worker/pages.ts writes it.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SAVED_COPY_ATTR as WORKER_ATTR } from "@/worker/pages";
import { SAVED_COPY_ATTR, savedCopyText } from "./SavedCopyNotice";

describe("saved-copy notice", () => {
  it("reads the attribute the worker writes", () => {
    assert.equal(SAVED_COPY_ATTR, WORKER_ATTR);
  });
  it("says it is a saved copy, with the time when known", () => {
    assert.match(savedCopyText("2026-12-04T02:43:44.000Z", "en-GB"), /^You're looking at a saved copy from \d\d:\d\d\. We couldn't reach ReplayChess/);
    assert.match(savedCopyText(null), /^You're looking at a saved copy\. /);
    assert.match(savedCopyText("garbage"), /^You're looking at a saved copy\. /);
  });
});

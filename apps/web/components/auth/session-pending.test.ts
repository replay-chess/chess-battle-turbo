// session-pending (fix-r2, staging 2026-12-04): the provider's before-set-active hook is wrapped once; a sign-in marks
// the page pending, a sign-out does not, and the original's promise is passed through.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { wrapBeforeSetActive } from "./session-pending";

describe("wrapBeforeSetActive", () => {
  it("marks pending for a sign-in, not for a sign-out; the original runs and its promise is returned", async () => {
    const calls: (string | undefined)[] = [];
    const w: { __unstable__onBeforeSetActive?: (intent?: string) => unknown } = {
      __unstable__onBeforeSetActive: (intent) => {
        calls.push(intent);
        return Promise.resolve("invalidated");
      },
    };
    let pending = 0;
    assert.equal(wrapBeforeSetActive(w, () => pending++), true);
    assert.equal(wrapBeforeSetActive(w, () => pending++), true, "wrapped once");
    assert.equal(await w.__unstable__onBeforeSetActive!("sign-out"), "invalidated");
    assert.equal(pending, 0);
    assert.equal(await w.__unstable__onBeforeSetActive!(undefined), "invalidated");
    assert.equal(pending, 1);
    assert.deepEqual(calls, ["sign-out", undefined]);
  });
  it("no hook yet: nothing wrapped", () => {
    assert.equal(wrapBeforeSetActive({}, () => undefined), false);
  });
});

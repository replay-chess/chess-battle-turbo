import assert from "node:assert/strict";
import { test } from "node:test";
import { REFRESH_MIN_GAP_MS, returnRefresher, shouldRefreshOnReturn } from "./useRefreshWhenEntitled";

test("a paywalled page refreshes when it becomes visible again, at most once per 5 s", () => {
  assert.equal(shouldRefreshOnReturn(true, 10_000, 0), true);
  assert.equal(shouldRefreshOnReturn(false, 10_000, 0), false, "hidden: wait for the return");
  assert.equal(shouldRefreshOnReturn(true, 4_000, 0), false, "within the gap");
  assert.equal(shouldRefreshOnReturn(true, REFRESH_MIN_GAP_MS, 0), true);
});

test("the visibilitychange handler (verify-2 N5): one refresh per return, never while hidden, never twice within 5 s", () => {
  let now = 1_000_000;
  let visible = false;
  let refreshes = 0;
  const onVisible = returnRefresher(() => (refreshes += 1), () => visible, () => now);
  now += 60_000;
  onVisible(); // hidden (the member went to pricing in another tab)
  assert.equal(refreshes, 0);
  visible = true;
  onVisible(); // back on the page
  assert.equal(refreshes, 1);
  now += REFRESH_MIN_GAP_MS - 1;
  onVisible();
  assert.equal(refreshes, 1, "within the gap");
  now += 1;
  onVisible();
  assert.equal(refreshes, 2);
});

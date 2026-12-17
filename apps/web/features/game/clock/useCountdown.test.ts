// fix-r6 (run 8: the rematch prompt showed "1:12" for one frame before "0:30"; the disconnect notice "2:58 to return"):
// a countdown mounted after hydration starts from the live server clock, never from the page-load snapshot time.
import assert from "node:assert/strict";
import { test } from "node:test";
import { formatCountdown } from "@repo/game-core/clock/format";
import { initialCountdownNow } from "./useCountdown";

test("the hydration render uses the snapshot time (it must match the server's HTML)", () => {
  assert.equal(initialCountdownNow(true, () => 9_999, 1_000), 1_000);
  assert.equal(initialCountdownNow(true, () => 9_999), 9_999, "no snapshot time: the live clock");
});

test("a countdown mounted later starts from the live clock: no flash of a higher number", () => {
  const snapshotAt = 1_000_000; // the page loaded here
  const now = snapshotAt + 42_000; // the offer arrives 42 s later
  const expiresAt = now + 30_000;
  const first = initialCountdownNow(false, () => now, snapshotAt);
  assert.equal(formatCountdown(expiresAt - first), "0:30");
  assert.notEqual(formatCountdown(expiresAt - snapshotAt), "0:30", "the old first frame (1:12)");
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { finishedRatingsOf } from "./finished-ratings";

test("regression: rating-line-after-reload (verify-1 plan minor 8): the stored changes become the card's pair", () => {
  const rows = [
    { color: "w", before: 1184, after: 1192, delta: 8, pool: "blitz", games: 43 },
    { color: "b", before: 1212, after: 1205, delta: -7, pool: "blitz", games: 3 },
  ];
  assert.deepEqual(finishedRatingsOf(rows), {
    w: { pool: "blitz", before: 1184, after: 1192, delta: 8, provisional: false },
    b: { pool: "blitz", before: 1212, after: 1205, delta: -7, provisional: true },
  });
  assert.equal(finishedRatingsOf([]), null, "casual or unfinished: no rows");
  assert.equal(finishedRatingsOf([rows[0]!, { ...rows[1]!, after: null }]), null, "a change not written: no line");
  assert.equal(finishedRatingsOf(rows.map((r) => ({ ...r, pool: "classical" }))), null);
});

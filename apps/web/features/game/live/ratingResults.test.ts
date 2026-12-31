// The per-tab store of `game:result.ratings` (phase-09 plan 4.9): what the result card's rating line reads.
import assert from "node:assert/strict";
import { test } from "node:test";
import { clearRatingResults, ratingResultOf, recordRatingResult } from "./ratingResults";

const w = { pool: "blitz", before: 1500, after: 1662, delta: 162, provisional: true } as const;
const b = { pool: "blitz", before: 1500, after: 1338, delta: -162, provisional: true } as const;

test("records a rated game's pair; casual (null) and malformed frames record nothing", () => {
  clearRatingResults();
  recordRatingResult("c1", { w, b });
  assert.deepEqual(ratingResultOf("c1"), { w, b });
  recordRatingResult("c2", null);
  recordRatingResult("c3", undefined);
  recordRatingResult("c4", { w, b: { ...b, pool: "classical" } });
  recordRatingResult("c5", { w: { ...w, before: 1500.5 }, b });
  for (const ref of ["c2", "c3", "c4", "c5"]) assert.equal(ratingResultOf(ref), null);
});

test("keeps the last 8 games of the tab", () => {
  clearRatingResults();
  for (let i = 0; i < 10; i++) recordRatingResult(`g${i}`, { w, b });
  assert.equal(ratingResultOf("g0"), null);
  assert.equal(ratingResultOf("g1"), null);
  assert.deepEqual(ratingResultOf("g9"), { w, b });
  assert.deepEqual(ratingResultOf("g2"), { w, b });
});

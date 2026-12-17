// fix-r7 (staging run 9: after a grade 1695 → 1711 a client navigation to the profile read "puzzles at 1695" until a
// hard reload): read-your-writes for a profile payload rendered before the grade landed.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type { WeaknessPayload } from "@repo/contracts/http/weakness";
import { echoedWeakness, echoNewerThan, notePuzzleRating, puzzleRatingEcho, RATING_ECHO_MS, resetTrainingEcho, withPuzzleRating } from "./training-echo";

afterEach(() => resetTrainingEcho());

const payload = (rating: number | null) =>
  ({
    rating,
    weekPlan: [
      { kind: "drill", label: "Drill missed forks", sub: "", href: "/train/weakness/fork" },
      { kind: "puzzles", label: `Kingside attack puzzles ${rating === null ? "at your level" : `at ${rating}`}`, sub: "", href: "/train/puzzles?theme=kingsideAttack&n=3" },
    ],
  }) as unknown as WeaknessPayload;

test("withPuzzleRating moves the rating and the plan's puzzles label, nothing else", () => {
  const d = withPuzzleRating(payload(1695), 1711);
  assert.equal(d.rating, 1711);
  assert.equal(d.weekPlan[1]!.label, "Kingside attack puzzles at 1711");
  assert.equal(d.weekPlan[0]!.label, "Drill missed forks");
  assert.equal(withPuzzleRating(payload(null), 1500).weekPlan[1]!.label, "Kingside attack puzzles at your level");
});

test("a payload older than the answered rating shows it and is stale; a newer one is the server's own", () => {
  notePuzzleRating("u1", 1711.4, 10_000);
  assert.equal(echoNewerThan("u1", 9_000, 10_500), true);
  assert.equal(echoedWeakness(payload(1695), 9_000, "u1", 10_500).weekPlan[1]!.label, "Kingside attack puzzles at 1711");
  assert.equal(echoNewerThan("u1", 11_000, 11_500), false, "fetched after the answer: the server's payload wins");
  assert.equal(echoedWeakness(payload(1730), 11_000, "u1", 11_500).rating, 1730);
  assert.equal(puzzleRatingEcho("u2", 10_500), null, "another member's tab");
  assert.equal(puzzleRatingEcho("u1", 10_000 + RATING_ECHO_MS), null, "forgotten after the stale time");
});

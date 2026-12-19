// MILESTONES_EVALUATE's pure parts (phase-10 plan §8.9): the read batch's mapping, RATING_PEAK's stored peak in `detail`,
// and the write plan (award once, silent awards marked notified without a toast, a peak re-award announced again).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { evaluateMilestones } from "@repo/domain/milestones/definitions";
import { inputsOf, planWrites, ratingPeakDetail, ratingPeakMeta } from "./milestones-evaluate";

const now = new Date("2026-12-02T10:00:00Z");

function batch(over: { reviewed?: number; peak?: number; games?: number; stored?: Record<string, unknown>[] } = {}) {
  return [
    [{ ref: "cuser000000000000000001" }],
    [{ n: over.reviewed ?? 1 }],
    [{ pool: "blitz", peak: over.peak ?? 1520, games: over.games ?? 23, peakAtMs: Date.parse("2026-11-30T10:00:00Z") }],
    [{ best: 3 }],
    [{ n: 0 }],
    [],
    [],
    [{ userId: "1", tournamentKey: "ctour", tournamentName: "Friday Blitz", rank: 2, atMs: Date.parse("2026-11-28T10:00:00Z"), slug: "friday-blitz-x7k", fen: "8/8/8/8/8/8/8/K6k w - - 0 1" }],
    over.stored ?? [],
  ];
}

describe("milestones evaluate", () => {
  it("maps the read batch (podiums from the P12 adapter)", () => {
    const { ref, inputs } = inputsOf(batch());
    assert.equal(ref, "cuser000000000000000001");
    assert.equal(inputs.reviewedGames, 1);
    // P12 (phase-12 plan §8.7): the results link and position 0's board ride along.
    assert.deepEqual(inputs.podiums, [
      { tournamentKey: "ctour", tournamentName: "Friday Blitz", rank: 2, at: new Date("2026-11-28T10:00:00Z"), slug: "friday-blitz-x7k", fen: "8/8/8/8/8/8/8/K6k w - - 0 1" },
    ]);
  });

  it("RATING_PEAK keeps its peak and games in detail, and reads them back (older rows without games count as 0)", () => {
    assert.equal(ratingPeakDetail({ peak: 1520, games: 23 }, "blitz"), "Peak 1520 in blitz · 23 games");
    assert.deepEqual(ratingPeakMeta("Peak 1520 in blitz · 23 games", null), { peak: 1520, games: 23 });
    assert.deepEqual(ratingPeakMeta("Peak 1480 in blitz", "New blitz high: 1480"), { peak: 1480, games: 0 });
    assert.equal(ratingPeakMeta(null, "First game reviewed"), null);
  });

  it("awards once: a first run announces, a second writes nothing; silent marks notified without a toast", () => {
    const { inputs, stored } = inputsOf(batch());
    const first = planWrites(evaluateMilestones(inputs, stored, now), stored, now, false);
    const announced = first.filter((w) => w.announce).map((w) => `${w.evaluation.kind}:${w.evaluation.key}`).sort();
    assert.deepEqual(announced, ["FIRST_REVIEW:", "RATING_PEAK:blitz", "TOURNAMENT_PODIUM:ctour"]);
    const storedRows = first.map((w) => ({
      kind: w.evaluation.kind,
      key: w.evaluation.key,
      progress: w.evaluation.progress,
      title: w.evaluation.title,
      detail: w.detail,
      achievedAtMs: w.achievedAt?.getTime() ?? null,
      notifiedAtMs: w.notifiedAt?.getTime() ?? null,
    }));
    const again = inputsOf(batch({ stored: storedRows }));
    assert.deepEqual(planWrites(evaluateMilestones(again.inputs, again.stored, now), again.stored, now, false), []);
    const silent = planWrites(evaluateMilestones(inputs, stored, now), stored, now, true);
    assert.ok(silent.every((w) => !w.announce));
    assert.ok(silent.filter((w) => w.achievedAt).every((w) => w.notifiedAt?.getTime() === now.getTime()));
  });

  it("a peak 10 higher after 5 more games is announced again", () => {
    const stored = [{ kind: "RATING_PEAK", key: "blitz", progress: 1, title: "New blitz high: 1520", detail: "Peak 1520 in blitz · 23 games", achievedAtMs: 1, notifiedAtMs: 1 }];
    const higher = inputsOf(batch({ peak: 1531, games: 28, stored }));
    const writes = planWrites(evaluateMilestones(higher.inputs, higher.stored, now), higher.stored, now, false);
    const peak = writes.find((w) => w.evaluation.kind === "RATING_PEAK");
    assert.equal(peak?.announce, true);
    assert.equal(peak?.detail, "Peak 1531 in blitz · 28 games");
    const small = inputsOf(batch({ peak: 1525, games: 30, stored }));
    assert.equal(planWrites(evaluateMilestones(small.inputs, small.stored, now), small.stored, now, false).find((w) => w.evaluation.kind === "RATING_PEAK"), undefined);
  });
});

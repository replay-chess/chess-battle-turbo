// The coach's mapping of P6's TR-5 payload to the general facts' `weakness` (lib/coach/weakness.server.ts
// `coachWeaknessOf`, `snapshotHasPatterns`): P6's wording rule (weakness/voice.ts) decides the naming, a preliminary
// list is never ranked, positions never leave the payload. The real-row cases are test/api/coach/weakness.int.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildGeneralFacts } from "@repo/chess-analysis/coach/facts";
import type { WeaknessPayload, WeaknessRow } from "@repo/contracts/http/weakness";
import { coachWeaknessOf, rateWordsOf, snapshotHasPatterns } from "./weakness.server";

const row = (over: Partial<WeaknessRow>): WeaknessRow => ({
  rank: 1,
  pattern: "rc:timePressure",
  slug: "time-pressure",
  label: "Time pressure",
  unit: "per100_under1min",
  you: 10.78,
  band: 7.46,
  trend: "unknown",
  trendLabel: "Not enough recent games for a trend",
  events: 41,
  where: "Under 1 minute · 9 of the last 20 games",
  example: { fen: "8/5pk1/6p1/8/8/6P1/5PK1/8 w - - 0 50", orient: "w", mistakeRef: "cmist00000000000000000001" },
  inBank: 3,
  matchable: false,
  lesson: null,
  ...over,
});
const payload = (over: Partial<WeaknessPayload>): WeaknessPayload =>
  ({ status: "ready", listMode: "vs_band", top: [row({})], more: [], preliminary: [], weekPlan: [], ...over }) as WeaknessPayload;

describe("coachWeaknessOf (P6 payload → general facts)", () => {
  it("vs_band: the top weakness, the band's rate, the games of the where line; no position", () => {
    const w = coachWeaknessOf(payload({ weekPlan: [{ kind: "drill", label: "Drill time pressure", sub: "10 positions", href: "/train/weakness/time-pressure" }] }))!;
    assert.equal(w.naming, "Your top weakness");
    assert.equal(w.preliminary, false);
    // (Round 10, item 2: the page's own numbers travel too, so the coach says them as /train/weakness shows them.)
    assert.deepEqual(w.top, [{ theme: "Time pressure", rateWords: "10.8 per 100 moves under 1 min, players at your rating 7.5", gamesSeen: 9, ofGames: 20, you: 10.78, band: 7.46, under1min: true }]);
    assert.deepEqual(w.weekPlan, [{ kind: "drill", label: "Drill time pressure" }]);
    const facts = JSON.stringify(buildGeneralFacts({ recentGames: [], weakness: w, bank: null }));
    assert.ok(!facts.includes("cmist") && !facts.includes("8/5pk1"), "no example position or mistake ref");
  });

  it("most_frequent and own_only: the most common mistake, never a band comparison", () => {
    for (const listMode of ["most_frequent", "own_only"] as const) {
      const w = coachWeaknessOf(payload({ listMode, top: [row({ unit: "per100", you: 2.04, band: null }), row({ label: "Hanging pieces", where: "Middlegame" })] }))!;
      assert.equal(w.naming, "Your most common mistake", listMode);
      assert.deepEqual(
        w.top.map((t) => t.rateWords),
        ["2.0 per 100 moves", "10.8 per 100 moves under 1 min"],
      );
      assert.equal(w.top[1]!.gamesSeen, null, "a where line without a count gives none");
      assert.doesNotMatch(JSON.stringify(w), /weakness|players at your rating/i);
    }
  });

  it("preliminary rows (5–19 analysed games): marked preliminary, the most common mistake, no week plan", () => {
    for (const status of ["insufficient", "computing"] as const) {
      const w = coachWeaknessOf(payload({ status, top: [], preliminary: [{ pattern: "hangingPiece", label: "Hanging pieces", seenIn: 5, of: 14 }] }))!;
      assert.equal(w.preliminary, true);
      assert.equal(w.naming, "Your most common mistake");
      assert.deepEqual(w.top, [{ theme: "Hanging pieces", rateWords: "seen in 5 of 14 games, preliminary", gamesSeen: 5, ofGames: 14 }]);
      assert.equal(w.weekPlan, null);
    }
  });

  it("nothing to say: no rows, a failed profile, or an insufficient one without preliminary rows", () => {
    assert.equal(coachWeaknessOf(payload({ top: [] })), null);
    assert.equal(coachWeaknessOf(payload({ status: "failed", top: [] })), null);
    assert.equal(coachWeaknessOf(payload({ status: "insufficient", top: [] })), null);
  });

  it("rateWordsOf: the band only in a band comparison", () => {
    assert.equal(rateWordsOf({ you: 3, band: 1.94, unit: "per100" }, "vs_band"), "3.0 per 100 moves, players at your rating 1.9");
    assert.equal(rateWordsOf({ you: 3, band: 1.94, unit: "per100" }, "most_frequent"), "3.0 per 100 moves");
  });
});

describe("snapshotHasPatterns (the study chip)", () => {
  it("only a READY snapshot with rows or an INSUFFICIENT one with preliminary rows; an unreadable document is none", () => {
    assert.equal(snapshotHasPatterns(undefined), false);
    assert.equal(snapshotHasPatterns({ status: "READY", metrics: { v: 99 } }), false);
    assert.equal(snapshotHasPatterns({ status: "FAILED", metrics: null }), false);
  });
});

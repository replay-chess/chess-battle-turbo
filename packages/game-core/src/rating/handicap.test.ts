// Position handicap (phase-09 plan 8.6, 12.1).
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { mulberry32 } from "../bot/strength";
import {
  edgeEloFor,
  edgeEloForWhite,
  expectedWithEdge,
  expectedWithShift,
  MAX_EDGE_ELO,
  shiftOpponent,
  winningChances,
} from "./handicap";

describe("handicap", () => {
  it("0 at 0 cp, ≈ +64 at 100 cp, ≈ +96 at 150 cp, symmetric for Black", () => {
    assert.equal(edgeEloForWhite(0), 0);
    assert.equal(Math.round(edgeEloForWhite(100)), 64);
    assert.equal(Math.round(edgeEloForWhite(150)), 96);
    assert.equal(Math.round(edgeEloForWhite(-150)), -96);
    assert.equal(edgeEloFor(100, "w"), edgeEloForWhite(100));
    assert.equal(edgeEloFor(100, "b"), -edgeEloForWhite(100));
    assert.equal(edgeEloFor(null, "w"), 0);
    assert.ok(Object.is(edgeEloFor(0, "b"), 0), "no −0");
  });

  it("clamps the edge to ±300 and the evaluation to ±1000", () => {
    assert.equal(edgeEloForWhite(5_000), MAX_EDGE_ELO);
    assert.equal(edgeEloForWhite(-5_000), -MAX_EDGE_ELO);
    assert.equal(winningChances(1_000), winningChances(4_000));
    assert.ok(Math.abs(edgeEloForWhite(400)) < MAX_EDGE_ELO);
  });

  it("shifts only the opponent's rating", () => {
    assert.deepEqual(shiftOpponent({ r: 1500, rd: 80, s: 1 }, 64), { r: 1436, rd: 80, s: 1 });
  });

  it("the opponent-shift form equals the h-term form of E for 1,000 random inputs (to 1e-9)", () => {
    const rnd = mulberry32(9);
    for (let i = 0; i < 1_000; i++) {
      const r = 100 + rnd() * 3100;
      const rOpp = 100 + rnd() * 3100;
      const rdOpp = 45 + rnd() * 305;
      const edge = edgeEloFor(Math.round((rnd() - 0.5) * 600), rnd() < 0.5 ? "w" : "b");
      const a = expectedWithEdge(r, rOpp, rdOpp, edge);
      const b = expectedWithShift(r, rOpp, rdOpp, edge);
      assert.ok(Math.abs(a - b) <= 1e-9, `case ${i}: ${a} vs ${b}`);
    }
  });
});

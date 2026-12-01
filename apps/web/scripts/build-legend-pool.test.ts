// build-legend-pool.ts (phase-09 plan 8.3): the UCI score parsing, White's view, the |cp| ≤ 150 rule with the
// fewer-than-3 → empty fallback, and the generated file's shape. The engine run itself is the script (see the WP-C
// hand-back: Stockfish 18, depth 24, on the seeded practice positions).
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { PositionForPlay } from "@/lib/play/legend-source.read";
import { poolEntryOf, renderPoolFile, scoreOfInfo, selectPool, whiteView } from "./build-legend-pool";

function position(slug: string, fen: string, sideToMove: "w" | "b"): PositionForPlay {
  return {
    slug,
    fen,
    sideToMove,
    startPly: 18,
    title: "Morphy vs Duke Karl / Count Isouard",
    meta: {
      v: 1,
      header: "C41 · Philidor · Opera Game 1858",
      prefixSan: ["e4", "e5", "Nf3"],
      prefixStartMoveNo: 1,
      position: { name: "Morphy vs Duke Karl / Count Isouard", event: "Paris Opera", year: 1858, afterLabel: "After 9…b5", legendSide: "w" },
    },
  } as unknown as PositionForPlay;
}

describe("build-legend-pool", () => {
  it("reads cp and mate scores from UCI info lines", () => {
    assert.equal(scoreOfInfo("info depth 24 seldepth 31 multipv 1 score cp -26 nodes 1 pv e2e4"), -26);
    assert.equal(scoreOfInfo("info depth 24 score mate 3 pv a1a8"), 99_997);
    assert.equal(scoreOfInfo("info depth 24 score mate -2 pv a1a8"), -99_998);
    assert.equal(scoreOfInfo("info string NNUE evaluation using nn.nnue"), null);
  });

  it("turns the side-to-move score into White's view", () => {
    assert.equal(whiteView(40, "w"), 40);
    assert.equal(whiteView(40, "b"), -40);
    assert.equal(Object.is(whiteView(0, "b"), -0), false);
  });

  it("keeps |balanceCp| ≤ 150 in practice order, and writes an empty pool when fewer than 3 remain", () => {
    const evaluated = [
      { position: position("a", "8/8/8/8/8/8/8/K6k w - - 0 1", "w"), balanceCp: -26 },
      { position: position("b", "8/8/8/8/8/8/8/K6k b - - 0 1", "b"), balanceCp: -195 },
      { position: position("c", "8/8/8/8/8/8/8/K5k1 w - - 0 1", "w"), balanceCp: 150 },
      { position: position("d", "8/8/8/8/8/8/8/K4k2 w - - 0 1", "w"), balanceCp: -74 },
    ];
    const kept = selectPool(evaluated);
    assert.deepEqual(kept.pool.map((p) => p.slug), ["a", "c", "d"]);
    assert.deepEqual(kept.dropped.map((e) => e.position.slug), ["b"]);
    const two = selectPool(evaluated.slice(0, 3));
    assert.deepEqual(two.pool, [], "2 balanced positions → no legend option");
  });

  it("maps the play DTO to a LegendPoolEntry and renders a deterministic file", () => {
    const entry = poolEntryOf(position("opera", "rn2kb1r/p3qppp/2p2n2/1p2p1B1/2B1P3/1QN5/PPP2PPP/R3K2R w KQkq - 0 10", "w"), 42);
    assert.deepEqual(entry, {
      slug: "opera",
      fen: "rn2kb1r/p3qppp/2p2n2/1p2p1B1/2B1P3/1QN5/PPP2PPP/R3K2R w KQkq - 0 10",
      name: "Morphy vs Duke Karl / Count Isouard",
      event: "Paris Opera",
      year: 1858,
      sideToMove: "w",
      afterLabel: "After 9…b5",
      startPly: 18,
      header: "C41 · Philidor · Opera Game 1858",
      prefixSan: ["e4", "e5", "Nf3"],
      prefixStartMoveNo: 1,
      legendSide: "w",
      balanceCp: 42,
    });
    const meta = { depth: 24, engine: "Stockfish 18", source: "test" };
    const text = renderPoolFile([entry], meta);
    assert.equal(text, renderPoolFile([entry], meta), "no timestamp: the same input gives the same bytes");
    assert.match(text, /export const LEGEND_POOL: readonly LegendPoolEntry\[\] = \[\n {2}\{"slug":"opera"/);
    assert.match(renderPoolFile([], meta), /= \[\];\n$/);
  });
});

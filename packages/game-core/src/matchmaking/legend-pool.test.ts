// The generated legend pool obeys the build rules (phase-09 plan 8.3, §12.1 `legend-pool.test.ts`, §12.7; verify-1
// plan minor 1: only two of the rules were checked). Every regenerated pool (scripts/build-legend-pool.ts, stage B on
// P8's verified positions) must pass: ≥ 3 entries or none, |balanceCp| ≤ 150, a legal FEN whose side to move is
// `sideToMove`, unique slugs, at most 120 prefix moves, and a prefix that is legal SAN (from the initial position it
// must reach the FEN when it starts on move 1). The rule function is also run on broken pools, so a check that cannot
// fail fails here.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Chess } from "chess.js";
import { MAX_RATED_BALANCE_CP } from "../rating/rules";
import { LEGEND_POOL } from "./legend-pool";
import { MIN_LEGEND_POOL } from "./position-of-day";
import type { LegendPoolEntry } from "./types";

const PREFIX_MAX = 120;
const INITIAL = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const placementAndSide = (fen: string) => fen.split(" ").slice(0, 2).join(" ");

/** Every rule a pool entry or the pool breaks (empty = valid). */
function legendPoolProblems(pool: readonly LegendPoolEntry[]): string[] {
  const problems: string[] = [];
  if (pool.length > 0 && pool.length < MIN_LEGEND_POOL) problems.push(`${pool.length} entries: ≥ ${MIN_LEGEND_POOL} or none`);
  const slugs = new Set<string>();
  for (const p of pool) {
    if (slugs.has(p.slug)) problems.push(`${p.slug}: duplicate slug`);
    slugs.add(p.slug);
    if (!Number.isFinite(p.balanceCp) || Math.abs(p.balanceCp) > MAX_RATED_BALANCE_CP) problems.push(`${p.slug}: |balanceCp| ${p.balanceCp} > ${MAX_RATED_BALANCE_CP}`);
    let chess: Chess | null = null;
    try {
      chess = new Chess(p.fen);
    } catch {
      problems.push(`${p.slug}: illegal FEN`);
    }
    if (chess && chess.turn() !== p.sideToMove) problems.push(`${p.slug}: sideToMove ${p.sideToMove}, FEN has ${chess.turn()}`);
    if (p.prefixSan.length > PREFIX_MAX) problems.push(`${p.slug}: ${p.prefixSan.length} prefix moves > ${PREFIX_MAX}`);
    if (p.prefixSan.length > 0 && p.prefixStartMoveNo === 1) {
      const replay = new Chess(INITIAL);
      try {
        for (const san of p.prefixSan) replay.move(san);
        if (placementAndSide(replay.fen()) !== placementAndSide(p.fen)) problems.push(`${p.slug}: the prefix does not reach the FEN`);
      } catch {
        problems.push(`${p.slug}: illegal prefix move`);
      }
    } else {
      for (const san of p.prefixSan) if (!/^(O-O(-O)?|[KQRBN]?[a-h]?[1-8]?x?[a-h][1-8](=[QRBN])?)[+#]?$/.test(san)) problems.push(`${p.slug}: "${san}" is not SAN`);
    }
  }
  return problems;
}

const entry = (over: Partial<LegendPoolEntry>): LegendPoolEntry => ({
  slug: "s1",
  fen: "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3",
  name: "Test",
  event: null,
  year: null,
  sideToMove: "w",
  afterLabel: null,
  startPly: 4,
  header: "",
  prefixSan: ["e4", "e5", "Nf3", "Nc6"],
  prefixStartMoveNo: 1,
  legendSide: null,
  balanceCp: 20,
  ...over,
});

describe("legend pool (plan 8.3)", () => {
  it("the generated LEGEND_POOL obeys every build rule", () => {
    assert.deepEqual(legendPoolProblems(LEGEND_POOL), []);
  });

  it("a valid pool passes, and each rule catches its own break", () => {
    const ok = [entry({ slug: "a" }), entry({ slug: "b", balanceCp: -150 }), entry({ slug: "c", prefixSan: [], prefixStartMoveNo: 3 })];
    assert.deepEqual(legendPoolProblems(ok), []);
    assert.deepEqual(legendPoolProblems([]), [], "an empty pool is the documented fallback");
    const cases: [string, LegendPoolEntry[]][] = [
      ["or none", [entry({ slug: "a" }), entry({ slug: "b" })]],
      ["duplicate slug", [entry({ slug: "a" }), entry({ slug: "a" }), entry({ slug: "b" })]],
      ["> 150", [...ok.slice(1), entry({ slug: "a", balanceCp: 151 })]],
      ["illegal FEN", [...ok.slice(1), entry({ slug: "a", fen: "8/8/8/8/8/8/8/8 w - - 0 1" })]],
      ["sideToMove b, FEN has w", [...ok.slice(1), entry({ slug: "a", sideToMove: "b" })]],
      ["prefix moves > 120", [...ok.slice(1), entry({ slug: "a", prefixSan: Array.from({ length: 121 }, () => "Nf3"), prefixStartMoveNo: 9 })]],
      ["does not reach the FEN", [...ok.slice(1), entry({ slug: "a", prefixSan: ["d4", "d5"] })]],
      ["illegal prefix move", [...ok.slice(1), entry({ slug: "a", prefixSan: ["e5"] })]],
      ["is not SAN", [...ok.slice(1), entry({ slug: "a", prefixSan: ["e2-e4"], prefixStartMoveNo: 5 })]],
    ];
    for (const [rule, pool] of cases) {
      const problems = legendPoolProblems(pool);
      assert.ok(problems.some((p) => p.includes(rule)), `${rule}: ${JSON.stringify(problems)}`);
    }
  });
});

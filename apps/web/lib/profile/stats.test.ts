import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { phaseAccuracy as p3PhaseAccuracy, phaseBounds } from "@repo/chess-analysis/accuracy";
import { moverAt } from "@repo/chess-analysis/codec";
import { divide } from "@repo/chess-analysis/divider";
import { loadOracleGames, oracleEvals, oracleReplay } from "@repo/chess-analysis/fixtures/oracle";
import { winSeries } from "@repo/chess-analysis/winpct";
import { PlayerStatsDTO } from "@repo/contracts/http/players";
import { assembleStats, bestWinStreak, colourScorePct, phaseAccuracy, ratingBand, statLine, type StreakGame } from "./stats";

const here = path.dirname(fileURLToPath(import.meta.url));
const fixture = JSON.parse(readFileSync(path.join(here, "../../test/fixtures/stats/oracle-white-sides.json"), "utf8")) as {
  rows: { oracle: string; color: "w" | "b"; phaseAccuracy: number[]; phaseMoves: number[] }[];
  expected: Record<"opening" | "middlegame" | "endgame", { you: number; analysed: number; youWithoutStats: number }>;
};
/** A STATS_V1 array with only the phase-move slots set (slots 1-3). */
const stats = (pm: readonly number[]) => [pm[0]! + pm[1]! + pm[2]!, pm[0]!, pm[1]!, pm[2]!];

describe("phase accuracy (§8.15)", () => {
  it("weights by moves per phase and skips phases not reached (−1)", () => {
    const r = phaseAccuracy([
      { pa: [80, 70, -1], st: stats([10, 20, 0]) },
      { pa: [90, 60, 50], st: stats([30, 10, 5]) },
    ]);
    assert.deepEqual(r.opening, { you: 87.5, analysed: 2 }); // (80·10 + 90·30) / 40
    assert.deepEqual(r.middlegame, { you: 66.7, analysed: 2 }); // (70·20 + 60·10) / 30
    assert.deepEqual(r.endgame, { you: 50, analysed: 1 });
  });

  it("null when no analysed game reached the phase", () => {
    const r = phaseAccuracy([{ pa: [80, -1, -1], st: stats([10, 0, 0]) }]);
    assert.equal(r.middlegame.you, null);
    assert.equal(r.endgame.you, null);
    assert.equal(r.endgame.analysed, 0);
    assert.equal(phaseAccuracy([]).opening.you, null);
  });

  it("without the stats column each game weighs 1", () => {
    const r = phaseAccuracy([{ pa: [80, 70, -1] }, { pa: [90, 60, 50], st: null }]);
    assert.equal(r.opening.you, 85);
    assert.equal(r.endgame.you, 50);
  });

  it("§12.7 fixture: six oracle games graded by P3's code give the hand-worked weighted accuracies", () => {
    // The fixture rows are still what P3's phaseAccuracy() gives for those games (no drift).
    const games = new Map(loadOracleGames().map((g) => [g.id, g]));
    for (const row of fixture.rows) {
      const g = games.get(row.oracle)!;
      const replay = oracleReplay(g);
      const series = winSeries(oracleEvals(g));
      const division = divide(replay.fens);
      const pa = p3PhaseAccuracy(series, row.color, replay.startMover, division);
      pa.forEach((v, i) => assert.ok(Math.abs((v < 0 ? -1 : v) - row.phaseAccuracy[i]!) < 0.006, `${row.oracle} phase ${i}`));
      const moves = phaseBounds(series.length - 1, division).map(([f, t]) => {
        let c = 0;
        for (let i = f; i < t; i++) if (moverAt(i, replay.startMover) === row.color) c++;
        return c;
      });
      assert.deepEqual(moves, row.phaseMoves, row.oracle);
    }
    const weighted = phaseAccuracy(fixture.rows.map((r) => ({ pa: r.phaseAccuracy, st: stats(r.phaseMoves) })));
    const plain = phaseAccuracy(fixture.rows.map((r) => ({ pa: r.phaseAccuracy })));
    for (const phase of ["opening", "middlegame", "endgame"] as const) {
      assert.equal(weighted[phase].you, fixture.expected[phase].you, phase);
      assert.equal(weighted[phase].analysed, fixture.expected[phase].analysed, phase);
      assert.equal(plain[phase].you, fixture.expected[phase].youWithoutStats, phase);
    }
  });
});

describe("rating band", () => {
  it("rounds to the nearest hundred, minus 100, clamped to 600-2200", () => {
    assert.deepEqual(ratingBand(650), { lo: 600, hi: 800, label: "players rated 600–800" });
    assert.deepEqual(ratingBand(2450), { lo: 2200, hi: 2400, label: "players rated 2200–2400" });
    assert.deepEqual(ratingBand(1184), { lo: 1100, hi: 1300, label: "players rated 1100–1300" });
    assert.deepEqual(ratingBand(1150), { lo: 1100, hi: 1300, label: "players rated 1100–1300" });
    assert.deepEqual(ratingBand(1149), { lo: 1000, hi: 1200, label: "players rated 1000–1200" });
    assert.equal(ratingBand(300)!.lo, 600);
    assert.equal(ratingBand(null), null);
  });
});

describe("best streak and colour scores", () => {
  const at = (d: number) => new Date(Date.UTC(2026, 10, 1 + d));
  const g = (d: number, result: StreakGame["result"], color: "w" | "b" = "w", id = d): StreakGame => ({ endedAt: at(d), result, color, gameId: id });

  it("longest run of wins; ties go to the most recent run", () => {
    const rows = [g(1, "WIN"), g(2, "WIN"), g(3, "LOSS"), g(4, "WIN"), g(5, "WIN"), g(6, "DRAW"), g(7, "WIN")];
    assert.deepEqual(bestWinStreak(rows), { n: 2, from: at(4), to: at(5) });
    assert.deepEqual(bestWinStreak([...rows, g(8, "WIN"), g(9, "WIN")]), { n: 3, from: at(7), to: at(9) });
    assert.equal(bestWinStreak([g(1, "LOSS")]), null);
  });

  it("orders equal end times by game id (the statement's tie-break)", () => {
    const same = new Date(Date.UTC(2026, 10, 3));
    const rows: StreakGame[] = [
      { endedAt: same, result: "WIN", gameId: 12 },
      { endedAt: same, result: "LOSS", gameId: 11 },
      { endedAt: same, result: "WIN", gameId: 13 },
    ];
    assert.equal(bestWinStreak(rows)!.n, 2);
  });

  it("colour score counts a draw as half", () => {
    const rows = [g(1, "WIN", "w"), g(2, "DRAW", "w"), g(3, "LOSS", "w"), g(4, "DRAW", "b"), g(5, "WIN", "b")];
    assert.equal(colourScorePct(rows, "w"), 50);
    assert.equal(colourScorePct(rows, "b"), 75);
    assert.equal(colourScorePct([g(1, "DRAW", "w"), g(2, "WIN", "w"), g(3, "WIN", "w")], "w"), 83);
    assert.equal(colourScorePct([], "b"), null);
  });
});

describe("stat line and assembly", () => {
  const phases = {
    opening: { you: 81, band: 74, analysed: 6 },
    middlegame: { you: 70, band: 72, analysed: 6 },
    endgame: { you: 66, band: 60, analysed: 4 },
  };

  it("picks the phase with the largest margin over the band; second person on the own profile", () => {
    assert.equal(statLine(phases, 6, { self: false, name: "martin_k" }), "martin_k is strongest in the opening (81 vs 74 for similar players).");
    assert.equal(statLine(phases, 6, { self: true, name: "x" }), "You are strongest in the opening (81 vs 74 for similar players).");
    assert.equal(statLine({ ...phases, endgame: { you: 70, band: 60, analysed: 4 } }, 6, { self: false, name: "m" })?.includes("endgame (70 vs 60"), true);
  });

  it("null below 5 analysed games or without any band figure", () => {
    assert.equal(statLine(phases, 4, { self: true, name: "x" }), null);
    const noBand = { opening: { you: 81, band: null, analysed: 6 }, middlegame: { you: 70, band: null, analysed: 6 }, endgame: { you: null, band: null, analysed: 0 } };
    assert.equal(statLine(noBand, 6, { self: true, name: "x" }), null);
  });

  it("assembleStats: enough at 5 games not 4, band from the headline rating, contract-valid", () => {
    const row = (games: number) => ({
      games,
      wins: 3,
      draws: 1,
      losses: games - 4,
      pending: 1,
      phases: fixture.rows.map((r) => ({ pa: r.phaseAccuracy, st: stats(r.phaseMoves) })),
      bestWin: { opponent: "martin_k", rating: 1320, gameRef: "cgame0000000000000000000001", at: new Date("2026-11-20T10:00:00Z") },
      bestStreak: { n: 3, from: new Date("2026-11-18T10:00:00Z"), to: new Date("2026-11-19T10:00:00Z") },
      avgOpponent: 1191.4,
      whitePct: 58,
      blackPct: 41,
    });
    const ctx = {
      pool: "blitz" as const,
      headlineRating: 1184,
      bandPhaseAccuracy: [74, 72, 60] as const,
      highest: { rating: 1231, at: new Date("2026-10-02T10:00:00Z") },
      bestWinTitle: "Opera Game",
      subject: { self: false, name: "martin_k" },
    };
    const dto = assembleStats(row(5), ctx);
    assert.equal(PlayerStatsDTO.safeParse(dto).success, true);
    assert.equal(dto.enough, true);
    assert.equal(assembleStats(row(4), ctx).enough, false);
    assert.deepEqual(dto.band, { lo: 1100, hi: 1300, label: "players rated 1100–1300" });
    assert.deepEqual(dto.phases.opening, { you: 91.2, band: 74, analysed: 6 });
    assert.equal(dto.highlights.avgOpponent, 1191);
    assert.equal(dto.statLine, "martin_k is strongest in the opening (91 vs 74 for similar players).");
    const noBaseline = assembleStats(row(5), { ...ctx, bandPhaseAccuracy: null });
    assert.equal(noBaseline.phases.opening.band, null);
    assert.equal(noBaseline.statLine, null);
  });

  // verify-1 UI 12: the best win's title is cut at a word with an ellipsis, never mid-word.
  it("clipTitle: word boundary and an ellipsis within the limit", async () => {
    const { clipTitle } = await import("./stats");
    assert.equal(clipTitle("Opera Game", 20), "Opera Game");
    assert.equal(clipTitle("Petrov's Defense: Three Knights", 20), "Petrov's Defense…");
    assert.ok(clipTitle("Petrov's Defense: Three Knights", 20).length <= 20);
    assert.equal(clipTitle("Supercalifragilisticexpialidocious", 20).length, 20);
  });
});

// calibrate-bots.ts (phase-09 plan 8.12, 12.1; WP-J): the pairing schedule, the adjudication rules and the Elo fit,
// run against fake engines with known strength gaps (the fit recovers them within ±20); the openings fixture; the
// engine's own pick for limit-strength rungs; and the shipped calibration (calibration.json ↔ strength.ts ↔ the
// engine build). One test starts the real stockfish-18-lite-single WASM build the browser loads.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { test } from "node:test";
import {
  CALIBRATED,
  chooseBotMove,
  engineSetup,
  LADDER,
  ladderRow,
  playsEnginePick,
  UNCALIBRATED_NOTE,
  type LadderRow,
} from "@repo/game-core/bot/strength";
import { INITIAL_FEN } from "@repo/game-core/constants";
import { applyUci, Chess, toUci } from "@repo/game-core/rules/chess";
import { ENGINE_HASH } from "../features/engine/manifest";
import {
  ADJACENT_GAMES,
  ANCHOR,
  branches,
  CALIBRATION_PATH,
  CROSS_GAMES,
  fitElo,
  inwardOf,
  loadOpenings,
  MAX_PLIES,
  nextT,
  pairGames,
  parseOpenings,
  playGame,
  RESIGN_CP,
  RESIGN_PLIES,
  rowSignature,
  schedulePairs,
  secant,
  shippedEngine,
  TOLERANCE,
  tunedRow,
  WasmEngine,
  type CalEngine,
  type CalibrationFile,
  type Outcome,
  type SearchJob,
  type SearchOutcome,
} from "./calibrate-bots";

// ── Fake engines ────────────────────────────────────────────────────────────────────────────────────────────────

type Decide = (chess: Chess, own: readonly string[]) => { move: string; cp: number };

/** A fake engine: `decide` sees the position (rebuilt from the job, as the real engine would) and its own moves. */
class FakeEngine implements CalEngine {
  readonly eloFloor = 1320;
  own: string[] = [];
  jobs: SearchJob[] = [];
  constructor(private decide: Decide) {}
  newGame() {
    this.own = [];
  }
  async search(job: SearchJob): Promise<SearchOutcome> {
    this.jobs.push(job);
    const chess = new Chess(job.startFen);
    for (const m of job.moves) assert.ok(applyUci(chess, m), `fake engine got an illegal history move ${m}`);
    const { move, cp } = this.decide(chess, this.own);
    this.own.push(move);
    return { best: move, lines: [{ multipv: 1, depth: 1, uci: move, cp }], capped: false };
  }
  close() {}
}

const sortedLegal = (chess: Chess) =>
  chess
    .moves({ verbose: true })
    .map((m) => toUci(m))
    .sort();

/** Knight out and back (threefold after 8 plies when both sides do it); first legal move when no knight can move. */
const shuffle = (chess: Chess, own: readonly string[]): string => {
  const legal = sortedLegal(chess);
  const last = own.at(-1);
  if (last) {
    const back = last.slice(2, 4) + last.slice(0, 2);
    if (legal.includes(back)) return back;
  }
  const knights = chess
    .moves({ verbose: true })
    .filter((m) => m.piece === "n")
    .map((m) => toUci(m))
    .sort();
  return knights[0] ?? legal[0]!;
};

/** Never repeats a position: the first legal pawn move, else the first legal move. */
const pawnWalk = (chess: Chess): string => {
  const pawns = chess
    .moves({ verbose: true })
    .filter((m) => m.piece === "p")
    .map((m) => toUci(m))
    .sort();
  return pawns[0] ?? sortedLegal(chess)[0]!;
};

const scripted = (moves: string[], cps: number[] = []): Decide => (_chess, own) => ({ move: moves[own.length]!, cp: cps[own.length] ?? 0 });
const row = (elo: number): LadderRow => LADDER.find((r) => r.elo === elo)!;

// ── Openings ────────────────────────────────────────────────────────────────────────────────────────────────────

test("openings.epd: 50 legal, distinct, balanced starts rebuilt from their moves", () => {
  const openings = loadOpenings();
  assert.equal(openings.length, 50);
  assert.equal(new Set(openings.map((o) => o.epd)).size, 50);
  assert.equal(new Set(openings.map((o) => o.id)).size, 50);
  for (const o of openings) {
    assert.ok(o.ce !== null && Math.abs(o.ce) <= 50, `${o.id}: |ce| ${o.ce} > 50`);
    const chess = new Chess(o.fen);
    assert.ok(chess.moves().length > 0 && !chess.isGameOver(), `${o.id} is not a playable position`);
    assert.equal(o.fen.split(" ").slice(0, 4).join(" "), o.epd);
  }
  assert.throws(() => parseOpenings('rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq - id "x"; c0 "Open: 1. d4";'), /reach/);
  assert.throws(() => parseOpenings('8/8/8/8/8/8/8/8 w - - id "y"; c0 "Bad: 1. e5";'), /illegal move/);
});

// ── Schedule ────────────────────────────────────────────────────────────────────────────────────────────────────

test("schedule: 9 adjacent pairs × 200 and three cross-checks × 100, every opening with both colours", () => {
  const pairs = schedulePairs();
  assert.deepEqual(
    pairs.map((p) => `${p.a}-${p.b}:${p.games}`),
    [
      ...[400, 600, 800, 1000, 1200, 1400, 1600, 1800, 2000].map((a) => `${a}-${a + 200}:${ADJACENT_GAMES}`),
      `400-800:${CROSS_GAMES}`,
      `800-1200:${CROSS_GAMES}`,
      `1200-1600:${CROSS_GAMES}`,
    ],
  );
  assert.equal(
    pairs.reduce((n, p) => n + p.games, 0),
    2100,
  );
  const openings = loadOpenings();
  for (const pair of pairs) {
    const games = pairGames(pair, openings, row);
    assert.equal(games.length, pair.games);
    assert.equal(new Set(games.map((g) => g.id)).size, games.length, "ids are unique");
    assert.equal(games.filter((g) => g.white === pair.a).length, pair.games / 2, "each row has White half the time");
    const perOpening = new Map<string, { w: number; b: number }>();
    for (const g of games) {
      const c = perOpening.get(g.opening.id) ?? { w: 0, b: 0 };
      if (g.white === pair.a) c.w++;
      else c.b++;
      perOpening.set(g.opening.id, c);
    }
    assert.equal(perOpening.size, 50, "every opening is used");
    for (const [id, c] of perOpening) assert.equal(c.w, c.b, `${id} is played with both colours equally`);
  }
  // A retuned row changes the ids of its pairs' games (they are replayed), and only those.
  const pair = pairs[4]!; // 1200-1400
  const before = pairGames(pair, openings, row).map((g) => g.id);
  const tuned = (elo: number) => (elo === 1200 ? tunedRow(row(1200), -1) : row(elo));
  assert.notEqual(rowSignature(tuned(1200)), rowSignature(row(1200)));
  assert.ok(pairGames(pair, openings, tuned).every((g, i) => g.id !== before[i]));
  assert.deepEqual(
    pairGames(pairs[6]!, openings, tuned).map((g) => g.id),
    pairGames(pairs[6]!, openings, row).map((g) => g.id),
  );
  assert.deepEqual(branches(), [
    [1200, 1000, 800, 600, 400],
    [1600, 1800, 2000, 2200],
  ]);
  assert.equal(inwardOf(1200), 1400);
  assert.equal(inwardOf(400), 600);
  assert.equal(inwardOf(2200), 2000);
  assert.throws(() => inwardOf(ANCHOR));
});

// ── Adjudication ────────────────────────────────────────────────────────────────────────────────────────────────

test("adjudication constants (plan 8.12)", () => {
  assert.equal(RESIGN_CP, 1000);
  assert.equal(RESIGN_PLIES, 6);
  assert.equal(MAX_PLIES, 200);
  assert.equal(ANCHOR, 1400);
  assert.equal(TOLERANCE, 75);
});

test("P2's end rules come first: checkmate, stalemate, insufficient material", async () => {
  const fools = await playGame({
    ref: "t-mate",
    startFen: INITIAL_FEN,
    white: { row: row(1400), engine: new FakeEngine(scripted(["f2f3", "g2g4"])) },
    black: { row: row(1600), engine: new FakeEngine(scripted(["e7e5", "d8h4"])) },
  });
  assert.deepEqual([fools.score, fools.reason, fools.plies], [0, "checkmate", 4]);

  const stale = await playGame({
    ref: "t-stale",
    startFen: "k7/8/1Q6/8/8/8/8/7K w - - 0 1",
    white: { row: row(1600), engine: new FakeEngine(scripted(["h1g1"], [5000])) },
    black: { row: row(1400), engine: new FakeEngine(scripted([])) },
  });
  assert.deepEqual([stale.score, stale.reason, stale.plies], [0.5, "stalemate", 1]);

  const bare = await playGame({
    ref: "t-insufficient",
    startFen: "8/8/8/4k3/8/8/3nK3/8 w - - 0 1",
    white: { row: row(1400), engine: new FakeEngine(scripted(["e2d2"])) },
    black: { row: row(1600), engine: new FakeEngine(scripted([])) },
  });
  assert.deepEqual([bare.score, bare.reason, bare.plies], [0.5, "insufficient_material", 1]);
});

test("resign: the stronger side's |eval| > 1000 for 6 consecutive plies; the weaker side's eval never decides", async () => {
  const strongWhite = await playGame({
    ref: "t-resign-w",
    startFen: INITIAL_FEN,
    white: { row: row(1600), engine: new FakeEngine((c, own) => ({ move: shuffle(c, own), cp: 1500 })) },
    black: { row: row(1400), engine: new FakeEngine((c, own) => ({ move: shuffle(c, own), cp: 0 })) },
  });
  assert.deepEqual([strongWhite.score, strongWhite.reason, strongWhite.plies], [1, "adjudicated", 6]);

  // The stronger side is Black and sees itself lost (mover's view −1500, mate scores count too): White wins at ply 7.
  const strongBlackLost = await playGame({
    ref: "t-resign-b",
    startFen: INITIAL_FEN,
    white: { row: row(1400), engine: new FakeEngine((c, own) => ({ move: shuffle(c, own), cp: 0 })) },
    black: { row: row(1600), engine: new FakeEngine((c, own) => ({ move: shuffle(c, own), cp: own.length === 1 ? -100_000 : -1500 })) },
  });
  assert.deepEqual([strongBlackLost.score, strongBlackLost.reason, strongBlackLost.plies], [1, "adjudicated", 7]);

  // Only the weaker side reports a decisive eval: no resignation; the shuffle repeats (threefold at ply 8).
  const weakOnly = await playGame({
    ref: "t-weak",
    startFen: INITIAL_FEN,
    white: { row: row(1400), engine: new FakeEngine((c, own) => ({ move: shuffle(c, own), cp: 1500 })) },
    black: { row: row(1600), engine: new FakeEngine((c, own) => ({ move: shuffle(c, own), cp: 0 })) },
  });
  assert.deepEqual([weakOnly.score, weakOnly.reason, weakOnly.plies], [0.5, "threefold", 8]);

  // A dip to 1000 or less (or a sign flip) restarts the count: searches at plies 1, 3, 5 (dip), 7, 9, 11 → ply 12.
  const evals = [1500, 1500, 900, 1500, 1500, 1500, 1500];
  const dip = await playGame({
    ref: "t-dip",
    startFen: INITIAL_FEN,
    white: { row: row(1800), engine: new FakeEngine((c, own) => ({ move: pawnWalk(c), cp: evals[own.length]! })) },
    black: { row: row(1600), engine: new FakeEngine((c) => ({ move: pawnWalk(c), cp: 0 })) },
  });
  assert.deepEqual([dip.score, dip.reason, dip.plies], [1, "adjudicated", 12]);
  const flip = [1500, -1500, 1500, 1500, 1500];
  const flipped = await playGame({
    ref: "t-flip",
    startFen: INITIAL_FEN,
    white: { row: row(1800), engine: new FakeEngine((c, own) => ({ move: pawnWalk(c), cp: flip[own.length]! })) },
    black: { row: row(1600), engine: new FakeEngine((c) => ({ move: pawnWalk(c), cp: 0 })) },
  });
  assert.deepEqual([flipped.score, flipped.reason, flipped.plies], [1, "adjudicated", 10]);
});

test("draw at the ply limit; the bot's move is chosen as in the browser (setup, stop cap, engine pick)", async () => {
  const white = new FakeEngine((c) => ({ move: pawnWalk(c), cp: 20 }));
  const black = new FakeEngine((c) => ({ move: pawnWalk(c), cp: -20 }));
  const g = await playGame({ ref: "t-limit", startFen: INITIAL_FEN, white: { row: row(2000), engine: white }, black: { row: row(1200), engine: black }, maxPlies: 10 });
  assert.deepEqual([g.score, g.reason, g.plies], [0.5, "ply_limit", 10]);
  const setup1200 = engineSetup(row(1200), 1320);
  const setup2000 = engineSetup(row(2000), 1320);
  assert.deepEqual(black.jobs[0]!.options, setup1200.options);
  assert.equal(black.jobs[0]!.go, `go nodes ${row(1200).nodes}`);
  assert.equal(black.jobs[0]!.multiPv, row(1200).multiPv);
  assert.equal(white.jobs[0]!.go, `go nodes ${row(2000).nodes}`);
  assert.deepEqual(white.jobs[0]!.options, setup2000.options);
  assert.deepEqual(white.jobs[0]!.options[1], ["UCI_Elo", String(row(2000).uciElo)]);
  assert.ok(white.jobs.every((j) => j.stopAfterMs === 3000 && j.startFen === INITIAL_FEN));
  assert.deepEqual(white.jobs[2]!.moves, g.moves.slice(0, 4));
});

// ── Engine pick for limit-strength rungs (strength.ts) ──────────────────────────────────────────────────────────

test("limit-strength rungs and the floor fallback play the engine's own pick; weakening rungs ignore it", () => {
  const lines = [{ uci: "e2e4", cp: 30 }];
  assert.equal(chooseBotMove({ ref: "r", ply: 0, fen: INITIAL_FEN, row: ladderRow(1400), lines, engineBest: "d2d4" }), "d2d4");
  assert.equal(chooseBotMove({ ref: "r", ply: 0, fen: INITIAL_FEN, row: engineSetup(ladderRow(1800), 1320), lines, engineBest: "g1f3" }), "g1f3");
  assert.equal(chooseBotMove({ ref: "r", ply: 0, fen: INITIAL_FEN, row: ladderRow(1400), lines }), "e2e4", "no pick: the best line");
  assert.equal(chooseBotMove({ ref: "r", ply: 0, fen: INITIAL_FEN, row: ladderRow(1400), lines, engineBest: "e2e5" }), "e2e4", "illegal pick ignored");
  const mate = [{ uci: "d8h4", mate: 1 }];
  const fools = "rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq - 0 2";
  assert.equal(chooseBotMove({ ref: "r", ply: 3, fen: fools, row: ladderRow(1400), lines: mate, engineBest: "a7a6" }), "d8h4", "a forced mate is played");
  assert.ok(playsEnginePick(ladderRow(2200)));
  assert.ok(playsEnginePick(engineSetup(ladderRow(1400), 1450)), "floor fallback (Skill Level 7, no weakening layer)");
  assert.ok(!playsEnginePick(ladderRow(800)));
  assert.ok(!playsEnginePick(engineSetup(ladderRow(400), 1320)));
  for (let ply = 0; ply < 60; ply++) {
    const four = [
      { uci: "e2e4", cp: 30 },
      { uci: "d2d4", cp: 25 },
      { uci: "g1f3", cp: 20 },
      { uci: "c2c4", cp: 15 },
    ];
    const plain = chooseBotMove({ ref: "w", ply, fen: INITIAL_FEN, row: ladderRow(400), lines: four });
    assert.equal(chooseBotMove({ ref: "w", ply, fen: INITIAL_FEN, row: ladderRow(400), lines: four, engineBest: "h2h3" }), plain);
  }
  assert.equal(UNCALIBRATED_NOTE, "strength not yet calibrated");
});

// ── Fit ─────────────────────────────────────────────────────────────────────────────────────────────────────────

const TRUE: Record<number, number> = { 400: 330, 600: 560, 800: 790, 1000: 1030, 1200: 1180, 1400: 1400, 1600: 1655, 1800: 1810, 2000: 2060, 2200: 2190 };
const expectedScore = (a: number, b: number) => 1 / (1 + 10 ** ((TRUE[b]! - TRUE[a]!) / 400));
const GOLDEN = (Math.sqrt(5) - 1) / 2;

/** Stratified outcome of game `k` of a pair for row `a` (low discrepancy, so 200 games carry the true proportions). */
function plannedScore(a: number, b: number, k: number): number {
  const e = expectedScore(a, b);
  const draws = Math.min(0.2, 1.6 * Math.min(e, 1 - e));
  const u = (((k + 0.5) * GOLDEN) % 1 + 1) % 1;
  if (u < e - draws / 2) return 1;
  if (u < e + draws / 2) return 0.5;
  return 0;
}

test("fit: exact proportions with known ratings are recovered (anchor pinned, intervals shrink with games)", () => {
  const outcomes: Outcome[] = [];
  for (const pair of schedulePairs()) {
    for (let k = 0; k < pair.games; k++) {
      const s = plannedScore(pair.a, pair.b, k);
      outcomes.push(k % 2 === 0 ? { white: pair.a, black: pair.b, score: s } : { white: pair.b, black: pair.a, score: 1 - s });
    }
  }
  const fit = fitElo(outcomes);
  assert.equal(fit.get(ANCHOR)!.measured, ANCHOR);
  assert.equal(fit.get(ANCHOR)!.ci95, 0);
  for (const r of LADDER) {
    const f = fit.get(r.elo)!;
    assert.ok(Math.abs(f.measured - TRUE[r.elo]!) <= 20, `${r.elo}: ${f.measured.toFixed(1)} vs ${TRUE[r.elo]}`);
  }
  assert.ok(fit.get(400)!.ci95 > fit.get(1200)!.ci95, "the interval grows away from the anchor");
  assert.equal(fit.get(1200)!.games, 200 + 200 + 100 + 100);
  // Rows not connected to the anchor get no estimate; a perfect score stays finite (virtual draws).
  const partial = fitElo([
    ...Array.from({ length: 10 }, () => ({ white: 1200, black: 1400, score: 1 })),
    { white: 400, black: 600, score: 1 },
  ]);
  assert.ok(partial.has(1200) && Number.isFinite(partial.get(1200)!.measured) && partial.get(1200)!.measured > 1700);
  assert.ok(!partial.has(400) && !partial.has(600));
  assert.equal(fitElo([{ white: 400, black: 600, score: 1 }]).size, 0, "no anchor, no fit");
});

test("fit: a full fake-engine tournament through the schedule and the adjudication recovers known gaps within ±20", async () => {
  const openings = loadOpenings();
  const rows = new Map(LADDER.map((r) => [r.elo, { ...r, weaken: null }]));
  const rowOf = (elo: number) => rows.get(elo)!;
  const plan = { winner: null as "w" | "b" | null };
  const decide: Decide = (chess, own) => {
    const mover = chess.turn();
    const cp = plan.winner === null ? 0 : plan.winner === mover ? 1500 : -1500;
    return { move: shuffle(chess, own), cp };
  };
  const white = new FakeEngine(decide);
  const black = new FakeEngine(decide);
  const outcomes: Outcome[] = [];
  const reasons = new Map<string, number>();
  for (const pair of schedulePairs()) {
    const games = pairGames(pair, openings, rowOf);
    for (const [k, g] of games.entries()) {
      const sA = plannedScore(pair.a, pair.b, k);
      const aIsWhite = g.white === pair.a;
      const whiteScore = aIsWhite ? sA : 1 - sA;
      plan.winner = whiteScore === 0.5 ? null : whiteScore === 1 ? "w" : "b";
      const rec = await playGame({ ref: g.id, startFen: g.opening.fen, white: { row: rowOf(g.white), engine: white }, black: { row: rowOf(g.black), engine: black } });
      reasons.set(rec.reason, (reasons.get(rec.reason) ?? 0) + 1);
      outcomes.push({ white: g.white, black: g.black, score: rec.score });
    }
  }
  assert.equal(outcomes.length, 2100);
  assert.ok((reasons.get("adjudicated") ?? 0) > 1000 && (reasons.get("threefold") ?? 0) > 100, JSON.stringify([...reasons]));
  const fit = fitElo(outcomes);
  for (const r of LADDER) {
    const gap = fit.get(r.elo)!.measured - ANCHOR;
    const trueGap = TRUE[r.elo]! - TRUE[ANCHOR]!;
    assert.ok(Math.abs(gap - trueGap) <= 20, `${r.elo}: gap ${gap.toFixed(1)} vs ${trueGap}`);
  }
});

// ── Tuning ──────────────────────────────────────────────────────────────────────────────────────────────────────

// P2's uncalibrated rows (phase-02 plan 8.13), the base the shipped calibration was tuned from.
const P2_1200: LadderRow = { elo: 1200, limitStrength: false, uciElo: null, skill: 5, nodes: 6000, multiPv: 3, weaken: { altPct: 0.1, maxLossCp: 120, randomPct: 0 } };
const P2_400: LadderRow = { elo: 400, limitStrength: false, uciElo: null, skill: 0, nodes: 400, multiPv: 4, weaken: { altPct: 0.35, maxLossCp: 300, randomPct: 0.1 } };
const P2_1800: LadderRow = { elo: 1800, limitStrength: true, uciElo: 1800, skill: null, nodes: 70_000, multiPv: 1, weaken: null };

test("tuning: limit rows move UCI_Elo; weakening rows trade nodes against weakening; the secant converges", () => {
  const up = tunedRow(P2_1800, 120, 1320);
  assert.equal(up.uciElo, 1920);
  assert.equal(up.nodes, 70_000);
  assert.equal(tunedRow({ ...P2_1800, uciElo: 1600 }, -800, 1320).uciElo, 1320, "never below the engine's floor");
  assert.equal(tunedRow(P2_1200, 0), P2_1200);
  // The shipped 1200 row is P2's row moved by the run's t = -2.5.
  assert.deepEqual(tunedRow(P2_1200, -2.5), row(1200));
  const weaker = tunedRow(P2_1200, -2);
  assert.equal(weaker.nodes, 1500);
  assert.equal(weaker.weaken!.altPct, 0.55);
  assert.equal(weaker.weaken!.randomPct, 0.09, "a row with no random share gets one when it must get weaker");
  assert.equal(weaker.weaken!.maxLossCp, 120);
  const stronger = tunedRow(P2_400, 1);
  assert.equal(stronger.nodes, 800);
  assert.equal(stronger.weaken!.altPct, 0.18);
  assert.equal(stronger.weaken!.randomPct, 0.05);
  assert.ok(tunedRow(P2_400, -6).weaken!.randomPct <= 0.5 && tunedRow(P2_400, -6).weaken!.altPct <= 0.6);

  // A row whose true strength responds to t with an unknown slope: within ±75 in at most three rounds.
  for (const [slope, start] of [
    [180, 2100],
    [420, 1650],
    [260, 700],
  ] as const) {
    const measure = (t: number) => start + slope * t;
    const history = [{ t: 0, measured: measure(0) }];
    let rounds = 0;
    while (Math.abs(history.at(-1)!.measured - 1200) > TOLERANCE && rounds < 3) {
      const t = nextT(history, 1200, "weaken");
      history.push({ t, measured: measure(t) });
      rounds++;
    }
    assert.ok(Math.abs(history.at(-1)!.measured - 1200) <= TOLERANCE, `slope ${slope}: ${JSON.stringify(history)}`);
  }
  assert.equal(secant([{ t: 0, measured: 2000 }, { t: -2, measured: 1500 }], "weaken"), 250);
  assert.equal(secant([{ t: 0, measured: 2000 }, { t: -2, measured: 2010 }], "weaken"), null, "a nonsense slope is not used");
  assert.equal(nextT([{ t: 0, measured: 1700 }], 1600, "limit"), -100);
  assert.equal(nextT([{ t: 0, measured: 2200 }], 1200, "weaken", 500), -2, "the inward row's slope is used first");
  assert.equal(nextT([{ t: 0, measured: 2441, ci95: 482 }], 1200, "weaken"), -2.5, "one round moves at most MAX_STEP");
  assert.equal(nextT([{ t: 0, measured: 2400 }], 1600, "limit"), -400);
  assert.equal(secant([{ t: 0, measured: 2441, ci95: 482 }, { t: -2.5, measured: 1500, ci95: 60 }], "weaken"), null, "a near-shutout does not feed the secant");
});

// ── The shipped calibration ─────────────────────────────────────────────────────────────────────────────────────

test("calibration.json matches the shipped engine build and strength.ts (CALIBRATED, the measured rows)", () => {
  assert.ok(existsSync(CALIBRATION_PATH), "run `calibrate-bots.ts report --write`");
  const file = JSON.parse(readFileSync(CALIBRATION_PATH, "utf8")) as CalibrationFile;
  assert.equal(file.build, `sf18-lite-${ENGINE_HASH}`);
  assert.equal(shippedEngine().build, file.build);
  assert.match(file.date, /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(
    file.rows.map((r) => r.shown),
    LADDER.map((r) => r.elo),
  );
  assert.deepEqual(Object.keys(CALIBRATED).map(Number), LADDER.map((r) => r.elo));
  for (const r of file.rows) {
    assert.equal(CALIBRATED[r.shown], r.calibrated, `CALIBRATED[${r.shown}]`);
    if (!r.calibrated) continue;
    assert.ok(r.measured !== null && Math.abs(r.measured - r.shown) <= TOLERANCE, `${r.shown} measured ${r.measured}`);
    assert.ok(r.games >= ADJACENT_GAMES);
    assert.deepEqual(row(r.shown), r.row, `strength.ts ships the knobs row ${r.shown} was measured with`);
  }
});

// ── The real engine ─────────────────────────────────────────────────────────────────────────────────────────────

test("the browser's WASM engine runs under Node with the browser's command sequence", { timeout: 60_000 }, async () => {
  const engine = await WasmEngine.start(shippedEngine().glue);
  try {
    assert.equal(engine.eloFloor, 1320);
    const setup = engineSetup(ladderRow(400), engine.eloFloor);
    engine.newGame();
    const r = await engine.search({ startFen: INITIAL_FEN, moves: ["e2e4"], options: setup.options, go: setup.go, multiPv: setup.multiPv, stopAfterMs: 3000 });
    assert.ok(!r.capped);
    assert.ok(r.lines.length >= 1 && r.lines.length <= 4);
    const chess = new Chess(INITIAL_FEN);
    applyUci(chess, "e2e4");
    assert.ok(applyUci(chess, r.best), `bestmove ${r.best} is legal`);
  } finally {
    engine.close();
  }
});

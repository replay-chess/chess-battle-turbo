// The recompute tool's pure parts (phase-09 plan 6.10): the replay over in-memory games (anchors, order, inactivity,
// handicap, float4 read-back, the report thresholds), the CLI and the backup guards. The database run with 200 games
// written through the live finish is recompute.int.test.ts.
import assert from "node:assert/strict";
import path from "node:path";
import { describe, it } from "node:test";
import { GAME } from "@repo/game-core/rating";
import { updateBothAfterGame } from "@repo/game-core/rating/game";
import { edgeEloForWhite } from "@repo/game-core/rating/handicap";
import { inflateForIdle } from "@repo/game-core/rating/inactivity";
import {
  PoolReplayer,
  anchorState,
  asStoredReal,
  assertBackupDir,
  isStandardStart,
  legendEdges,
  parseRecomputeArgs,
  timeClassesOf,
  toCsv,
  type RatedGame,
  type StoredRating,
} from "./recompute";

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const OPERA = "rn1qkb1r/p3pppp/2p2n2/1p6/4P3/1QN5/PPP2PPP/R1B1KB1R b KQkq - 1 9";
const DAY = 86_400_000;
const T0 = Date.parse("2026-09-01T10:00:00.000Z");

function stored(userId: bigint, over: Partial<StoredRating> = {}): StoredRating {
  return {
    userId,
    rating: 1500,
    rd: 350,
    volatility: 0.06,
    games: 0,
    peak: null,
    peakAt: null,
    seedRating: null,
    seedRd: null,
    updatedAt: new Date(T0),
    ...over,
  };
}

let gid = 0n;
function game(white: bigint, black: bigint, outcome: RatedGame["outcome"], startMs: number, fen = START): RatedGame {
  gid++;
  return {
    id: gid,
    startedAt: new Date(startMs),
    completedAt: new Date(startMs + 10 * 60_000),
    outcome,
    startingFen: fen,
    whiteId: white,
    blackId: black,
    w: { before: null, after: null, delta: null },
    b: { before: null, after: null, delta: null },
  };
}

describe("asStoredReal (a real column read back)", () => {
  it("is the float4 value as its shortest decimal, parsed as a double", () => {
    assert.equal(asStoredReal(0.06), 0.06);
    assert.equal(asStoredReal(1184), 1184);
    const x = 1464.050712345;
    assert.equal(Math.fround(asStoredReal(x)), Math.fround(x));
    assert.ok(String(asStoredReal(x)).replace(/[-.]/g, "").length <= 9);
    assert.equal(asStoredReal(asStoredReal(x)), asStoredReal(x), "idempotent");
  });
});

describe("PoolReplayer (plan 6.10 steps 2–4)", () => {
  it("anchors: the seed values, else 1500 / 350, volatility 0.06, no games", () => {
    assert.deepEqual(anchorState(stored(1n, { seedRating: 1184, seedRd: 200 })), {
      rating: 1184,
      rd: 200,
      vol: 0.06,
      games: 0,
      peak: null,
      peakAt: null,
      updatedAt: null,
    });
    assert.deepEqual([anchorState(null).rating, anchorState(null).rd], [1500, 350]);
  });

  it("replays like the live finish: pre-game values of both, inflation to the game start, handicap, read-back values", () => {
    const rows = new Map([
      [1n, stored(1n, { seedRating: 1184, seedRd: 200 })],
      [2n, stored(2n, { seedRating: 1400, seedRd: 300 })],
    ]);
    const edges = new Map([[OPERA, edgeEloForWhite(120)]]);
    const r = new PoolReplayer("BLITZ", rows, edges);
    const g1 = game(1n, 2n, "WHITE", T0);
    const g2 = game(2n, 1n, "DRAW", T0 + 30 * DAY, OPERA);
    r.add(g1);
    r.add(g2);

    // The same steps by hand.
    const a0 = { rating: 1184, rd: 200, vol: 0.06, games: 0, peak: null };
    const b0 = { rating: 1400, rd: 300, vol: 0.06, games: 0, peak: null };
    const u1 = updateBothAfterGame(a0, b0, 1, 0, GAME);
    const back = (u: typeof u1.w) => ({ rating: asStoredReal(u.rating), rd: asStoredReal(u.rd), vol: asStoredReal(u.vol), games: u.games, peak: u.peak });
    const a1 = back(u1.w);
    const b1 = back(u1.b);
    const start2 = g2.startedAt.getTime();
    const wIn = inflateForIdle(b1, g1.completedAt.getTime(), start2, GAME);
    const bIn = inflateForIdle(a1, g1.completedAt.getTime(), start2, GAME);
    assert.ok(wIn.rd > b1.rd, "30 idle days inflate the RD");
    const u2 = updateBothAfterGame(wIn, bIn, 0.5, edgeEloForWhite(120), GAME);

    assert.equal(r.states.get(2n)!.rating, asStoredReal(u2.w.rating));
    assert.equal(r.states.get(1n)!.rating, asStoredReal(u2.b.rating));
    assert.equal(r.states.get(1n)!.games, 2);
    assert.equal(r.states.get(1n)!.updatedAt?.getTime(), g2.completedAt.getTime());
    assert.equal(r.states.get(1n)!.peakAt?.getTime(), u2.b.peakChanged ? g2.completedAt.getTime() : g1.completedAt.getTime());

    // The stored game rows were null: every row is reported, with the replayed display values.
    const res = r.result();
    assert.equal(res.games, 2);
    assert.equal(res.changedGameRows.length, 4);
    assert.deepEqual(res.changedGameRows[0]!.replayed, { before: 1184, after: u1.w.after, delta: u1.w.delta });
    // The stored rows still hold the anchors: both members differ, and both are reported (games 0 → 2).
    assert.deepEqual(res.changedUsers.map((u) => u.userId).sort(), [1n, 2n]);
    assert.deepEqual(res.unknownPositions, []);
  });

  it("reports nothing when the stored values are the replay's; flags > 1 point and count / peak changes only", () => {
    const rows = new Map([
      [1n, stored(1n)],
      [2n, stored(2n)],
    ]);
    const first = new PoolReplayer("RAPID", rows, new Map());
    const g = game(1n, 2n, "BLACK", T0);
    first.add(g);
    const s1 = first.states.get(1n)!;
    const s2 = first.states.get(2n)!;
    const up = updateBothAfterGame(anchorState(null), anchorState(null), 0, 0, GAME);
    g.w = { before: up.w.before, after: up.w.after, delta: up.w.delta };
    g.b = { before: up.b.before, after: up.b.after, delta: up.b.delta };
    const exact = new Map([
      [1n, stored(1n, { rating: s1.rating, rd: s1.rd, volatility: s1.vol, games: 1, peak: s1.peak })],
      [2n, stored(2n, { rating: s2.rating + 0.5, rd: s2.rd, volatility: s2.vol, games: 1, peak: s2.peak })],
    ]);
    const again = new PoolReplayer("RAPID", exact, new Map());
    again.add(g);
    const res = again.result();
    assert.equal(res.changedGameRows.length, 0);
    assert.deepEqual(res.changedUsers, [], "0.5 points is under the report threshold");
    assert.deepEqual(res.rewriteUsers.map((u) => u.userId), [2n], "but --apply rewrites it");
    assert.equal(res.maxDiff.rating, 0.5);
  });

  it("a rated game from a position outside LEGEND_POOL is counted as not replayable; a player without a row is noted", () => {
    const r = new PoolReplayer("BLITZ", new Map([[1n, stored(1n)]]), new Map());
    r.add(game(1n, 9n, "WHITE", T0, OPERA));
    const res = r.result();
    assert.deepEqual(res.unknownPositions, [gid]);
    assert.deepEqual(res.missingRows, [9n]);
  });
});

describe("recompute CLI and guards", () => {
  it("pools, CLASSICAL in RAPID, the standard start", () => {
    assert.deepEqual(parseRecomputeArgs(["--pool", "blitz"]).pools, ["BLITZ"]);
    assert.deepEqual(parseRecomputeArgs(["--pool", "all", "--dry-run"]).pools, ["BULLET", "BLITZ", "RAPID"]);
    assert.deepEqual(timeClassesOf("RAPID"), ["RAPID", "CLASSICAL"]);
    assert.deepEqual(timeClassesOf("BULLET"), ["BULLET"]);
    assert.equal(isStandardStart(START), true);
    assert.equal(isStandardStart(OPERA), false);
  });

  it("legendEdges: the pool's FEN → White's edge; the committed pool by default", async () => {
    const { LEGEND_POOL } = await import("@repo/game-core/matchmaking/legend-pool");
    assert.equal(legendEdges().size, LEGEND_POOL.length);
    const edges = legendEdges([{ fen: OPERA, balanceCp: 100 }]);
    assert.equal(edges.get(OPERA), edgeEloForWhite(100));
    assert.ok(Math.abs(edges.get(OPERA)! - 64) < 1, "100 cp ≈ +64 Elo (plan 8.6)");
  });

  it("refuses unknown flags, a missing pool, --apply with --dry-run, and a backup directory inside the repository", () => {
    assert.throws(() => parseRecomputeArgs([]), /--pool/);
    assert.throws(() => parseRecomputeArgs(["--pool", "daily"]), /BULLET, BLITZ, RAPID or all/);
    assert.throws(() => parseRecomputeArgs(["--pool", "all", "--yes"]), /unknown argument/);
    assert.throws(() => parseRecomputeArgs(["--pool", "all", "--apply", "--dry-run"]), /either/);
    assert.throws(() => parseRecomputeArgs(["--pool", "all", "--apply"]), /--backup-dir/);
    const repo = path.resolve(import.meta.dirname, "../../../..");
    assert.throws(() => assertBackupDir(path.join(repo, "backups"), repo), /inside the repository/);
    assert.throws(() => assertBackupDir(repo, repo), /inside the repository/);
    assert.equal(assertBackupDir("/var/backups/replay", repo), "/var/backups/replay");
    const cli = parseRecomputeArgs(["--pool", "RAPID", "--apply", "--backup-dir", "/var/backups/replay", "--force-after-drain", "--remote"]);
    assert.deepEqual([cli.apply, cli.backupDir, cli.forceAfterDrain, cli.remote], [true, "/var/backups/replay", true, true]);
  });

  it("CSV: header from the first row, quoting, ISO dates, empty for null", () => {
    assert.equal(
      toCsv([
        { a: 1n, b: "x,y", c: null, d: new Date("2026-11-18T09:00:00.000Z") },
        { a: 2n, b: 'q"q', c: 1.5, d: null },
      ]),
      'a,b,c,d\n1,"x,y",,2026-11-18T09:00:00.000Z\n2,"q""q",1.5,',
    );
    assert.equal(toCsv([]), "");
  });
});

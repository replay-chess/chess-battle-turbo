/**
 * The rating recompute against a real Postgres (phase-09 plan 6.10, 12.1 recompute row). 200 rated games are written
 * through the live path, exactly as the socket does it:
 *   - members with real P4 rows (@repo/db/seed/p04-personas `writeP04Persona`: Chess.com + Lichess links, a self-chosen
 *     level, nothing at all), half of them seeded at "link time" by @repo/domain/ratings `seedPlayerRatings`;
 *   - each game created by @repo/db/live `createMatchedGame` (ratingBefore from the effective rating, the pair cap: a
 *     pair's 4th game in 24 h is casual), from the standard start or a legend position with a handicap;
 *   - its end taken from a real CC0 Lichess game of the perf-archive member (moves, clocks, outcome, end method, PGN),
 *     rated from the players' effective ratings (@repo/domain/ratings `getEffectiveRatings`) with game-core's
 *     `inflateForIdle` + `updateBothAfterGame`, and written by @repo/db/live `finishGame` with the P9 fragment, as the
 *     socket role replay_realtime.
 * Then `recompute --dry-run` reports 0 differences (bit-identical), a corrupted game row and a corrupted rating are
 * reported, and `--apply` (backup outside the repository) repairs them so the next dry run is clean again.
 *
 * Skipped unless TEST_DATABASE_URL is set (a local Docker Postgres with every migration and db-setup's data; never
 * Neon). The members are `@test.invalid` users of this run; other rated games on the database (other suites) are part
 * of the replay too, which is the point: the tool rebuilds whatever the finish wrote.
 */
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { gunzipSync } from "node:zlib";
import { Chess } from "chess.js";
import { Prisma, PrismaClient, createPrismaClient } from "@repo/db";
import { abortGame, createMatchedGame } from "@repo/db/live";
import { writeP04Persona, type LedgerKeys } from "@repo/db/seed/p04-personas";
import { seedPlayerRatings } from "@repo/domain/ratings/seedPlayerRatings";
import { edgeEloForWhite } from "@repo/game-core/rating/handicap";
import type { SeedPool } from "@repo/game-core/rating/seed";
import { ratingPoolOf } from "@repo/game-core/rules/timeClass";
import { INITIAL_FEN, deleteMembersAndGames, playRatedGame, realGameEnds, type GameEnd } from "./rated-game.testkit";
import { runRecompute, type EdgeMap } from "./recompute";

const TEST_URL = process.env.TEST_DATABASE_URL;
const RT_URL = process.env.TEST_REALTIME_DATABASE_URL ?? TEST_URL;
const LOCAL = new Set(["localhost", "127.0.0.1", "::1", "postgres"]);
const GAMES = 200;
const RUN = `${Date.now().toString(36)}${randomBytes(3).toString("hex")}`;
const PEPPER = "p9-recompute-int";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const LEDGER: LedgerKeys = {
  emailHash: (e) => sha(`${PEPPER}\n${e.trim().toLowerCase()}`),
  handleHash: (p, u, v) => `${v ? "v:" : "u:"}${sha(`${PEPPER}\n${p}:${u}`)}`,
};
/** The presets of the hub (CT TC_PRESET_SECONDS), so every pool and CLASSICAL → RAPID are covered. */
const PRESETS = [
  [60, 0],
  [120, 1],
  [180, 0],
  [180, 2],
  [300, 0],
  [300, 3],
  [600, 0],
  [900, 10],
  [1800, 0],
] as const;

/** A seeded PRNG (mulberry32): the same games every run of this seed, still "random" games. */
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("ratings recompute (Postgres, 200 rated games through the live finish)", { skip: TEST_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let owner: PrismaClient;
  let rt: PrismaClient;
  let backupDir: string;
  const members: { id: bigint; name: string }[] = [];
  const rand = prng(20261118);
  let realEnds: GameEnd[] = [];
  let legend: { id: bigint; fen: string } | null = null;
  let edges: EdgeMap;
  const ratedGameIds: bigint[] = [];
  // Every run is limited to this file's members: CI's `pnpm -r test:int` runs the socket, worker and other web suites on
  // the same database at the same time, and their rated games (live ones, RATINGS_APPLY=off ones, hand-set values) are
  // not this replay's. The unscoped CLI guard is asserted on its own below.
  const scope = () => members.map((m) => m.id);

  before(async () => {
    for (const u of [TEST_URL!, RT_URL!]) assert.ok(LOCAL.has(new URL(u).hostname), "a local Postgres only");
    owner = createPrismaClient({ datasourceUrl: TEST_URL });
    rt = new PrismaClient({ datasourceUrl: RT_URL });
    backupDir = mkdtempSync(path.join(os.tmpdir(), "p9-recompute-"));

    // Real game ends: the perf-archive member's CC0 Lichess games (db-setup.sh, graded by the worker's code).
    realEnds = await realGameEnds(owner);
    assert.ok(realEnds.length >= 20, `real finished games available (${realEnds.length})`);

    // A legend position of seed:content, with a handicap from its own evaluation sign (a test LEGEND_POOL entry).
    const pos = await owner.$queryRaw<{ id: bigint; fen: string }[]>(Prisma.sql`
      SELECT id, fen FROM chess_positions WHERE fen IS NOT NULL ORDER BY id LIMIT 1`);
    legend = pos[0] ?? null;
    edges = new Map(legend ? [[legend.fen, edgeEloForWhite(80)]] : []);

    // 16 members with real P4 rows; half seeded at link time, half left to the first finish's anchors.
    const personas = ["connected-both", "connected-none-member", "connected-both", null] as const;
    for (let i = 0; i < 16; i++) {
      const email = `p9rc-${RUN}-${i}@test.invalid`;
      const name = `rc_${RUN}_${i}`.slice(0, 40);
      const rows = await owner.$queryRaw<{ id: bigint }[]>(Prisma.sql`
        INSERT INTO users ("referenceId", code, "googleId", email, name, "updatedAt")
        VALUES (${`c${RUN}${String(i).padStart(3, "0")}`.slice(0, 25).padEnd(25, "0")}, ${`rc${RUN}${i}`.slice(0, 20)},
                ${`g-p9rc-${RUN}-${i}`}, ${email}, ${name}, (now() AT TIME ZONE 'UTC'))
        RETURNING id`);
      const id = rows[0]!.id;
      const persona = personas[i % personas.length];
      if (persona) await writeP04Persona(owner, email, persona, { now: new Date(), ledger: LEDGER });
      if (persona && i % 2 === 0) await seedPlayerRatings(owner, id);
      members.push({ id, name });
    }
  });

  after(async () => {
    if (owner) {
      await deleteMembersAndGames(owner, members.map((m) => m.id));
      await owner.$disconnect();
    }
    await rt?.$disconnect();
    if (backupDir) rmSync(backupDir, { recursive: true, force: true });
  });

  /** A few legal plies from a legend position (the moves of a game that ended by resignation there). */
  function legendEnd(fen: string): GameEnd {
    const chess = new Chess(fen);
    const uci: string[] = [];
    for (let i = 0; i < 6 && !chess.isGameOver(); i++) {
      const moves = chess.moves({ verbose: true });
      const m = moves[Math.floor(rand() * moves.length)]!;
      chess.move(m);
      uci.push(`${m.from}${m.to}${m.promotion ?? ""}`);
    }
    const outcome = rand() < 0.45 ? "WHITE" : rand() < 0.8 ? "BLACK" : "DRAW";
    return {
      moves: uci.join(" "),
      moveClocksMs: null,
      plyCount: uci.length,
      fen: chess.fen(),
      endMethod: outcome === "DRAW" ? "AGREEMENT" : "RESIGNATION",
      outcome,
      pgn: null,
      whiteTimeMs: null,
      blackTimeMs: null,
    };
  }

  async function playOne(): Promise<boolean> {
    const a = members[Math.floor(rand() * members.length)]!;
    let b = members[Math.floor(rand() * members.length)]!;
    while (b.id === a.id) b = members[Math.floor(rand() * members.length)]!;
    const [initialSeconds, incrementSeconds] = PRESETS[Math.floor(rand() * PRESETS.length)]!;
    const fromLegend = legend !== null && rand() < 0.15;
    const startingFen = fromLegend ? legend!.fen : INITIAL_FEN;
    const end = fromLegend ? legendEnd(startingFen) : realEnds[Math.floor(rand() * realEnds.length)]!;
    const played = await playRatedGame(owner, rt, {
      white: a,
      black: b,
      initialSeconds,
      incrementSeconds,
      end,
      startingFen,
      chessPositionId: fromLegend ? legend!.id : null,
      edgeWhite: fromLegend ? edges.get(startingFen)! : 0,
    });
    const stored = await owner.$queryRaw<{ timeClass: string }[]>(Prisma.sql`SELECT "timeClass"::text AS "timeClass" FROM games WHERE id = ${played.id}`);
    assert.equal(ratingPoolOf(stored[0]!.timeClass as "BLITZ") as SeedPool, played.pool, "the stored time class rates in the pool");
    if (played.rated) ratedGameIds.push(played.id);
    return played.rated;
  }

  it(`writes ${GAMES} rated games through the live path; the dry run reports 0 differences`, { timeout: 600_000 }, async () => {
    let casual = 0;
    while (ratedGameIds.length < GAMES) if (!(await playOne())) casual++;
    const pools = await owner.$queryRaw<{ pool: string; n: number }[]>(Prisma.sql`
      SELECT g."timeClass"::text AS pool, count(*)::int AS n FROM games g WHERE g.id = ANY(${ratedGameIds}::bigint[]) GROUP BY 1 ORDER BY 1`);
    assert.ok(pools.length >= 3, `games in several time classes: ${JSON.stringify(pools)}`);
    assert.ok(casual > 0 || members.length > 20, "the pair cap made some games casual");

    const lines: string[] = [];
    const run = await runRecompute(owner, { pools: ["BULLET", "BLITZ", "RAPID"], apply: false, forceAfterDrain: false }, { edges, scope: scope(), log: (l) => lines.push(l) });
    for (const r of run.replays) {
      assert.equal(r.changedUsers.length, 0, `${r.pool}: members off\n${lines.join("\n")}`);
      assert.equal(r.rewriteUsers.length, 0, `${r.pool}: rows that differ at all\n${lines.join("\n")}`);
      assert.equal(r.changedGameRows.length, 0, `${r.pool}: game rows\n${lines.join("\n")}`);
      assert.deepEqual(r.maxDiff, { rating: 0, rd: 0, volatility: 0 }, `${r.pool}: bit-identical replay`);
      assert.deepEqual(r.unknownPositions, []);
      assert.deepEqual(r.missingRows, []);
    }
    const replayed = run.replays.reduce((n, r) => n + r.games, 0);
    assert.ok(replayed >= GAMES, `every rated game replayed (${replayed})`);
  });

  it("a corrupted game row and a corrupted rating are reported; --apply (backup outside the repo) repairs both", { timeout: 300_000 }, async () => {
    const victimGame = ratedGameIds[ratedGameIds.length - 3]!;
    const gp = await owner.$queryRaw<{ userId: bigint; ratingAfter: number; timeClass: string }[]>(Prisma.sql`
      SELECT "userId", "ratingAfter", "timeClass"::text AS "timeClass" FROM game_players WHERE "gameId" = ${victimGame} AND color = 'w'`);
    const pool = ratingPoolOf(gp[0]!.timeClass as "BLITZ") as SeedPool;
    await owner.$executeRaw(Prisma.sql`UPDATE game_players SET "ratingAfter" = "ratingAfter" + 40 WHERE "gameId" = ${victimGame} AND color = 'w'`);
    const victimUser = members[3]!.id;
    const row = await owner.$queryRaw<{ pool: string; rating: number }[]>(Prisma.sql`
      SELECT pool::text AS pool, rating FROM player_ratings WHERE "userId" = ${victimUser} AND games > 0 ORDER BY games DESC LIMIT 1`);
    assert.ok(row[0], "the victim member has a rated pool");
    await owner.$executeRaw(Prisma.sql`UPDATE player_ratings SET rating = rating + 25 WHERE "userId" = ${victimUser} AND pool = ${row[0]!.pool}::"TimeClass"`);

    const dry = await runRecompute(owner, { pools: ["BULLET", "BLITZ", "RAPID"], apply: false, forceAfterDrain: false }, { edges, scope: scope() });
    const gameDiffs = dry.replays.flatMap((r) => r.changedGameRows);
    assert.deepEqual(
      gameDiffs.map((d) => [d.gameId, d.color, d.stored.after! - d.replayed.after]),
      [[victimGame, "w", 40]],
      "exactly the corrupted game row",
    );
    const userDiffs = dry.replays.flatMap((r) => r.changedUsers.map((u) => [r.pool, u.userId, Math.round(u.stored.rating - u.replayed.rating)]));
    assert.deepEqual(userDiffs, [[row[0]!.pool, victimUser, 25]], "exactly the corrupted rating");
    assert.equal(dry.replays.find((r) => r.pool === pool)!.changedGameRows.length, 1);

    await assert.rejects(
      runRecompute(owner, { pools: ["BLITZ"], apply: true, backupDir: path.resolve(process.cwd(), "tmp-backups"), forceAfterDrain: false }, { edges, scope: scope() }),
      /inside the repository/,
    );

    const applied = await runRecompute(owner, { pools: ["BULLET", "BLITZ", "RAPID"], apply: true, backupDir, forceAfterDrain: false }, { edges, scope: scope() });
    assert.equal(applied.applied.reduce((n, a) => n + a.gameRows, 0), 1);
    assert.equal(applied.applied.reduce((n, a) => n + a.users, 0), 1);
    const files = readdirSync(backupDir).filter((f) => f.endsWith(".csv.gz"));
    assert.equal(files.length, 3, "one backup per pool");
    const backup = gunzipSync(readFileSync(path.join(backupDir, files.find((f) => f.includes(row[0]!.pool.toLowerCase()))!))).toString("utf8");
    assert.match(backup, /^# player_ratings \(\d+\)\nuserId,pool,rating,rd,volatility,games,peak,peakAt,seededFrom,seedRating,seedRd,updatedAt\n/);
    assert.ok(backup.includes(`\n${victimUser},${row[0]!.pool},`), "the corrupted row is in the backup as it was");

    const clean = await runRecompute(owner, { pools: ["BULLET", "BLITZ", "RAPID"], apply: false, forceAfterDrain: false }, { edges, scope: scope() });
    for (const r of clean.replays) {
      assert.equal(r.changedGameRows.length + r.changedUsers.length + r.rewriteUsers.length, 0, `${r.pool} clean after --apply`);
    }
  });

  it("refuses while a rated game is live, unless --force-after-drain", async () => {
    // Two fresh members (no games yet, so the pair cap allows a rated game) start a real queue game.
    const fresh: { id: bigint; name: string }[] = [];
    for (const k of ["x", "y"]) {
      const rows = await owner.$queryRaw<{ id: bigint }[]>(Prisma.sql`
        INSERT INTO users ("referenceId", code, "googleId", email, name, "updatedAt")
        VALUES (${`c${RUN}live${k}`.slice(0, 25).padEnd(25, "0")}, ${`rl${RUN}${k}`.slice(0, 20)}, ${`g-p9rc-${RUN}-live-${k}`},
                ${`p9rc-${RUN}-live-${k}@test.invalid`}, ${`rc_live_${k}`}, (now() AT TIME ZONE 'UTC'))
        RETURNING id`);
      fresh.push({ id: rows[0]!.id, name: `rc_live_${k}` });
      members.push(fresh[fresh.length - 1]!);
    }
    const [a, b] = [fresh[0]!, fresh[1]!];
    const startsAt = new Date(Date.now() + 3_000);
    const live = await createMatchedGame(rt, {
      white: { userId: a.id, name: a.name, rating: 1500 },
      black: { userId: b.id, name: b.name, rating: 1500 },
      initialSeconds: 600,
      incrementSeconds: 0,
      startingFen: INITIAL_FEN,
      ratedEligible: true,
      startsAt,
      joinDeadline: new Date(startsAt.getTime() + 20_000),
    });
    assert.equal(live.rated, true);
    try {
      await assert.rejects(runRecompute(owner, { pools: ["RAPID"], apply: false, forceAfterDrain: false }, { edges, scope: scope() }), /a rated game is live/);
      // The CLI's run (no scope) refuses on the same live game.
      await assert.rejects(runRecompute(owner, { pools: ["RAPID"], apply: false, forceAfterDrain: false }, { edges }), /a rated game is live/);
      const forced = await runRecompute(owner, { pools: ["RAPID"], apply: false, forceAfterDrain: true }, { edges, scope: scope() });
      assert.equal(forced.replays[0]!.changedGameRows.length, 0, "a live game is not part of the replay");
    } finally {
      // The no-show path of the socket (both absent): an aborted game never touches ratings.
      assert.equal((await abortGame(rt, { gameId: live.id, abortedBy: "no_show", endedAt: new Date() })).aborted, true);
    }
  });
});

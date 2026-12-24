/**
 * M9 against a real Postgres after `prisma migrate deploy` (phase-09 plan 6.3–6.4, 7.5, 8.2.7, 8.5, 8.6, 12.3 items 1,
 * 12–15, DB side). Real rows: the perf-archive member (seed/perf-archive.ts: 400 real CC0 Lichess games graded by the
 * worker's code) plays matched games against fresh members, and the finishes replay the moves of one of that member's
 * real finished games. The socket's functions run as the socket role (replay_realtime, TEST_REALTIME_DATABASE_URL), so
 * scripts/roles/socket.p9.sql is exercised too. The ratings written are real Glicko-2 updates (P5's glicko2() with the
 * plan's GAME constants; the GAME preset itself is game-core's).
 *
 *   createMatchedGame  exactly one statement (client query log + pg_stat_statements), games + both game_players rows
 *                      with ratingBefore, meta.source/notBefore, phaseEndsAt; a retry with the same ref is idempotent
 *   pair cap           the 4th rated finished game of a pair in 24 h is casual; aborted games do not count
 *   finish + ratings   both player_ratings rows and both game_players rows in the ONE finish statement; a replay changes
 *                      nothing; a bumped `games` makes rated_rows < 2; seed anchors are never overwritten
 *   aborted            ratings untouched
 *   loadLiveGame       a rated game brings both pool rows in the same statement; unrated games none
 * Skipped unless TEST_DATABASE_URL is set (a local Postgres only).
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { Prisma, PrismaClient } from "#generated";
import { glicko2, type GlickoConfig } from "../../game-core/src/rating/glicko2";
import { createPrismaClient } from "../src/client";
import { INITIAL_FEN } from "../src/games";
import {
  abortGame,
  createMatchedGame,
  finishGame,
  loadLiveGame,
  ratedRowsOf,
  type FinishGameInput,
  type FinishRatingSide,
  type FinishRatings,
} from "../src/live";
import { REALTIME_URL, TEST_URL, assertLocalTestUrl, makeUser, settleLiveGames, type TestUser } from "./helpers";
import { settledStatements } from "../src/testing/query-log";

/** Plan 8.6 GAME constants (game-core's presets.ts owns the preset; these are the same numbers). */
const GAME_CFG: GlickoConfig = { tau: 0.75, rdFloor: 45, rdCeil: 350, sigmaMax: 0.1 };
const PERF_EMAIL = "perf-archive@replaychess.local";

interface Stored {
  rating: number;
  rd: number;
  volatility: number;
  games: number;
  peak: number | null;
  peakAt: Date | null;
  seededFrom: string | null;
  seedRating: number | null;
  seedRd: number | null;
  updatedAt: Date;
}

interface RealGame {
  ref: string;
  moves: string;
  plyCount: number;
  fen: string;
  pgn: string | null;
  winner: "w" | "b" | null;
  method: "checkmate" | "resignation" | "timeout";
}

// Needs the perf-archive seed (seed/perf-archive.ts --apply). ci.yml writes it after the whole-repo int run, because
// suites that count their own rows go red with it loaded first; that run sets INT_DEFER_SEEDED=1 and the step after the
// seed runs this file by name (ci.yml "Integration tests that need the perf-archive seed").
const DEFERRED = "INT_DEFER_SEEDED=1: runs after the perf-archive seed (ci.yml)";
describe("M9: matched games, the pair cap and ratings in the finish (Postgres)", { skip: !TEST_URL ? "TEST_DATABASE_URL not set" : process.env.INT_DEFER_SEEDED === "1" ? DEFERRED : false }, () => {
  let db: PrismaClient;
  /** The socket's client (role replay_realtime when TEST_REALTIME_DATABASE_URL is set). */
  let rt: PrismaClient;
  /** The socket's role with a statement log: every statement this client sends is counted. */
  let counted: PrismaClient;
  let statements: string[] = [];
  let perf: TestUser;
  let real: RealGame;

  before(async () => {
    assertLocalTestUrl(TEST_URL!);
    assertLocalTestUrl(REALTIME_URL!);
    db = createPrismaClient({ datasourceUrl: TEST_URL });
    rt = createPrismaClient({ datasourceUrl: REALTIME_URL });
    counted = new PrismaClient({ datasourceUrl: REALTIME_URL, log: [{ emit: "event", level: "query" }] });
    (counted as unknown as { $on(e: "query", cb: (q: { query: string }) => void): void }).$on("query", (q) => statements.push(q.query));
    const users = await db.$queryRaw<{ id: bigint; ref: string; name: string; games: number }[]>(Prisma.sql`
      SELECT u.id, u."referenceId" AS ref, u.name, (SELECT count(*)::int FROM game_players gp WHERE gp."userId" = u.id) AS games
        FROM users u WHERE u.email = ${PERF_EMAIL}`);
    assert.ok(users[0], "the perf-archive member exists (seed/perf-archive.ts --apply; build/phase9/bin/db-setup.sh)");
    assert.ok(users[0].games >= 100, `the perf-archive member has a real archive (${users[0].games} games)`);
    perf = { id: users[0].id, ref: users[0].ref, name: users[0].name };
    // One of the member's real finished games from the initial position (decisive, ended on the board or by resignation).
    const games = await db.$queryRaw<(Omit<RealGame, "winner" | "method"> & { outcome: string; endMethod: string })[]>(Prisma.sql`
      SELECT g."referenceId" AS ref, g.moves, g."plyCount", g.fen, g.pgn, g.outcome::text AS outcome, g."endMethod"::text AS "endMethod"
        FROM games g JOIN game_players gp ON gp."gameId" = g.id
       WHERE gp."userId" = ${perf.id} AND g.status = 'COMPLETED' AND g."startingFen" = ${INITIAL_FEN}
         AND g."plyCount" BETWEEN 30 AND 120 AND g.outcome IN ('WHITE', 'BLACK') AND g."endMethod" IN ('CHECKMATE', 'RESIGNATION')
       ORDER BY g."plyCount" DESC, g.id LIMIT 1`);
    const g = games[0];
    assert.ok(g, "a real decisive game in the perf archive");
    real = {
      ref: g.ref,
      moves: g.moves,
      plyCount: g.plyCount,
      fen: g.fen,
      pgn: g.pgn,
      winner: g.outcome === "WHITE" ? "w" : "b",
      method: g.endMethod === "CHECKMATE" ? "checkmate" : "resignation",
    };
    assert.equal(real.moves.split(" ").length, real.plyCount);
  });

  after(async () => {
    await db.$disconnect();
    await rt.$disconnect();
    await counted.$disconnect();
  });

  // ── helpers ────────────────────────────────────────────────────────────────────────────────────────────────────
  const startsSoon = () => {
    const startsAt = new Date(Math.floor(Date.now() / 1000) * 1000 + 3000);
    return { startsAt, joinDeadline: new Date(startsAt.getTime() + 15_000) };
  };

  async function matched(white: TestUser, black: TestUser, opts: { ref?: string; w?: number; b?: number; tc?: [number, number]; eligible?: boolean } = {}) {
    const [initialSeconds, incrementSeconds] = opts.tc ?? [300, 3];
    // A member is never in two live games (FIX-3): earlier games of these members end first (unless this is a retry).
    if (!opts.ref) await settleLiveGames(db, [white.id, black.id]);
    return createMatchedGame(rt, {
      ...(opts.ref ? { ref: opts.ref } : {}),
      white: { userId: white.id, name: white.name, rating: opts.w ?? 1350 },
      black: { userId: black.id, name: black.name, rating: opts.b ?? 1300 },
      initialSeconds,
      incrementSeconds,
      startingFen: INITIAL_FEN,
      ratedEligible: opts.eligible ?? true,
      ...startsSoon(),
    });
  }

  async function storedRating(userId: bigint, pool = "BLITZ"): Promise<Stored | null> {
    const rows = await db.$queryRaw<Stored[]>(Prisma.sql`
      SELECT rating, rd, volatility, games, peak, "peakAt", "seededFrom", "seedRating", "seedRd", "updatedAt"
        FROM player_ratings WHERE "userId" = ${userId} AND pool = ${pool}::"TimeClass"`);
    return rows[0] ?? null;
  }

  async function players(gameId: bigint) {
    return db.$queryRaw<
      { userId: bigint; color: string; rated: boolean; result: string | null; ratingBefore: number | null; ratingAfter: number | null; ratingDelta: number | null; opponentUserId: bigint | null; opponentName: string; opponentRating: number | null; mode: string; timeClass: string }[]
    >(Prisma.sql`
      SELECT "userId", color, rated, result::text AS result, "ratingBefore", "ratingAfter", "ratingDelta", "opponentUserId",
             "opponentName", "opponentRating", mode::text AS mode, "timeClass"::text AS "timeClass"
        FROM game_players WHERE "gameId" = ${gameId} ORDER BY color DESC`);
  }

  /** The socket's computation for one rated game (plan 8.6): both from the other's pre-game values. */
  function rate(
    pre: { w: { rating: number; rd: number; vol: number; games: number; peak: number | null }; b: { rating: number; rd: number; vol: number; games: number; peak: number | null } },
    winner: "w" | "b" | null,
    ids: { w: bigint; b: bigint },
    endedAt: Date,
    seed: Partial<Record<"w" | "b", Pick<FinishRatingSide, "seededFrom" | "seedRating" | "seedRd">>> = {},
  ): FinishRatings {
    const score = (c: "w" | "b") => (winner === null ? 0.5 : winner === c ? 1 : 0);
    const side = (c: "w" | "b"): FinishRatingSide => {
      const me = pre[c];
      const opp = pre[c === "w" ? "b" : "w"];
      const next = glicko2({ r: me.rating, rd: me.rd, vol: me.vol }, [{ r: opp.rating, rd: opp.rd, s: score(c) }], GAME_CFG);
      const r = Math.min(3200, Math.max(100, next.r));
      const after = Math.round(r);
      const peak = Math.max(me.peak ?? 0, after);
      return {
        userId: ids[c],
        rating: r,
        rd: next.rd,
        volatility: next.vol,
        games: me.games + 1,
        peak,
        peakAt: peak > (me.peak ?? 0) ? endedAt : null,
        seededFrom: seed[c]?.seededFrom ?? null,
        seedRating: seed[c]?.seedRating ?? null,
        seedRd: seed[c]?.seedRd ?? null,
        ratingAfter: after,
        ratingDelta: after - Math.round(me.rating),
      };
    };
    return { pool: "BLITZ", w: side("w"), b: side("b") };
  }

  const finishInput = (gameId: bigint, endedAt: Date, ratings: FinishRatings | null): FinishGameInput => ({
    gameId,
    moves: real.moves,
    clocksMs: [],
    plyCount: real.plyCount,
    fen: real.fen,
    whiteTimeMs: 120_000,
    blackTimeMs: 95_000,
    method: real.method,
    winner: real.winner,
    pgn: real.pgn,
    endedAt,
    ratings,
  });

  async function statCalls(like: string): Promise<number> {
    const rows = await db.$queryRaw<{ n: number }[]>(Prisma.sql`
      SELECT COALESCE(sum(calls), 0)::int AS n FROM pg_stat_statements
       WHERE dbid = (SELECT oid FROM pg_database WHERE datname = current_database()) AND query LIKE ${like}`);
    return rows[0]!.n;
  }

  // ── schema ─────────────────────────────────────────────────────────────────────────────────────────────────────
  it("every plan 6.4 index exists after migrate deploy, with the planned predicates and storage settings", async () => {
    const want = [
      "challenges_code_key",
      "challenges_creatorId_status_idx",
      "challenges_gameId_key",
      "challenges_open_idx",
      "player_ratings_pkey",
      "user_settings_pkey",
      "user_settings_reminder_idx",
      "games_open_idx",
      "game_players_h2h_idx",
      "game_players_userId_endedAt_gameId_idx",
      "shares_code_key",
      "shares_owner_created_idx",
    ];
    const rows = await db.$queryRaw<{ indexname: string; indexdef: string }[]>(Prisma.sql`
      SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = current_schema() AND indexname = ANY(${want}::text[])`);
    const got = new Map(rows.map((r) => [r.indexname, r.indexdef]));
    assert.deepEqual([...got.keys()].sort(), [...want].sort());
    assert.match(got.get("game_players_h2h_idx")!, /\("userId", "opponentUserId", "endedAt" DESC\) WHERE \("opponentUserId" IS NOT NULL\)/);
    assert.match(got.get("challenges_open_idx")!, /WHERE \(status = 'OPEN'::"ChallengeStatus"\)/);
    assert.match(got.get("shares_owner_created_idx")!, /\("ownerId", "createdAt" DESC\) WHERE \("ownerId" IS NOT NULL\)/);
    const opts = await db.$queryRaw<{ relname: string; reloptions: string[] }[]>(Prisma.sql`
      SELECT relname, reloptions FROM pg_class WHERE relname IN ('player_ratings', 'user_settings') ORDER BY relname`);
    assert.deepEqual(opts.map((o) => [o.relname, o.reloptions]), [["player_ratings", ["fillfactor=90"]], ["user_settings", ["fillfactor=80"]]]);
  });

  it("the pair-cap query is served by game_players_h2h_idx", async () => {
    const plan = await db.$queryRaw<{ "QUERY PLAN": string }[]>(Prisma.sql`
      EXPLAIN SELECT count(*) FROM game_players WHERE "userId" = ${perf.id} AND "opponentUserId" = ${perf.id + 1n} AND rated
         AND result IN ('WIN', 'LOSS', 'DRAW') AND "endedAt" > (now() AT TIME ZONE 'UTC') - interval '24 hours'`);
    assert.match(plan.map((p) => p["QUERY PLAN"]).join("\n"), /game_players_h2h_idx/);
  });

  // ── createMatchedGame ──────────────────────────────────────────────────────────────────────────────────────────
  it("createMatchedGame: ONE statement writes the ONLINE game and both game_players rows with ratingBefore; retry idempotent", async () => {
    const opp = await makeUser(db, "m9opp");
    await settleLiveGames(db, [perf.id, opp.id]);
    const before = await statCalls("%WITH lk AS%cap AS%INSERT INTO games%");
    statements = [];
    const window = startsSoon();
    const created = await createMatchedGame(counted, {
      white: { userId: perf.id, name: perf.name, rating: 1349.6 },
      black: { userId: opp.id, name: opp.name, rating: 1301 },
      initialSeconds: 300,
      incrementSeconds: 3,
      startingFen: INITIAL_FEN,
      ratedEligible: true,
      ...window,
    });
    assert.equal((await settledStatements(() => statements, 1)).length, 1, `one statement from the socket's client, got ${statements.length}`);
    assert.equal((await statCalls("%WITH lk AS%cap AS%INSERT INTO games%")) - before, 1, "pg_stat_statements: one call");
    assert.equal(created.created, true);
    assert.equal(created.rated, true);
    assert.equal(created.players, 2);

    const g = (await db.$queryRaw<Record<string, unknown>[]>(Prisma.sql`
      SELECT mode::text AS mode, rated, "timeClass"::text AS "timeClass", status::text AS status, phase::text AS phase,
             "phaseEndsAt", "whitePlayerId", "blackPlayerId", "creatorId", "opponentId", "whiteName", "blackName",
             "whiteRating", "blackRating", "studySeconds", "startPly", "whiteTimeMs", "blackTimeMs", "creatorTimeRemaining",
             meta, source::text AS source, "startedAt", "updatedAt",
             extract(epoch FROM ("expiresAt" - (now() AT TIME ZONE 'UTC')))::int AS "expiresInSec",
             extract(epoch FROM ((now() AT TIME ZONE 'UTC') - "createdAt"))::int AS "createdAgoSec"
        FROM games WHERE id = ${created.id}`))[0]!;
    assert.deepEqual(
      [g.mode, g.rated, g.timeClass, g.status, g.phase, g.source],
      ["ONLINE", true, "BLITZ", "IN_PROGRESS", "WAITING", "REPLAY"],
    );
    assert.equal((g.phaseEndsAt as Date).toISOString(), window.joinDeadline.toISOString(), "phaseEndsAt = the join deadline (UTC)");
    assert.deepEqual([g.whitePlayerId, g.blackPlayerId, g.creatorId, g.opponentId], [perf.id, opp.id, perf.id, opp.id]);
    assert.deepEqual([g.whiteName, g.blackName, g.whiteRating, g.blackRating], [perf.name, opp.name, 1350, 1301]);
    assert.deepEqual([g.studySeconds, g.startPly, g.whiteTimeMs, g.blackTimeMs, g.creatorTimeRemaining], [0, 0, 300_000, 300_000, 300]);
    assert.ok(Math.abs((g.expiresInSec as number) - 86_400) < 60, "expiresAt = now + 24 h");
    assert.ok(Math.abs(g.createdAgoSec as number) < 60, "createdAt in UTC");
    const meta = g.meta as Record<string, unknown>;
    assert.equal(meta.source, "queue");
    assert.equal(meta.notBefore, window.startsAt.getTime());
    assert.ok(g.updatedAt instanceof Date);

    const gp = await players(created.id);
    assert.equal(gp.length, 2);
    assert.deepEqual(
      gp.map((p) => [p.color, p.userId, p.opponentUserId, p.opponentName, p.opponentRating, p.ratingBefore, p.rated, p.mode, p.timeClass, p.result]),
      [
        ["w", perf.id, opp.id, opp.name, 1301, 1350, true, "ONLINE", "BLITZ", null],
        ["b", opp.id, perf.id, perf.name, 1350, 1301, true, "ONLINE", "BLITZ", null],
      ],
    );

    // A retry with the same ref (the response was lost): no second game, no extra rows.
    const again = await createMatchedGame(rt, {
      ref: await refOf(created.id),
      white: { userId: perf.id, name: perf.name, rating: 1349.6 },
      black: { userId: opp.id, name: opp.name, rating: 1301 },
      initialSeconds: 300,
      incrementSeconds: 3,
      startingFen: INITIAL_FEN,
      ratedEligible: true,
      ...window,
    });
    assert.deepEqual([again.id, again.created, again.rated, again.players], [created.id, false, true, 0]);
    assert.equal((await players(created.id)).length, 2);
  });

  async function refOf(id: bigint): Promise<string> {
    const rows = await db.$queryRaw<{ ref: string }[]>(Prisma.sql`SELECT "referenceId" AS ref FROM games WHERE id = ${id}`);
    return rows[0]!.ref;
  }

  it("createMatchedGame: not eligible → casual; CLASSICAL presets store CLASSICAL; a ref of another mode is refused", async () => {
    const a = await makeUser(db, "m9a");
    const casual = await matched(perf, a, { eligible: false });
    assert.equal(casual.rated, false);
    assert.deepEqual((await players(casual.id)).map((p) => p.rated), [false, false]);
    const classical = await matched(a, perf, { tc: [1800, 0] });
    const tc = await db.$queryRaw<{ tc: string }[]>(Prisma.sql`SELECT "timeClass"::text AS tc FROM games WHERE id = ${classical.id}`);
    assert.equal(tc[0]!.tc, "CLASSICAL");
    await assert.rejects(matched(perf, a, { ref: real.ref }), /BOT game/);
  });

  // ── pair cap ───────────────────────────────────────────────────────────────────────────────────────────────────
  it("pair cap: aborted games do not count; the 4th rated finished game of a pair in 24 h is casual (both colour orders)", async () => {
    const x = await makeUser(db, "m9capx");
    const y = await makeUser(db, "m9capy");
    for (let i = 0; i < 3; i++) {
      const g = await matched(x, y);
      assert.equal(g.rated, true);
      const ab = await abortGame(rt, { gameId: g.id, abortedBy: "no_show", endedAt: new Date() });
      assert.equal(ab.aborted, true);
    }
    let pre = { w: { rating: 1500, rd: 350, vol: 0.06, games: 0, peak: null as number | null }, b: { rating: 1500, rd: 350, vol: 0.06, games: 0, peak: null as number | null } };
    for (let i = 0; i < 3; i++) {
      const [w, b] = i % 2 === 0 ? [x, y] : [y, x];
      const g = await matched(w, b);
      assert.equal(g.rated, true, `game ${i + 1} of the pair is rated (aborts do not count)`);
      const endedAt = new Date();
      const wPre = (await storedRating(w.id)) ?? { rating: 1500, rd: 350, volatility: 0.06, games: 0, peak: null };
      const bPre = (await storedRating(b.id)) ?? { rating: 1500, rd: 350, volatility: 0.06, games: 0, peak: null };
      pre = {
        w: { rating: wPre.rating, rd: wPre.rd, vol: wPre.volatility, games: wPre.games, peak: wPre.peak },
        b: { rating: bPre.rating, rd: bPre.rd, vol: bPre.volatility, games: bPre.games, peak: bPre.peak },
      };
      const out = await finishGame(rt, finishInput(g.id, endedAt, rate(pre, real.winner, { w: w.id, b: b.id }, endedAt)));
      assert.equal(out.finished, true);
      assert.equal(ratedRowsOf(out), 2);
    }
    for (const [w, b] of [[x, y], [y, x]] as const) {
      const fourth = await matched(w, b);
      assert.equal(fourth.rated, false, "the 4th game of the pair is casual");
      assert.deepEqual((await players(fourth.id)).map((p) => p.rated), [false, false]);
    }
    // A different pair is unaffected.
    const z = await makeUser(db, "m9capz");
    assert.equal((await matched(x, z)).rated, true);
  });

  // ── finish with ratings ────────────────────────────────────────────────────────────────────────────────────────
  it("finish: both player_ratings rows and both game_players rows in ONE statement; a replay changes nothing", async () => {
    const opp = await makeUser(db, "m9fin");
    // The opponent starts from a Chess.com seed row (games = 0); the perf member's row may exist from an earlier run.
    await db.$executeRaw(Prisma.sql`
      INSERT INTO player_ratings ("userId", pool, rating, rd, volatility, games, "seededFrom", "seedRating", "seedRd", "updatedAt")
      VALUES (${opp.id}, 'BLITZ', 1184, 200, 0.06, 0, 'chesscom', 1184, 200, (now() AT TIME ZONE 'UTC'))`);
    const perfPre = await storedRating(perf.id);
    const oppPre = (await storedRating(opp.id))!;
    const g = await matched(perf, opp, { w: Math.round(perfPre?.rating ?? 1500), b: 1184 });
    const endedAt = new Date(Math.floor(Date.now() / 1000) * 1000 + 123);
    const ratings = rate(
      {
        w: { rating: perfPre?.rating ?? 1500, rd: perfPre?.rd ?? 350, vol: perfPre?.volatility ?? 0.06, games: perfPre?.games ?? 0, peak: perfPre?.peak ?? null },
        b: { rating: oppPre.rating, rd: oppPre.rd, vol: oppPre.volatility, games: 0, peak: null },
      },
      real.winner,
      { w: perf.id, b: opp.id },
      endedAt,
    );
    const finishCallsBefore = await statCalls("%pr AS (%INSERT INTO player_ratings%");
    statements = [];
    const out = await finishGame(counted, finishInput(g.id, endedAt, ratings));
    assert.equal((await settledStatements(() => statements, 1)).length, 1, "the finish (with P3's job and P9's ratings) is one statement");
    assert.equal((await statCalls("%pr AS (%INSERT INTO player_ratings%")) - finishCallsBefore, 1);
    assert.equal(out.finished, true);
    assert.equal(out.players, 2);
    assert.equal(ratedRowsOf(out), 2);

    const w = (await storedRating(perf.id))!;
    const b = (await storedRating(opp.id))!;
    for (const [row, want] of [[w, ratings.w], [b, ratings.b]] as const) {
      assert.ok(Math.abs(row.rating - want.rating) < 0.01, `rating ${row.rating} ≈ ${want.rating}`);
      assert.ok(Math.abs(row.rd - want.rd) < 0.01);
      assert.ok(Math.abs(row.volatility - want.volatility) < 1e-6);
      assert.equal(row.games, want.games);
      assert.equal(row.updatedAt.toISOString(), endedAt.toISOString(), "updatedAt = endedAt, stored as UTC");
    }
    // The winner's peak rises; the seed anchor of the opponent's row is kept.
    assert.deepEqual([b.seededFrom, b.seedRating, b.seedRd], ["chesscom", 1184, 200]);
    assert.equal(b.games, 1);
    const gp = await players(g.id);
    assert.deepEqual(
      gp.map((p) => [p.color, p.ratingAfter, p.ratingDelta, p.result]),
      [
        ["w", ratings.w.ratingAfter, ratings.w.ratingDelta, real.winner === "w" ? "WIN" : "LOSS"],
        ["b", ratings.b.ratingAfter, ratings.b.ratingDelta, real.winner === "b" ? "WIN" : "LOSS"],
      ],
    );
    assert.ok(ratings.w.ratingDelta !== 0 && Math.sign(ratings.w.ratingDelta) === -Math.sign(ratings.b.ratingDelta));

    // A replayed finish (lost response): nothing applied twice.
    const replay = await finishGame(rt, finishInput(g.id, new Date(endedAt.getTime() + 5000), ratings));
    assert.equal(replay.finished, false);
    assert.equal(replay.conflict, false);
    assert.equal(ratedRowsOf(replay), 0);
    assert.deepEqual(await storedRating(perf.id), w);
    assert.deepEqual(await storedRating(opp.id), b);
    assert.deepEqual(await players(g.id), gp);
  });

  it("finish: a player with no row gets one (insert path, anchors from the input); peak/peakAt follow the rise", async () => {
    const p = await makeUser(db, "m9new1");
    const q = await makeUser(db, "m9new2");
    const g = await matched(p, q, { w: 1500, b: 1500 });
    const endedAt = new Date();
    const fresh = { rating: 1500, rd: 350, vol: 0.06, games: 0, peak: null };
    const ratings = rate({ w: fresh, b: fresh }, "w", { w: p.id, b: q.id }, endedAt, {
      w: { seededFrom: null, seedRating: null, seedRd: null },
      b: { seededFrom: "self", seedRating: 1400, seedRd: 300 },
    });
    const out = await finishGame(rt, { ...finishInput(g.id, endedAt, ratings), winner: "w", method: "resignation" });
    assert.equal(ratedRowsOf(out), 2);
    const pw = (await storedRating(p.id))!;
    const pb = (await storedRating(q.id))!;
    assert.equal(pw.games, 1);
    assert.equal(pw.peak, ratings.w.ratingAfter);
    assert.equal(pw.peakAt?.toISOString(), endedAt.toISOString());
    assert.ok(pw.rating > 1500 && pb.rating < 1500);
    assert.deepEqual([pb.seededFrom, pb.seedRating, pb.seedRd], ["self", 1400, 300]);
    assert.equal(pb.peak, ratings.b.ratingAfter, "a first row's peak is round(r′) (plan 8.6 step 10), even after a loss");
  });

  it("finish: a concurrent change (games bumped between creation and finish) → rated_rows = 1; that row is untouched", async () => {
    const p = await makeUser(db, "m9guard1");
    const q = await makeUser(db, "m9guard2");
    for (const u of [p, q]) {
      await db.$executeRaw(Prisma.sql`
        INSERT INTO player_ratings ("userId", pool, rating, rd, volatility, games, "updatedAt")
        VALUES (${u.id}, 'BLITZ', 1420, 90, 0.06, 12, (now() AT TIME ZONE 'UTC'))`);
    }
    const g = await matched(p, q, { w: 1420, b: 1420 });
    const pre = { rating: 1420, rd: 90, vol: 0.06, games: 12, peak: null };
    const endedAt = new Date();
    const ratings = rate({ w: pre, b: pre }, "b", { w: p.id, b: q.id }, endedAt);
    // Another writer moved q's row on (the never-path the guard exists for).
    await db.$executeRaw(Prisma.sql`UPDATE player_ratings SET games = games + 1, rating = 1433 WHERE "userId" = ${q.id} AND pool = 'BLITZ'`);
    const out = await finishGame(rt, { ...finishInput(g.id, endedAt, ratings), winner: "b", method: "resignation" });
    assert.equal(out.finished, true);
    assert.equal(ratedRowsOf(out), 1, "the guard rejected the stale row: the socket runs repairRatings");
    assert.equal((await storedRating(p.id))!.games, 13);
    const stale = (await storedRating(q.id))!;
    assert.deepEqual([stale.games, stale.rating], [13, 1433], "the concurrently changed row is left for the repair");
  });

  it("finish without ratings (unrated game) writes no rating; an aborted rated game leaves ratings untouched", async () => {
    const p = await makeUser(db, "m9ab1");
    const q = await makeUser(db, "m9ab2");
    await db.$executeRaw(Prisma.sql`
      INSERT INTO player_ratings ("userId", pool, rating, rd, volatility, games, "updatedAt")
      VALUES (${p.id}, 'BLITZ', 1210, 70, 0.06, 20, (now() AT TIME ZONE 'UTC'))`);
    const before = await storedRating(p.id);
    const aborted = await matched(p, q, { w: 1210, b: 1500 });
    const ab = await abortGame(rt, { gameId: aborted.id, abortedBy: "no_show", endedAt: new Date() });
    assert.equal(ab.aborted, true);
    assert.deepEqual(await storedRating(p.id), before);
    assert.equal(await storedRating(q.id), null);
    const abRows = await players(aborted.id);
    assert.deepEqual(abRows.map((r) => [r.result, r.ratingAfter, r.ratingDelta]), [["ABORTED", null, null], ["ABORTED", null, null]]);
    const meta = await db.$queryRaw<{ m: Record<string, unknown> }[]>(Prisma.sql`SELECT meta AS m FROM games WHERE id = ${aborted.id}`);
    assert.equal(meta[0]!.m.abortedBy, "no_show");

    const casual = await matched(p, q, { eligible: false });
    const out = await finishGame(rt, finishInput(casual.id, new Date(), null));
    assert.equal(out.finished, true);
    assert.equal(ratedRowsOf(out), null, "no rating fragment in an unrated finish");
    assert.deepEqual(await storedRating(p.id), before);
    assert.deepEqual((await players(casual.id)).map((r) => [r.ratingAfter, r.ratingDelta]), [[null, null], [null, null]]);
    // Ratings passed for an unrated game are refused by the statement's own guard (x.rated), not applied.
    const casual2 = await matched(q, p, { eligible: false });
    const now = new Date();
    const forced = await finishGame(rt, finishInput(casual2.id, now, rate({ w: { rating: 1500, rd: 350, vol: 0.06, games: 0, peak: null }, b: { rating: 1210, rd: 70, vol: 0.06, games: 20, peak: null } }, real.winner, { w: q.id, b: p.id }, now)));
    assert.equal(ratedRowsOf(forced), 0);
    assert.deepEqual(await storedRating(p.id), before);
    assert.deepEqual((await players(casual2.id)).map((r) => [r.ratingAfter, r.ratingDelta]), [[null, null], [null, null]]);
  });

  // ── loadLiveGame ───────────────────────────────────────────────────────────────────────────────────────────────
  it("loadLiveGame: a rated game brings both pool rows in the same statement; unrated games carry none", async () => {
    const p = await makeUser(db, "m9load1");
    const q = await makeUser(db, "m9load2");
    await db.$executeRaw(Prisma.sql`
      INSERT INTO player_ratings ("userId", pool, rating, rd, volatility, games, peak, "peakAt", "seededFrom", "seedRating", "seedRd", "updatedAt")
      VALUES (${p.id}, 'BLITZ', 1184.5, 62, 0.059, 42, 1231, '2026-11-01 10:00:00', 'chesscom', 1100, 200, '2026-11-17 20:15:00.123'),
             (${p.id}, 'RAPID', 1231, 80, 0.06, 12, 1240, NULL, 'chesscom', 1200, 200, '2026-11-16 08:00:00'),
             (${q.id}, 'RAPID', 1302, 100, 0.06, 3, NULL, NULL, NULL, NULL, NULL, '2026-11-15 08:00:00')`);
    const blitz = await matched(p, q, { w: 1185, b: 1500 });
    statements = [];
    const rec = await loadLiveGame(counted, await refOf(blitz.id));
    assert.equal((await settledStatements(() => statements, 1)).length, 1);
    assert.ok(rec?.ratings);
    assert.equal(rec.ratings.pool, "BLITZ");
    assert.deepEqual(rec.ratings.w, {
      rating: 1184.5, rd: 62, volatility: rec.ratings.w!.volatility, games: 42, peak: 1231,
      peakAt: new Date("2026-11-01T10:00:00.000Z"), seededFrom: "chesscom", seedRating: 1100, seedRd: 200,
      updatedAt: new Date("2026-11-17T20:15:00.123Z"),
    });
    assert.ok(Math.abs(rec.ratings.w!.volatility - 0.059) < 1e-6);
    assert.equal(rec.ratings.b, null, "q has no BLITZ row: the socket rates from the effective value it holds");
    // 30+0 is stored CLASSICAL and rated in RAPID (plan 8.1).
    const classical = await matched(q, p, { tc: [1800, 0] });
    const crec = await loadLiveGame(rt, await refOf(classical.id));
    assert.equal(crec?.ratings?.pool, "RAPID");
    assert.equal(crec?.ratings?.w?.rating, 1302);
    assert.equal(crec?.ratings?.b?.games, 12);
    const unrated = await matched(p, q, { eligible: false });
    assert.equal((await loadLiveGame(rt, await refOf(unrated.id)))?.ratings, null);
    // A real archive game (BOT, unrated) loads as before.
    const archive = await loadLiveGame(rt, real.ref);
    assert.equal(archive?.ratings, null);
    assert.equal(archive?.mode, "BOT");
  });
});

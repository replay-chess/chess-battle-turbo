/**
 * The arena scoring clause of the finish statement (phase-12 plan §8.1, §12.1; finish.fragments.p12.ts) against the
 * reference function `scoreResult()` (DOM/tournaments/scoring.ts), on a real Postgres with every migration and the
 * socket role's grants (scripts/roles/socket.p12.sql): the finish runs as `replay_realtime` when
 * TEST_REALTIME_DATABASE_URL is set, exactly as the socket sends it. Games are created by P2's `createLiveGame` (as the
 * web's INT-10 does) and finished by `finishGame` (as the socket's outbox does).
 *
 *   equivalence      1,000 random results over 10 arenas (two with non-default scoring: no fire, earlyDrawPly 10)
 *                    through the real statement and through `applyResult()`/`scoreResult()`: identical per-game points
 *                    and fire bonus (game_players."tournamentPoints"/"tournamentFire"), and after every game identical
 *                    participant totals (score, streak, fire, w/d/l, gamesPlayed, colour counts, last opponent, the
 *                    legacy points), plus standingsVersion + 1 per scored finish
 *   retry            a replayed finish (`finished: false`) scores nothing: rows, version and points unchanged
 *   not scorable     a CANCELLED engine arena and a finalized one score nothing (tournamentPoints NULL, standings 0)
 *   concurrency      two finishes of one arena at once get versions N+1 and N+2 and both are scored exactly
 *   finalize race    a finalize (INT-11b's guarded UPDATE) racing a finish: the game is scored or not, never half
 *                    (version, participant rows and game_players agree), in both orders and when both start at once
 *
 * Skipped unless TEST_DATABASE_URL is set; a local Postgres only (it writes and deletes the rows it creates).
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { Prisma, PrismaClient } from "#generated";
import { INITIAL_FEN, createLiveGame } from "../../src/games";
import { finishGame, tournamentScoreOf, type FinishGameInput } from "../../src/live";
// The reference function is pure (no imports, no I/O); @repo/domain depends on @repo/db, so the test reads the file by
// path instead of adding a dependency cycle.
import {
  DEFAULT_SCORING,
  EMPTY_TOTALS,
  applyResult,
  type Outcome,
  type ScoringRules,
  type Totals,
} from "../../../domain/src/tournaments/scoring";
import { REALTIME_URL, TEST_URL, assertLocalTestUrl, makeUser, run, settleLiveGames, type TestUser } from "../helpers";

const SKIP = TEST_URL ? false : "TEST_DATABASE_URL not set";

/** Deterministic PRNG (mulberry32), so a failure replays. */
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

interface Arena {
  id: bigint;
  slug: string;
  scoring: ScoringRules;
  players: TestUser[];
}

interface ParticipantRow {
  userId: bigint;
  score: number;
  streak: number;
  fire: boolean;
  wins: number;
  draws: number;
  losses: number;
  gamesPlayed: number;
  whiteCount: number;
  blackCount: number;
  lastOpponentId: bigint | null;
  points: string;
}

/** The oracle's per-player state: the domain Totals plus what the clause also tracks. */
interface Expected {
  totals: Totals;
  whiteCount: number;
  blackCount: number;
  lastOpponentId: bigint | null;
  legacyHalfPoints: number;
}

describe("P12 arena scoring clause vs scoreResult() (Postgres)", { skip: SKIP }, () => {
  let db: PrismaClient;
  let rt: PrismaClient;
  let rt2: PrismaClient;
  const made = { users: [] as bigint[], tournaments: [] as bigint[], games: [] as bigint[] };
  let seq = 0;

  async function user(label: string): Promise<TestUser> {
    const u = await makeUser(db, label);
    made.users.push(u.id);
    return u;
  }

  async function arena(label: string, players: TestUser[], opts: { scoring?: ScoringRules; status?: string; finalized?: boolean } = {}): Promise<Arena> {
    seq++;
    const slug = `score-${label}-${run}-${seq}`.toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 80);
    const scoring = opts.scoring ?? DEFAULT_SCORING;
    const status = opts.status ?? "ACTIVE";
    const rows = await db.$queryRaw<{ id: bigint }[]>(Prisma.sql`
      INSERT INTO tournaments ("referenceId", name, mode, status, slug, "initialTimeSeconds", "incrementSeconds",
                               "durationMinutes", "scheduledStartAt", "lobbyOpensAt", "startedAt", "endsAt", "lateJoinUntil",
                               scoring, "createdByUserId", "finalizedAt", "completedAt", "updatedAt")
      VALUES (${`ts${run}${seq}`.slice(0, 30)}, ${`Score arena ${label} ${seq}`}, 'FREE', ${status}::"TournamentStatus", ${slug},
              180, 2, 60, now() - interval '5 minutes', now() - interval '65 minutes', now() - interval '5 minutes',
              now() + interval '55 minutes', now() + interval '45 minutes', ${JSON.stringify(scoring)}::jsonb, ${players[0]!.id},
              ${opts.finalized ? new Date() : null}::timestamp(3), ${opts.finalized ? new Date() : null}::timestamp(3), now())
      RETURNING id`);
    const id = rows[0]!.id;
    made.tournaments.push(id);
    let order = 0;
    for (const p of players) {
      order++;
      await db.$executeRaw(Prisma.sql`
        INSERT INTO tournament_participants ("referenceId", "tournamentId", "userId", "joinOrder", "ratingAtJoin", "updatedAt")
        VALUES (${`tp${p.ref}${seq}`.slice(0, 30)}, ${id}, ${p.id}, ${order}, 1500, now())`);
    }
    await db.$executeRaw(Prisma.sql`UPDATE tournaments SET "participantCount" = ${players.length}, "joinSeq" = ${players.length} WHERE id = ${id}`);
    return { id, slug, scoring, players };
  }

  async function game(a: Arena, white: TestUser, black: TestUser): Promise<bigint> {
    const g = await createLiveGame(db, {
      mode: "TOURNAMENT",
      creatorId: white.id,
      white: { userId: white.id, name: white.name, rating: 1500 },
      black: { userId: black.id, name: black.name, rating: 1500 },
      startingFen: INITIAL_FEN,
      initialTimeSeconds: 180,
      incrementSeconds: 2,
      tournamentId: a.id,
      status: "IN_PROGRESS",
      phase: "PLAYING",
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    made.games.push(g.id);
    return g.id;
  }

  function finishInput(gameId: bigint, outcome: Outcome, plyCount: number): FinishGameInput {
    const moves = Array.from({ length: plyCount }, (_, i) => (i % 4 === 0 ? "g1f3" : i % 4 === 1 ? "g8f6" : i % 4 === 2 ? "f3g1" : "f6g8")).join(" ");
    return {
      gameId,
      moves,
      clocksMs: Array.from({ length: plyCount }, () => 1_000),
      plyCount,
      fen: INITIAL_FEN,
      whiteTimeMs: 100_000,
      blackTimeMs: 100_000,
      method: outcome === "draw" ? "agreement" : "resignation",
      winner: outcome === "draw" ? null : outcome === "win" ? "w" : "b",
      pgn: null,
      endedAt: new Date(),
    };
  }

  async function participants(tournamentId: bigint): Promise<Map<bigint, ParticipantRow>> {
    const rows = await db.$queryRaw<ParticipantRow[]>(Prisma.sql`
      SELECT "userId", score, streak, fire, wins, draws, losses, "gamesPlayed", "whiteCount", "blackCount", "lastOpponentId",
             points::text AS points
        FROM tournament_participants WHERE "tournamentId" = ${tournamentId}`);
    return new Map(rows.map((r) => [r.userId, r]));
  }

  async function version(tournamentId: bigint): Promise<number> {
    const rows = await db.$queryRaw<{ v: number }[]>(Prisma.sql`SELECT "standingsVersion" AS v FROM tournaments WHERE id = ${tournamentId}`);
    return rows[0]!.v;
  }

  async function sides(gameId: bigint): Promise<{ color: string; pts: number | null; fire: boolean }[]> {
    return db.$queryRaw(Prisma.sql`
      SELECT color, "tournamentPoints" AS pts, "tournamentFire" AS fire FROM game_players WHERE "gameId" = ${gameId} ORDER BY color DESC`);
  }

  function assertRow(actual: ParticipantRow | undefined, e: Expected, label: string): void {
    assert.ok(actual, `${label}: participant row`);
    const t = e.totals;
    assert.deepEqual(
      {
        score: actual.score,
        streak: actual.streak,
        fire: actual.fire,
        w: actual.wins,
        d: actual.draws,
        l: actual.losses,
        games: actual.gamesPlayed,
        whiteCount: actual.whiteCount,
        blackCount: actual.blackCount,
        lastOpponentId: actual.lastOpponentId,
        points: Number(actual.points),
      },
      {
        score: t.score,
        streak: t.streak,
        fire: t.fire,
        w: t.wins,
        d: t.draws,
        l: t.losses,
        games: t.gamesPlayed,
        whiteCount: e.whiteCount,
        blackCount: e.blackCount,
        lastOpponentId: e.lastOpponentId,
        points: e.legacyHalfPoints / 2,
      },
      label,
    );
  }

  before(() => {
    assertLocalTestUrl(TEST_URL!);
    assertLocalTestUrl(REALTIME_URL!);
    db = new PrismaClient({ datasourceUrl: TEST_URL });
    rt = new PrismaClient({ datasourceUrl: REALTIME_URL });
    rt2 = new PrismaClient({ datasourceUrl: REALTIME_URL });
  });

  after(async () => {
    if (made.games.length > 0) {
      await db.$executeRaw(Prisma.sql`DELETE FROM jobs WHERE "gameId" = ANY(${made.games}::bigint[])`);
      await db.$executeRaw(Prisma.sql`DELETE FROM games WHERE id = ANY(${made.games}::bigint[])`);
    }
    if (made.tournaments.length > 0) await db.$executeRaw(Prisma.sql`DELETE FROM tournaments WHERE id = ANY(${made.tournaments}::bigint[])`);
    if (made.users.length > 0) {
      await db.$executeRaw(Prisma.sql`DELETE FROM user_stats WHERE "userId" = ANY(${made.users}::bigint[])`);
      await db.$executeRaw(Prisma.sql`DELETE FROM users WHERE id = ANY(${made.users}::bigint[])`);
    }
    await Promise.all([db.$disconnect(), rt.$disconnect(), rt2.$disconnect()]);
  });

  it("1,000 random results: the finish statement equals applyResult()/scoreResult() game by game", async () => {
    const rand = prng(0x5eed12);
    const players: TestUser[] = [];
    for (let i = 0; i < 6; i++) players.push(await user(`sc${i}`));
    await settleLiveGames(db, players.map((p) => p.id));
    const scorings: ScoringRules[] = [
      DEFAULT_SCORING,
      DEFAULT_SCORING,
      DEFAULT_SCORING,
      { ...DEFAULT_SCORING, fire: false },
      { ...DEFAULT_SCORING, earlyDrawPly: 10 },
      DEFAULT_SCORING,
      DEFAULT_SCORING,
      { ...DEFAULT_SCORING, fire: false, earlyDrawPly: 0 },
      DEFAULT_SCORING,
      DEFAULT_SCORING,
    ];
    let games = 0;
    let fireGames = 0;
    let earlyDraws = 0;
    for (const [ai, scoring] of scorings.entries()) {
      const a = await arena(`eq${ai}`, players, { scoring });
      const expected = new Map<bigint, Expected>(
        players.map((p) => [p.id, { totals: { ...EMPTY_TOTALS }, whiteCount: 0, blackCount: 0, lastOpponentId: null, legacyHalfPoints: 0 }]),
      );
      let v = await version(a.id);
      for (let n = 0; n < 100; n++) {
        const i = Math.floor(rand() * players.length);
        let j = Math.floor(rand() * (players.length - 1));
        if (j >= i) j++;
        const white = players[i]!;
        const black = players[j]!;
        // Bias towards wins so streaks and fire happen often; draws on both sides of the early-draw boundary.
        const r = rand();
        const outcome: Outcome = r < 0.42 ? "win" : r < 0.8 ? "loss" : "draw";
        const plyCount = rand() < 0.3 ? Math.floor(rand() * 24) : 20 + Math.floor(rand() * 80);
        const gameId = await game(a, white, black);
        const out = await finishGame(rt, finishInput(gameId, outcome, plyCount));
        assert.equal(out.finished, true);
        assert.equal(out.standings, 2, "both participant rows scored");

        const ew = expected.get(white.id)!;
        const eb = expected.get(black.id)!;
        const blackOutcome: Outcome = outcome === "win" ? "loss" : outcome === "loss" ? "win" : "draw";
        const rw = applyResult(ew.totals, outcome, plyCount, scoring);
        const rb = applyResult(eb.totals, blackOutcome, plyCount, scoring);
        if (rw.scored.earlyDraw) earlyDraws++;
        if (ew.totals.fire || eb.totals.fire) fireGames++;
        const legacy = (o: Outcome) => (o === "win" ? 2 : o === "draw" ? 1 : 0);
        const onFireW = scoring.fire && ew.totals.fire;
        const onFireB = scoring.fire && eb.totals.fire;
        expected.set(white.id, { totals: rw.totals, whiteCount: ew.whiteCount + 1, blackCount: ew.blackCount, lastOpponentId: black.id, legacyHalfPoints: ew.legacyHalfPoints + legacy(outcome) });
        expected.set(black.id, { totals: rb.totals, whiteCount: eb.whiteCount, blackCount: eb.blackCount + 1, lastOpponentId: white.id, legacyHalfPoints: eb.legacyHalfPoints + legacy(blackOutcome) });

        // Per game: the points each side earned and the fire bonus flag, on game_players and in the result block.
        assert.deepEqual(await sides(gameId), [
          { color: "w", pts: rw.scored.points, fire: onFireW },
          { color: "b", pts: rb.scored.points, fire: onFireB },
        ], `arena ${ai} game ${n}`);
        const block = tournamentScoreOf(out);
        assert.ok(block, "the finish returns the tournament block");
        assert.equal(block.tournamentId, a.id);
        assert.equal(block.slug, a.slug);
        assert.equal(block.version, v + 1, "standingsVersion + 1 per scored finish");
        v = block.version;
        assert.deepEqual(
          block.awards.sort((x, y) => x.color.localeCompare(y.color)).map((x) => [x.color, x.userId, x.points, x.onFire]),
          [["b", black.id, rb.scored.points, onFireB], ["w", white.id, rw.scored.points, onFireW]],
        );
        assert.equal(block.rows.length, 2);
        for (const row of block.rows) {
          const e = expected.get(row.userId)!;
          assert.deepEqual([row.score, row.streak, row.fire, row.games], [e.totals.score, e.totals.streak, e.totals.fire, e.totals.gamesPlayed]);
        }
        // After every game: every participant's totals.
        const actual = await participants(a.id);
        for (const p of players) assertRow(actual.get(p.id), expected.get(p.id)!, `arena ${ai} after game ${n}, ${p.name}`);
        games++;
      }
      assert.equal(await version(a.id), 100);
      // Σ per-game points = the stored score (the property of plan §12.1).
      const sums = await db.$queryRaw<{ userId: bigint; total: number }[]>(Prisma.sql`
        SELECT gp."userId", COALESCE(sum(gp."tournamentPoints"), 0)::int AS total
          FROM game_players gp WHERE gp."tournamentId" = ${a.id} GROUP BY gp."userId"`);
      const stored = await participants(a.id);
      for (const s of sums) assert.equal(stored.get(s.userId)!.score, s.total);
    }
    assert.equal(games, 1_000);
    assert.ok(fireGames > 50, `fire happened (${fireGames} games with a player on fire)`);
    assert.ok(earlyDraws > 5, `early draws happened (${earlyDraws})`);
  });

  it("a replayed finish (finished: false, the first attempt's response lost) scores nothing", async () => {
    const [w, b] = [await user("rw"), await user("rb")];
    const a = await arena("retry", [w, b]);
    const gameId = await game(a, w, b);
    const input = finishInput(gameId, "win", 40);
    const first = await finishGame(rt, input);
    assert.deepEqual([first.finished, first.standings], [true, 2]);
    const before = { v: await version(a.id), rows: await participants(a.id), sides: await sides(gameId) };
    const again = await finishGame(rt, input);
    assert.deepEqual([again.finished, again.standings, again.conflict], [false, 0, false]);
    assert.equal(tournamentScoreOf(again), null, "no tournament block on a replay");
    assert.equal(await version(a.id), before.v);
    assert.deepEqual(await participants(a.id), before.rows);
    assert.deepEqual(await sides(gameId), before.sides);
    assert.deepEqual(before.sides, [{ color: "w", pts: 2, fire: false }, { color: "b", pts: 0, fire: false }]);
  });

  it("a CANCELLED engine arena and a finalized one score nothing; the game still finishes", async () => {
    for (const [label, opts] of [
      ["cancelled", { status: "CANCELLED" }],
      ["finalized", { status: "COMPLETED", finalized: true }],
      ["finalized-active", { status: "ACTIVE", finalized: true }],
    ] as const) {
      const [w, b] = [await user(`${label}w`), await user(`${label}b`)];
      const a = await arena(label, [w, b], opts);
      const gameId = await game(a, w, b);
      const before = { v: await version(a.id), rows: await participants(a.id) };
      const out = await finishGame(rt, finishInput(gameId, "win", 40));
      assert.deepEqual([out.finished, out.standings], [true, 0], label);
      assert.equal(tournamentScoreOf(out), null, label);
      assert.equal(await version(a.id), before.v, `${label}: no version bump`);
      assert.deepEqual(await participants(a.id), before.rows, `${label}: participants unchanged`);
      assert.deepEqual(await sides(gameId), [{ color: "w", pts: null, fire: false }, { color: "b", pts: null, fire: false }], label);
      const status = await db.$queryRaw<{ s: string }[]>(Prisma.sql`SELECT status::text AS s FROM games WHERE id = ${gameId}`);
      assert.equal(status[0]!.s, "COMPLETED", `${label}: the game is still a finished game`);
    }
  });

  it("a non-tournament game: tournamentPoints NULL, tournamentFire false, standings 0, no block", async () => {
    const [w, b] = [await user("nw"), await user("nb")];
    const g = await createLiveGame(db, {
      mode: "ONLINE",
      creatorId: w.id,
      white: { userId: w.id, name: w.name, rating: 1500 },
      black: { userId: b.id, name: b.name, rating: 1500 },
      startingFen: INITIAL_FEN,
      initialTimeSeconds: 180,
      incrementSeconds: 2,
      status: "IN_PROGRESS",
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    made.games.push(g.id);
    const out = await finishGame(rt, finishInput(g.id, "loss", 30));
    assert.deepEqual([out.finished, out.players, out.standings], [true, 2, 0]);
    assert.equal(tournamentScoreOf(out), null);
    assert.deepEqual(await sides(g.id), [{ color: "w", pts: null, fire: false }, { color: "b", pts: null, fire: false }]);
  });

  it("two finishes of one arena at once get versions N+1 and N+2, both scored exactly", async () => {
    const ps = [await user("c1"), await user("c2"), await user("c3"), await user("c4")];
    const a = await arena("concurrent", ps);
    for (let round = 0; round < 10; round++) {
      const v = await version(a.id);
      const g1 = await game(a, ps[0]!, ps[1]!);
      const g2 = await game(a, ps[2]!, ps[3]!);
      const before = await participants(a.id);
      const [o1, o2] = await Promise.all([finishGame(rt, finishInput(g1, "win", 30)), finishGame(rt2, finishInput(g2, "draw", 30))]);
      const versions = [tournamentScoreOf(o1)!.version, tournamentScoreOf(o2)!.version].sort((x, y) => x - y);
      assert.deepEqual(versions, [v + 1, v + 2], `round ${round}`);
      assert.equal(await version(a.id), v + 2);
      const now = await participants(a.id);
      assert.equal(now.get(ps[0]!.id)!.gamesPlayed, before.get(ps[0]!.id)!.gamesPlayed + 1);
      assert.equal(now.get(ps[1]!.id)!.losses, before.get(ps[1]!.id)!.losses + 1);
      assert.equal(now.get(ps[2]!.id)!.draws, before.get(ps[2]!.id)!.draws + 1);
      assert.equal(now.get(ps[3]!.id)!.draws, before.get(ps[3]!.id)!.draws + 1);
    }
  });

  it("a finalize racing a finish: the game is scored or not, never half", async () => {
    const finalizeSql = (id: bigint) => Prisma.sql`
      UPDATE tournaments SET status = 'COMPLETED', "completedAt" = now(), "finalizedAt" = now()
       WHERE id = ${id} AND status = 'ACTIVE' AND "finalizedAt" IS NULL`;
    const consistent = async (a: Arena, gameId: bigint, w: TestUser, before: { v: number; games: number }) => {
      const v = await version(a.id);
      const rows = await participants(a.id);
      const s = await sides(gameId);
      const scored = v === before.v + 1;
      if (scored) {
        assert.equal(rows.get(w.id)!.gamesPlayed, before.games + 1);
        assert.ok(s.every((x) => x.pts !== null), "scored: both sides have points");
      } else {
        assert.equal(v, before.v);
        assert.equal(rows.get(w.id)!.gamesPlayed, before.games);
        assert.ok(s.every((x) => x.pts === null), "not scored: no side has points");
      }
      return scored;
    };
    const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

    // Finalize first (holding the row lock), then the finish: the finish waits, re-checks, scores nothing.
    {
      const [w, b] = [await user("fw1"), await user("fb1")];
      const a = await arena("race-finalize-first", [w, b]);
      const gameId = await game(a, w, b);
      const before = { v: await version(a.id), games: 0 };
      let finishDone = false;
      const fin = db.$transaction(async (tx) => {
        await tx.$executeRaw(finalizeSql(a.id));
        const pending = finishGame(rt, finishInput(gameId, "win", 40)).then((o) => {
          finishDone = true;
          return o;
        });
        await sleep(300);
        assert.equal(finishDone, false, "the finish waits for the finalize's row lock");
        // Wrapped: returning the promise itself would make the transaction wait for the finish (a deadlock).
        return { pending };
      });
      const out = await (await fin).pending;
      assert.deepEqual([out.finished, out.standings], [true, 0]);
      assert.equal(await consistent(a, gameId, w, before), false);
    }

    // The finish first, then the finalize: the game is scored and finalize sees the new rows.
    {
      const [w, b] = [await user("fw2"), await user("fb2")];
      const a = await arena("race-finish-first", [w, b]);
      const gameId = await game(a, w, b);
      const before = { v: await version(a.id), games: 0 };
      const out = await finishGame(rt, finishInput(gameId, "win", 40));
      assert.equal(out.standings, 2);
      assert.equal(await db.$executeRaw(finalizeSql(a.id)), 1);
      assert.equal(await consistent(a, gameId, w, before), true);
    }

    // Both at once, 20 times: every outcome is whole.
    const outcomes = { scored: 0, notScored: 0 };
    for (let i = 0; i < 20; i++) {
      const [w, b] = [await user(`fr${i}w`), await user(`fr${i}b`)];
      const a = await arena(`race-${i}`, [w, b]);
      const gameId = await game(a, w, b);
      const before = { v: await version(a.id), games: 0 };
      await Promise.all([finishGame(rt, finishInput(gameId, "draw", 40)), db.$executeRaw(finalizeSql(a.id))]);
      if (await consistent(a, gameId, w, before)) outcomes.scored++;
      else outcomes.notScored++;
    }
    assert.equal(outcomes.scored + outcomes.notScored, 20);
  });

  it("a legacy arena (slug NULL) still scores in any status, with the legacy columns (interface check D-A)", async () => {
    const [w, b] = [await user("lw"), await user("lb")];
    const a = await arena("legacy", [w, b], { status: "LOBBY" });
    await db.$executeRaw(Prisma.sql`UPDATE tournaments SET slug = NULL WHERE id = ${a.id}`);
    const gameId = await game(a, w, b);
    const out = await finishGame(rt, finishInput(gameId, "draw", 30));
    assert.deepEqual([out.finished, out.standings], [true, 2]);
    const block = tournamentScoreOf(out);
    assert.ok(block);
    assert.equal(block.slug, null);
    const rows = await participants(a.id);
    assert.deepEqual([rows.get(w.id)!.points, rows.get(w.id)!.draws, rows.get(w.id)!.score], ["0.5", 1, 1]);
  });
});

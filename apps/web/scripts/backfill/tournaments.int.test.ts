/**
 * Backfill B7 (phase-12 plan §6.6) against a real Postgres with every migration.
 *
 * Data: legacy tournaments made the way the legacy code makes them: the rows `POST /api/tournament/create` writes
 * (creator auto-joined), the participant rows of `…/join`, the `…/start` and `…/end` updates, and the arena games of
 * `…/find-match` (P2's `createLiveGame`, mode TOURNAMENT) finished by the socket's `finishGame` with legal games
 * (the P12 dev seed's mover). Because P12-D's scoring clause now also scores legacy arenas at finish, the M12 columns
 * of these rows are then put back to what M12 left on every pre-M12 row (column defaults: score 0, no fire, no
 * game points), which is the state B7 meets on the Neon dev branch. One participant's account is deleted (P10 C3: the
 * row keeps userId NULL). A tournament already in the arena format (slug, codes, join orders) must stay untouched.
 *
 * Checks: a dry run writes nothing and reports the counts; `--apply` fills slugs, codes, joinOrder, score = points × 2,
 * counters, position 0 (chess position / opening / legend / start), lifecycle times, game points (win 2, draw 1,
 * loss 0), finalRank and FinalStandingsV1; the stale step only reports without `--fix-stale`, then completes or
 * cancels; every run's verification (the §6.6 queries) is clean; a second `--apply` changes nothing; one audit row
 * per applied run. Each run is scoped to this file's tournaments (the int database is shared); the CLI never scopes.
 * Skipped unless TEST_DATABASE_URL is set. A throwaway local Postgres ONLY: never Neon.
 */
import "../../test/helpers/server-only-stub";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { PrismaClient, Prisma } from "@repo/db";
import { createLiveGame } from "@repo/db/games";
import { parseFinalStandings } from "@repo/db/json";
import { finishGame } from "@repo/db/live";
import { playGame } from "@repo/db/seed/p12-dev";
import { INVITE_CODE_RE, newInviteCode, slugFor } from "@repo/domain/tournaments";
import { backfillTournaments, LEGACY_EXPIRED, STANDARD_START_FEN, STANDARD_START_LABEL, verifyTournaments, type B7Counts } from "./tournaments";

const url = process.env.TEST_DATABASE_URL;
const NOW = new Date();
const MIN = 60_000;
const ago = (m: number) => new Date(NOW.getTime() - m * MIN);

function localOnly(raw: string): void {
  const host = new URL(raw).hostname;
  if (!["127.0.0.1", "localhost", "::1", "[::1]", "postgres"].includes(host)) throw new Error(`refusing ${host}: this test writes a local Postgres only`);
}

describe("B7 tournaments backfill (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: PrismaClient;
  const run = `${Date.now().toString(36)}${randomBytes(2).toString("hex")}`;
  const users: Record<string, { id: bigint; ref: string; name: string }> = {};
  const t: Record<string, bigint> = {};
  const made = { games: [] as string[], positions: [] as bigint[], legends: [] as bigint[], openings: [] as bigint[] };
  let scope: bigint[] = [];
  let audits0 = 0;

  const audits = async () =>
    (await db.$queryRaw<{ n: number }[]>(Prisma.sql`SELECT count(*)::int AS n FROM audit_logs WHERE action = 'backfill.tournaments'`))[0]!.n;

  async function makeUser(label: string, name: string) {
    const ref = `cb7${run}${label}`.slice(0, 25).padEnd(25, "0");
    const rows = await db.$queryRaw<{ id: bigint }[]>(Prisma.sql`
      INSERT INTO users ("referenceId", code, "googleId", email, name, "isActive", onboarded, "createdAt", "updatedAt")
      VALUES (${ref}, ${`B7${run}${label}`.toUpperCase().slice(0, 24)}, ${`user_b7_${run}_${label}`}, ${`b7-${label}-${run}@test.invalid`},
              ${name}, true, true, now(), now())
      RETURNING id`);
    users[label] = { id: rows[0]!.id, ref, name };
    return users[label]!;
  }

  /** `POST /api/tournament/create`: the tournament row and the creator's auto-join. */
  async function legacyCreate(label: string, name: string, data: Partial<Prisma.TournamentUncheckedCreateInput>, scheduledStartAt: Date, createdAt: Date) {
    const row = await db.tournament.create({
      data: {
        name,
        description: `${name} (legacy)`,
        mode: "FREE",
        status: "LOBBY",
        durationMinutes: 60,
        initialTimeSeconds: 300,
        incrementSeconds: 3,
        maxParticipants: null,
        createdByUserId: users.creator!.id,
        scheduledStartAt,
        createdAt,
        ...data,
      },
    });
    await db.tournamentParticipant.create({ data: { tournamentId: row.id, userId: users.creator!.id, joinedAt: createdAt } });
    t[label] = row.id;
    return row;
  }

  /** `POST /api/tournament/[ref]/join`. */
  const legacyJoin = (tid: bigint, who: string, joinedAt: Date) =>
    db.tournamentParticipant.create({ data: { tournamentId: tid, userId: users[who]!.id, joinedAt } });

  /** `…/find-match` creates the game; the socket finishes it. */
  async function legacyGame(tid: bigint, white: string, black: string, outcome: "w" | "b" | "draw", startedAt: Date) {
    const fen = STANDARD_START_FEN;
    const game = playGame({ fen, outcome: outcome === "draw" ? { draw: true } : { winner: outcome }, seed: `b7:${run}:${white}:${black}`, minPly: 26,
      initialSeconds: 300, incrementSeconds: 3 });
    const g = await createLiveGame(db, {
      mode: "TOURNAMENT",
      creatorId: users[white]!.id,
      white: { userId: users[white]!.id, name: users[white]!.name, rating: 1500 },
      black: { userId: users[black]!.id, name: users[black]!.name, rating: 1500 },
      startingFen: fen,
      initialTimeSeconds: 300,
      incrementSeconds: 3,
      tournamentId: tid,
      status: "IN_PROGRESS",
      expiresAt: new Date(startedAt.getTime() + 3_600_000),
      now: startedAt,
    });
    made.games.push(g.ref);
    const out = await finishGame(db, {
      gameId: g.id,
      moves: game.uci.join(" "),
      clocksMs: game.clocksMs,
      plyCount: game.uci.length,
      fen: game.finalFen,
      whiteTimeMs: game.whiteTimeMs,
      blackTimeMs: game.blackTimeMs,
      method: game.method,
      winner: game.winner,
      pgn: null,
      endedAt: new Date(startedAt.getTime() + game.playedMs + 30_000),
      ratings: null,
    });
    assert.equal(out.finished, true);
  }

  async function uniqueFen(base: string): Promise<string> {
    // A legal FEN made unique per run through its move counters (chess_positions.fen is unique).
    const parts = base.split(" ");
    return [...parts.slice(0, 4), "0", String((Number.parseInt(run.slice(-5), 36) % 9000) + 100)].join(" ");
  }

  const snapshot = async () =>
    (await db.$queryRaw<{ h: string }[]>(Prisma.sql`
      SELECT md5(string_agg(x, '|' ORDER BY x)) AS h FROM (
        SELECT concat_ws(',', t.id, t.slug, t."inviteCode", t.visibility, t.status, t."participantCount", t."joinSeq", t."lobbyOpensAt",
                         t."lateJoinUntil", t."finalizedAt", t."finalStandings"::text, t."cancelledReason") AS x
          FROM tournaments t WHERE t.id = ANY(${scope}::bigint[])
        UNION ALL SELECT concat_ws(',', p.id, p."joinOrder", p.score, p."displayName", p."finalRank") FROM tournament_participants p WHERE p."tournamentId" = ANY(${scope}::bigint[])
        UNION ALL SELECT concat_ws(',', gp."gameId", gp."userId", gp."tournamentPoints") FROM game_players gp JOIN games g ON g.id = gp."gameId" WHERE g."tournamentId" = ANY(${scope}::bigint[])
        UNION ALL SELECT concat_ws(',', x."tournamentId", x."order", x.fen) FROM tournament_positions x WHERE x."tournamentId" = ANY(${scope}::bigint[])
      ) s`))[0]!.h;

  before(async () => {
    localOnly(url!);
    db = new PrismaClient({ datasourceUrl: url });
    audits0 = await audits();
    await makeUser("creator", "Legacy Host");
    for (const [label, name] of [["a", "Anna Arena"], ["b", "Boris Blitz"], ["c", "Chen Castle"], ["d", "Dana Draw"], ["e", "Erik Exit"], ["f", "Fay Future"]] as const) {
      await makeUser(label, name);
    }

    // Sources for position 0: a chess position, an opening, a legend with one published position.
    const cpFen = await uniqueFen("r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3");
    const cp = await db.chessPosition.create({ data: { fen: cpFen, sideToMove: "w", whitePlayerName: "Paul Morphy", blackPlayerName: "Duke Karl", title: null } });
    made.positions.push(cp.id);
    const op = await db.$queryRaw<{ id: bigint }[]>(Prisma.sql`
      INSERT INTO openings ("referenceId", eco, name, pgn, fen, "sideToMove", "moveCount", "updatedAt")
      VALUES (${`cb7op${run}`.slice(0, 25).padEnd(25, "0")}, 'C50', ${`Italian Game ${run}`}, '1. e4 e5 2. Nf3 Nc6 3. Bc4',
              'r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3', 'b', 5, now())
      RETURNING id`);
    made.openings.push(op[0]!.id);
    const lg = await db.legend.create({ data: { name: `Legend ${run}`, era: "Romantic Era", shortDescription: "B7 test legend." } });
    made.legends.push(lg.id);
    const lpFen = await uniqueFen("rnbqkb1r/pppp1ppp/5n2/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3");
    const lp = await db.chessPosition.create({ data: { fen: lpFen, sideToMove: "w", whitePlayerId: lg.id, whitePlayerName: lg.name, blackPlayerName: "Amateur", title: `Legend game ${run}` } });
    made.positions.push(lp.id);

    // T1: a finished legacy arena with games, a draw, a tie on points, a member who later deleted the account.
    const t1 = await legacyCreate("done", `Legacy Done Cup ${run}`, { chessPositionId: cp.id, mode: "LEGEND" }, ago(5 * 24 * 60), ago(6 * 24 * 60));
    for (const [i, who] of ["a", "b", "c", "d", "e"].entries()) await legacyJoin(t1.id, who, ago(5 * 24 * 60 + 50 - i));
    await db.tournament.update({ where: { id: t1.id }, data: { status: "ACTIVE", startedAt: ago(5 * 24 * 60), endsAt: ago(5 * 24 * 60 - 60) } });
    await legacyGame(t1.id, "a", "b", "w", ago(5 * 24 * 60 - 2));
    await legacyGame(t1.id, "c", "d", "draw", ago(5 * 24 * 60 - 3));
    await legacyGame(t1.id, "c", "a", "b", ago(5 * 24 * 60 - 20));
    await legacyGame(t1.id, "b", "d", "w", ago(5 * 24 * 60 - 21));
    await db.$transaction([
      db.tournament.update({ where: { id: t1.id }, data: { status: "COMPLETED", completedAt: ago(5 * 24 * 60 - 61) } }),
      db.tournamentParticipant.updateMany({ where: { tournamentId: t1.id, isSearching: true }, data: { isSearching: false, searchingSince: null } }),
    ]);

    // T2: an ACTIVE legacy arena whose hour ended long ago, with one game (stale → COMPLETED). Position: an opening.
    const t2 = await legacyCreate("staleActive", `Legacy Stale Arena ${run}`, { openingId: op[0]!.id, mode: "OPENING" }, ago(4 * 60), ago(3 * 24 * 60));
    await legacyJoin(t2.id, "a", ago(4 * 60 + 30));
    await db.tournament.update({ where: { id: t2.id }, data: { status: "ACTIVE", startedAt: ago(4 * 60), endsAt: ago(3 * 60) } });
    await legacyGame(t2.id, "creator", "a", "b", ago(4 * 60 - 5));

    // T3: a LOBBY legacy arena two days past its start, no games (stale → CANCELLED). Position: the legend's.
    await legacyCreate("staleLobby", `Legacy Ghost Lobby ${run}`, { legendId: lg.id, mode: "LEGEND" }, ago(2 * 24 * 60), ago(4 * 24 * 60));

    // T4: a LOBBY legacy arena in two days, nothing to start from (position: the standard start).
    const t4 = await legacyCreate("future", `Legacy Future Lobby ${run}`, {}, new Date(NOW.getTime() + 2 * 24 * 60 * MIN), ago(60));
    await legacyJoin(t4.id, "f", ago(30));

    // T5: already in the arena format (as ADM-8b writes it): must not change.
    const t5 = await db.tournament.create({
      data: { name: `Arena Format ${run}`, mode: "FREE", status: "LOBBY", durationMinutes: 30, initialTimeSeconds: 180, incrementSeconds: 2, maxParticipants: 16,
        createdByUserId: users.creator!.id, scheduledStartAt: new Date(NOW.getTime() + 3 * 60 * MIN), slug: `arena-format-${run}`,
        inviteCode: newInviteCode(), lobbyOpensAt: new Date(NOW.getTime() + 2 * 60 * MIN), lateJoinUntil: new Date(NOW.getTime() + 3 * 60 * MIN + 20 * MIN),
        participantCount: 1, joinSeq: 1 },
    });
    t.arena = t5.id;
    await db.tournamentParticipant.create({ data: { tournamentId: t5.id, userId: users.f!.id, joinOrder: 1, displayName: "Fay Future" } });
    await db.tournamentPosition.create({ data: { tournamentId: t5.id, order: 0, fen: STANDARD_START_FEN, label: STANDARD_START_LABEL } });

    scope = Object.values(t);
    // Every pre-M12 row has M12's defaults: put back what P12's clause wrote at finish on these legacy arenas.
    await db.$executeRaw(Prisma.sql`
      UPDATE tournament_participants SET score = 0, streak = 0, fire = false, "whiteCount" = 0, "blackCount" = 0, "lastOpponentId" = NULL
       WHERE "tournamentId" = ANY(${[t.done!, t.staleActive!]}::bigint[])`);
    await db.$executeRaw(Prisma.sql`
      UPDATE game_players SET "tournamentPoints" = NULL, "tournamentFire" = false WHERE "tournamentId" = ANY(${[t.done!, t.staleActive!]}::bigint[])`);
    await db.$executeRaw(Prisma.sql`UPDATE tournaments SET "standingsVersion" = 0 WHERE id = ANY(${[t.done!, t.staleActive!]}::bigint[])`);
    // Erik deletes the account (P10's C3 FK keeps the standings row with userId NULL, no name snapshot yet).
    await db.$executeRaw(Prisma.sql`DELETE FROM users WHERE id = ${users.e!.id}`);
  });

  after(async () => {
    if (!db) return;
    await db.$executeRaw(Prisma.sql`DELETE FROM jobs j USING games g WHERE g."referenceId" = ANY(${made.games}::text[]) AND j."dedupeKey" = 'analyze:' || g.id`);
    await db.$executeRaw(Prisma.sql`DELETE FROM games WHERE "referenceId" = ANY(${made.games}::text[])`);
    await db.$executeRaw(Prisma.sql`DELETE FROM tournaments WHERE id = ANY(${scope}::bigint[])`);
    await db.$executeRaw(Prisma.sql`DELETE FROM chess_positions WHERE id = ANY(${made.positions}::bigint[])`);
    await db.$executeRaw(Prisma.sql`DELETE FROM legends WHERE id = ANY(${made.legends}::bigint[])`);
    await db.$executeRaw(Prisma.sql`DELETE FROM openings WHERE id = ANY(${made.openings}::bigint[])`);
    await db.$executeRaw(Prisma.sql`DELETE FROM jobs WHERE kind = 'MILESTONES_EVALUATE' AND "userId" = ANY(${Object.values(users).map((u) => u.id)}::bigint[])`);
    await db.$executeRaw(Prisma.sql`DELETE FROM users WHERE id = ANY(${Object.values(users).map((u) => u.id)}::bigint[])`);
    await db.$disconnect();
  });

  it("the legacy flow left legacy rows: points/wins from the legacy columns, M12 columns at their defaults", async () => {
    const rows = await db.tournamentParticipant.findMany({ where: { tournamentId: t.done! }, orderBy: { joinedAt: "asc" } });
    assert.equal(rows.length, 6);
    assert.ok(rows.every((r) => r.joinOrder === null && r.score === 0));
    const pts = Object.fromEntries(rows.map((r) => [r.userId === null ? "deleted" : r.userId.toString(), r.points.toNumber()]));
    assert.equal(pts[users.a!.id.toString()], 2);
    assert.equal(pts[users.b!.id.toString()], 1);
    assert.equal(pts[users.c!.id.toString()], 0.5);
    assert.equal(pts[users.d!.id.toString()], 0.5);
    assert.equal(pts.deleted, 0);
  });

  it("a dry run writes nothing and reports what each step would change", async () => {
    const before = await snapshot();
    const r = await backfillTournaments(db, { apply: false, fixStale: false, now: NOW, scope });
    assert.equal(await snapshot(), before);
    assert.equal(await audits(), audits0);
    assert.equal(r.candidates, 4);
    assert.equal(r.changed.slugs, 4);
    assert.equal(r.changed.joinOrders, 6 + 2 + 1 + 2);
    assert.equal(r.changed.scores, 5, "rows with points: a, b, c, d in the finished cup; a in the stale arena");
    assert.equal(r.changed.positions, 4);
    assert.equal(r.changed.finalized, 1);
    assert.deepEqual([r.stale.completed, r.stale.cancelled, r.stale.fixed], [1, 1, false]);
    assert.ok(r.verifyFailures > 0, "before the backfill the verification is not clean");
  });

  it("--apply (no --fix-stale) fills every legacy column; the §6.6 verification is clean; stale rows only reported", async () => {
    const r = await backfillTournaments(db, { apply: true, fixStale: false, now: NOW, scope, batchSize: 2 });
    assert.deepEqual(r.verify, await verifyTournaments(db, scope));
    assert.equal(r.verifyFailures, 0, JSON.stringify(r.verify));
    assert.equal(r.batches, 2, "4 candidates in batches of 2");
    assert.equal(await audits(), audits0 + 1);
    assert.deepEqual([r.stale.completed, r.stale.cancelled, r.stale.fixed], [1, 1, false]);

    const ts = await db.tournament.findMany({ where: { id: { in: scope } } });
    const byId = new Map(ts.map((x) => [x.id, x]));
    for (const label of ["done", "staleActive", "staleLobby", "future"]) {
      const row = byId.get(t[label]!)!;
      assert.equal(row.slug, slugFor(row.name, row.referenceId, 0), label);
      assert.match(row.inviteCode!, INVITE_CODE_RE);
      assert.equal(row.visibility, "PUBLIC");
      const n = await db.tournamentParticipant.count({ where: { tournamentId: row.id } });
      assert.equal(row.participantCount, n);
      assert.equal(row.joinSeq, n);
    }
    assert.equal(byId.get(t.staleActive!)!.status, "ACTIVE", "stale rows unchanged without --fix-stale");
    assert.equal(byId.get(t.staleLobby!)!.status, "LOBBY");

    // joinOrder by join time; score = points × 2
    const parts = await db.tournamentParticipant.findMany({ where: { tournamentId: t.done! }, orderBy: { joinOrder: "asc" } });
    assert.deepEqual(parts.map((p) => p.joinOrder), [1, 2, 3, 4, 5, 6]);
    assert.equal(parts[0]!.userId, users.creator!.id, "the creator's auto-join came first");
    for (const p of parts) assert.equal(p.score, Math.round(p.points.toNumber() * 2));
    assert.ok(parts.every((p) => p.displayName !== null || p.userId === null));

    // finalRank by score DESC, gamesPlayed, joinOrder: a 4, b 2, c 1 (joined before d), d 1, creator 0, deleted 0
    const order = [...parts].sort((x, y) => x.finalRank! - y.finalRank!).map((p) => (p.userId === null ? "deleted" : Object.keys(users).find((k) => users[k]!.id === p.userId)));
    assert.deepEqual(order, ["a", "b", "c", "d", "creator", "deleted"]);
    const done = byId.get(t.done!)!;
    assert.equal(done.finalizedAt!.getTime(), done.completedAt!.getTime());
    const fs = parseFinalStandings(done.finalStandings);
    assert.ok(fs, "FinalStandingsV1 parses");
    assert.equal(fs.frozenAt, done.completedAt!.toISOString());
    assert.deepEqual(fs.rows.map((r) => [r.rank, r.displayName, r.score, r.w, r.d, r.l]), [
      [1, "Anna Arena", 4, 2, 0, 0],
      [2, "Boris Blitz", 2, 1, 0, 1],
      [3, "Chen Castle", 1, 0, 1, 1],
      [4, "Dana Draw", 1, 0, 1, 1],
      [5, "Legacy Host", 0, 0, 0, 0],
      [6, "Deleted player", 0, 0, 0, 0],
    ]);
    assert.equal(fs.rows[5]!.userRef, null);
    assert.equal(fs.rows[0]!.userRef, users.a!.ref);

    // The podium (a, b, c: ranks 1-3 with games) gets P10's milestone evaluation, silent; the creator (5th) none.
    const jobs = await db.$queryRaw<{ uid: bigint; trigger: string; silent: boolean }[]>(Prisma.sql`
      SELECT "userId" AS uid, payload->>'trigger' AS trigger, COALESCE((payload->>'silent')::boolean, false) AS silent
        FROM jobs WHERE kind = 'MILESTONES_EVALUATE' AND "userId" = ANY(${[users.a!.id, users.b!.id, users.c!.id, users.creator!.id]}::bigint[])`);
    assert.deepEqual(
      jobs.map((j) => [Object.keys(users).find((k) => users[k]!.id === j.uid), j.trigger, j.silent]).sort(),
      [["a", "backfill", true], ["b", "backfill", true], ["c", "backfill", true]],
    );

    // game points: win 2, draw 1, loss 0
    const gp = await db.$queryRaw<{ result: string; tp: number | null; tf: boolean }[]>(Prisma.sql`
      SELECT gp.result::text AS result, gp."tournamentPoints" AS tp, gp."tournamentFire" AS tf FROM game_players gp JOIN games g ON g.id = gp."gameId"
       WHERE g."tournamentId" = ANY(${[t.done!, t.staleActive!]}::bigint[])`);
    assert.equal(gp.length, 10);
    for (const g of gp) assert.equal(g.tp, { WIN: 2, DRAW: 1, LOSS: 0 }[g.result as "WIN" | "DRAW" | "LOSS"]);
    assert.ok(gp.every((g) => g.tf === false));

    // position 0 from each source
    const pos = await db.tournamentPosition.findMany({ where: { tournamentId: { in: scope } } });
    const p0 = (label: string) => pos.find((p) => p.tournamentId === t[label] && p.order === 0)!;
    assert.equal(p0("done").label, "Paul Morphy vs Duke Karl");
    assert.equal(p0("done").chessPositionId, made.positions[0]);
    assert.match(p0("staleActive").label, /^Italian Game /);
    assert.equal(p0("staleActive").fen, "r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R b KQkq - 3 3");
    assert.equal(p0("staleLobby").chessPositionId, made.positions[1]);
    assert.deepEqual([p0("future").fen, p0("future").label, p0("future").chessPositionId], [STANDARD_START_FEN, STANDARD_START_LABEL, null]);

    // lifecycle: lobby = start − 60 min, late join = start + duration − 10 min
    const fut = byId.get(t.future!)!;
    assert.equal(fut.scheduledStartAt.getTime() - fut.lobbyOpensAt!.getTime(), 60 * MIN);
    assert.equal(fut.lateJoinUntil!.getTime() - fut.scheduledStartAt.getTime(), 50 * MIN);
  });

  it("a second --apply changes nothing; the arena-format tournament was never touched", async () => {
    const before = await snapshot();
    const arenaBefore = await db.tournament.findUnique({ where: { id: t.arena! } });
    const r = await backfillTournaments(db, { apply: true, fixStale: false, now: NOW, scope });
    assert.equal(r.candidates, 0);
    assert.ok(Object.values(r.changed as B7Counts).every((v) => v === 0), JSON.stringify(r.changed));
    assert.equal(r.verifyFailures, 0);
    assert.equal(await snapshot(), before);
    const arena = await db.tournament.findUnique({ where: { id: t.arena! } });
    assert.deepEqual(arena, arenaBefore);
    assert.equal(await audits(), audits0 + 2, "one audit row per applied run");
  });

  it("--fix-stale completes the stale arena that had games (and finalizes it) and cancels the empty lobby; then idempotent", async () => {
    const r = await backfillTournaments(db, { apply: true, fixStale: true, now: NOW, scope });
    assert.deepEqual([r.stale.completed, r.stale.cancelled, r.stale.fixed], [1, 1, true]);
    assert.equal(r.changed.finalized, 1);
    assert.equal(r.verifyFailures, 0, JSON.stringify(r.verify));
    const sa = await db.tournament.findUniqueOrThrow({ where: { id: t.staleActive! } });
    assert.equal(sa.status, "COMPLETED");
    assert.equal(sa.completedAt!.getTime(), sa.endsAt!.getTime());
    assert.equal(sa.finalizedAt!.getTime(), sa.completedAt!.getTime());
    assert.equal(parseFinalStandings(sa.finalStandings)!.rows.length, 2);
    const sl = await db.tournament.findUniqueOrThrow({ where: { id: t.staleLobby! } });
    assert.deepEqual([sl.status, sl.cancelledReason], ["CANCELLED", LEGACY_EXPIRED]);
    const fut = await db.tournament.findUniqueOrThrow({ where: { id: t.future! } });
    assert.equal(fut.status, "LOBBY", "a lobby still ahead of its start is not stale");

    const again = await backfillTournaments(db, { apply: true, fixStale: true, now: NOW, scope });
    assert.deepEqual([again.stale.completed, again.stale.cancelled], [0, 0]);
    assert.ok(Object.values(again.changed as B7Counts).every((v) => v === 0));
    assert.equal(again.verifyFailures, 0);
  });

  it("a legacy arena the new socket partly scored before B7 ran: score = all its games' points, the legacy order holds (verify-2 correctness 2)", async () => {
    // Four games before the P12 socket deploy (their M12 writes put back to the pre-M12 state, as above), then one game
    // the P12 finish clause scored on the legacy row (slug NULL) before B7 ran: Boris 3 wins, Anna 2.
    const tm = await legacyCreate("mixed", `Legacy Mixed Cup ${run}`, {}, ago(3 * 24 * 60), ago(4 * 24 * 60));
    scope.push(tm.id);
    for (const [i, who] of ["a", "b", "c", "d"].entries()) await legacyJoin(tm.id, who, ago(3 * 24 * 60 + 50 - i));
    await db.tournament.update({ where: { id: tm.id }, data: { status: "ACTIVE", startedAt: ago(3 * 24 * 60), endsAt: ago(3 * 24 * 60 - 60) } });
    await legacyGame(tm.id, "a", "c", "w", ago(3 * 24 * 60 - 2));
    await legacyGame(tm.id, "b", "d", "w", ago(3 * 24 * 60 - 3));
    await legacyGame(tm.id, "creator", "a", "b", ago(3 * 24 * 60 - 20));
    await legacyGame(tm.id, "creator", "b", "b", ago(3 * 24 * 60 - 21));
    await db.$executeRaw(Prisma.sql`
      UPDATE tournament_participants SET score = 0, streak = 0, fire = false, "whiteCount" = 0, "blackCount" = 0, "lastOpponentId" = NULL
       WHERE "tournamentId" = ${tm.id}`);
    await db.$executeRaw(Prisma.sql`UPDATE game_players SET "tournamentPoints" = NULL, "tournamentFire" = false WHERE "tournamentId" = ${tm.id}`);
    await legacyGame(tm.id, "c", "b", "b", ago(3 * 24 * 60 - 40));
    await db.tournament.update({ where: { id: tm.id }, data: { status: "COMPLETED", completedAt: ago(3 * 24 * 60 - 61) } });

    const before = await db.tournamentParticipant.findMany({ where: { tournamentId: tm.id } });
    const of = (rows: typeof before, who: string) => rows.find((r) => r.userId === users[who]!.id)!;
    assert.deepEqual([of(before, "b").points.toNumber(), of(before, "b").score], [3, 2], "Boris: 3 legacy points, only the last game in score");
    assert.deepEqual([of(before, "a").points.toNumber(), of(before, "a").score], [2, 0]);

    const r = await backfillTournaments(db, { apply: true, fixStale: false, now: NOW, scope: [tm.id] });
    assert.equal(r.verifyFailures, 0, JSON.stringify(r.verify));
    const parts = await db.tournamentParticipant.findMany({ where: { tournamentId: tm.id } });
    assert.equal(of(parts, "b").score, 6, "Boris: three wins");
    assert.equal(of(parts, "a").score, 4, "Anna: two wins");
    assert.equal(of(parts, "b").finalRank, 1, "the member with more wins is the champion");
    assert.equal(of(parts, "a").finalRank, 2);
    const fs = parseFinalStandings((await db.tournament.findUniqueOrThrow({ where: { id: tm.id } })).finalStandings)!;
    assert.deepEqual(fs.rows.slice(0, 2).map((x) => [x.displayName, x.score]), [["Boris Blitz", 6], ["Anna Arena", 4]]);

    // The verification catches the mixed state itself: a score that is not the sum of its games' points.
    await db.$executeRaw(Prisma.sql`UPDATE tournament_participants SET score = 2 WHERE "tournamentId" = ${tm.id} AND "userId" = ${users.b!.id}`);
    const v = await verifyTournaments(db, [tm.id]);
    assert.equal(v.scoreMismatch, 1);
  });

  it("a member who chose a display name: the snapshot and the frozen results show it, never the account name (verify-1-cycle-2 security 2)", async () => {
    const vee = await makeUser("vee", "Veronika Bergstrom Real");
    const opp = await makeUser("opp", "Oskar Plain");
    // The handle and display name the P10 way (the Clerk user.created generator), on this test's database.
    const [{ assignGeneratedUsername }, { rawDb }] = await Promise.all([import("../../lib/services/username"), import("../../lib/games/snapshot.server")]);
    assert.ok(await assignGeneratedUsername(vee.id, { displayName: "Vee", now: NOW }, rawDb(db)));
    const tv = await legacyCreate("vee", `Legacy Shown Cup ${run}`, {}, ago(2 * 24 * 60), ago(3 * 24 * 60));
    scope.push(tv.id);
    await legacyJoin(tv.id, "vee", ago(2 * 24 * 60 + 30));
    await legacyJoin(tv.id, "opp", ago(2 * 24 * 60 + 29));
    await db.tournament.update({ where: { id: tv.id }, data: { status: "ACTIVE", startedAt: ago(2 * 24 * 60), endsAt: ago(2 * 24 * 60 - 60) } });
    await legacyGame(tv.id, "vee", "opp", "w", ago(2 * 24 * 60 - 5));
    await db.tournament.update({ where: { id: tv.id }, data: { status: "COMPLETED", completedAt: ago(2 * 24 * 60 - 61) } });
    const before = await db.tournamentParticipant.findMany({ where: { tournamentId: tv.id, userId: vee.id } });
    assert.equal(before[0]!.displayName, null, "the legacy join wrote no snapshot");

    const r = await backfillTournaments(db, { apply: true, fixStale: false, now: NOW, scope: [tv.id] });
    assert.equal(r.verifyFailures, 0, JSON.stringify(r.verify));
    const after = await db.tournamentParticipant.findMany({ where: { tournamentId: tv.id, userId: vee.id } });
    assert.equal(after[0]!.displayName, "Vee", "the snapshot is the shown name");
    const fs = parseFinalStandings((await db.tournament.findUniqueOrThrow({ where: { id: tv.id } })).finalStandings)!;
    const row = fs.rows.find((x) => x.userRef === vee.ref)!;
    assert.equal(row.displayName, "Vee");
    assert.equal(row.rank, 1);
    assert.ok(!JSON.stringify(fs).includes("Bergstrom"), "the account name is nowhere in the frozen document");
    // A member with no display name keeps the account name (Oskar).
    assert.equal(fs.rows.find((x) => x.userRef === opp.ref)!.displayName, "Oskar Plain");
  });
});

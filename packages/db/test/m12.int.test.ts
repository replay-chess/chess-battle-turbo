/**
 * M12 + M12v against a real Postgres after `prisma migrate deploy` (phase-12 plan 6.1-6.5, 6.8, 6.9 persona part;
 * build plan P12-A): the arena and admin schema landed as written, legacy code keeps working with the flags off, and
 * the socket role has exactly the plan 6.3 grants.
 *
 *   enums, columns   the two new enums; every new column with its type, nullability and constant default; the
 *                    tournaments.scoring default is DEFAULT_SCORING (ScoringV1)
 *   legacy writers   a tournament created with the legacy route's fields (app/api/tournament/create) and its creator's
 *                    participant row read the M12 defaults; a legacy tournament game made by P2's createLiveGame and
 *                    finished by the socket's finishGame (as replay_realtime, replaying the Opera game) still updates
 *                    the legacy standings columns; a chess position inserted without a status is PUBLISHED
 *   indexes          the three raw partial indexes with their predicates (protected-indexes.txt), the rank index in the
 *                    D12-13 order, the unique slug / inviteCode keys, the list and status indexes
 *   FKs              tournaments_hostUserId_fkey validated by m12v and ON DELETE SET NULL (a deleted host leaves the
 *                    arena); tournament_positions cascades with its tournament and keeps its snapshot when the chess
 *                    position goes
 *   grants           as replay_realtime (TEST_REALTIME_DATABASE_URL, scripts/roles/socket.p12.sql applied): reads the
 *                    arena columns, games."tournamentPositionOrder" and users.username, bumps standingsVersion, scores
 *                    participants and game_players; refused: inviteCode, finalStandings, status updates, INSERT into
 *                    tournaments, tournament_positions, users.email
 *   personas         p12-admin writes users.role = ADMIN on a local Postgres only and clearP12State puts it back to
 *                    USER (the writer itself, on rows of this database)
 * Skipped unless TEST_DATABASE_URL is set. A local Postgres only: it writes and deletes the rows it creates.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { Prisma, PrismaClient } from "#generated";
import { clearP12State, writeP12Persona } from "../seed/p12-personas";
import { INITIAL_FEN, createLiveGame } from "../src/games";
import { DEFAULT_SCORING, parseScoring } from "../src/json";
import { finishGame } from "../src/live";
import { OPERA_FINAL_FEN, OPERA_UCI, REALTIME_URL, TEST_URL, assertLocalTestUrl, makeUser, run, settleLiveGames, type TestUser } from "./helpers";

const OPERA_PGN =
  "1. e4 e5 2. Nf3 d6 3. d4 Bg4 4. dxe5 Bxf3 5. Qxf3 dxe5 6. Bc4 Nf6 7. Qb3 Qe7 8. Nc3 c6 9. Bg5 b5 10. Nxb5 cxb5 " +
  "11. Bxb5+ Nbd7 12. O-O-O Rd8 13. Rxd7 Rxd7 14. Rd1 Qe6 15. Bxd7+ Nxd7 16. Qb8+ Nxb8 17. Rd8# 1-0";

/** [table, column, data_type, nullable, default (as information_schema prints it, null = none)] */
const COLUMNS: ReadonlyArray<readonly [string, string, string, "YES" | "NO", string | null]> = [
  ["tournaments", "slug", "character varying", "YES", null],
  ["tournaments", "inviteCode", "character varying", "YES", null],
  ["tournaments", "visibility", "USER-DEFINED", "NO", `'PUBLIC'::"TournamentVisibility"`],
  ["tournaments", "hostUserId", "bigint", "YES", null],
  ["tournaments", "lobbyOpensAt", "timestamp without time zone", "YES", null],
  ["tournaments", "lateJoinUntil", "timestamp without time zone", "YES", null],
  ["tournaments", "participantCount", "integer", "NO", "0"],
  ["tournaments", "joinSeq", "integer", "NO", "0"],
  ["tournaments", "standingsVersion", "integer", "NO", "0"],
  ["tournaments", "scoring", "jsonb", "NO", `'{"v": 1, "win": 2, "draw": 1, "fire": true, "earlyDrawPly": 20}'::jsonb`],
  ["tournaments", "finalStandings", "jsonb", "YES", null],
  ["tournaments", "finalizedAt", "timestamp without time zone", "YES", null],
  ["tournaments", "cancelledReason", "character varying", "YES", null],
  ["tournaments", "startDelays", "smallint", "NO", "0"],
  ["tournament_participants", "score", "smallint", "NO", "0"],
  ["tournament_participants", "streak", "smallint", "NO", "0"],
  ["tournament_participants", "fire", "boolean", "NO", "false"],
  ["tournament_participants", "ratingAtJoin", "smallint", "YES", null],
  ["tournament_participants", "whiteCount", "smallint", "NO", "0"],
  ["tournament_participants", "blackCount", "smallint", "NO", "0"],
  ["tournament_participants", "lastOpponentId", "bigint", "YES", null],
  ["tournament_participants", "withdrawnAt", "timestamp without time zone", "YES", null],
  ["tournament_participants", "finalRank", "smallint", "YES", null],
  ["tournament_participants", "joinOrder", "integer", "YES", null], // M12j: INTEGER (verify-1 C6)
  ["tournament_participants", "displayName", "character varying", "YES", null],
  ["games", "tournamentPositionOrder", "smallint", "YES", null],
  ["game_players", "tournamentPoints", "smallint", "YES", null],
  ["game_players", "tournamentFire", "boolean", "NO", "false"],
  ["chess_positions", "status", "USER-DEFINED", "NO", `'PUBLISHED'::"PositionStatus"`],
  ["tournament_positions", "tournamentId", "bigint", "NO", null],
  ["tournament_positions", "order", "smallint", "NO", null],
  ["tournament_positions", "chessPositionId", "bigint", "YES", null],
  ["tournament_positions", "fen", "text", "NO", null],
  ["tournament_positions", "label", "character varying", "NO", null],
  ["tournament_positions", "note", "character varying", "YES", null],
];

const PERMISSION_DENIED = /permission denied/i;

describe("M12: tournaments and admin schema (Postgres)", { skip: TEST_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: PrismaClient;
  let rt: PrismaClient;
  const roleSeparate = Boolean(REALTIME_URL && REALTIME_URL !== TEST_URL);
  const made = { users: [] as bigint[], tournaments: [] as bigint[], games: [] as bigint[], positions: [] as bigint[] };

  async function user(label: string): Promise<TestUser> {
    const u = await makeUser(db, label);
    made.users.push(u.id);
    return u;
  }

  /** The legacy create route's write (app/api/tournament/create/route.ts): tournament + the creator's participant row. */
  async function legacyTournament(creator: TestUser, name: string) {
    const t = await db.tournament.create({
      data: {
        name,
        description: "Legacy arena",
        mode: "FREE",
        status: "LOBBY",
        durationMinutes: 30,
        initialTimeSeconds: 300,
        incrementSeconds: 3,
        maxParticipants: null,
        createdByUserId: creator.id,
        scheduledStartAt: new Date(Date.now() + 3_600_000),
      },
    });
    made.tournaments.push(t.id);
    await db.tournamentParticipant.create({ data: { tournamentId: t.id, userId: creator.id } });
    return t;
  }

  before(() => {
    assertLocalTestUrl(TEST_URL!);
    assertLocalTestUrl(REALTIME_URL!);
    db = new PrismaClient({ datasourceUrl: TEST_URL });
    rt = new PrismaClient({ datasourceUrl: REALTIME_URL });
  });

  after(async () => {
    if (made.games.length > 0) {
      await db.$executeRaw(Prisma.sql`DELETE FROM jobs WHERE "gameId" = ANY(${made.games}::bigint[])`);
      await db.$executeRaw(Prisma.sql`DELETE FROM games WHERE id = ANY(${made.games}::bigint[])`);
    }
    if (made.tournaments.length > 0) await db.$executeRaw(Prisma.sql`DELETE FROM tournaments WHERE id = ANY(${made.tournaments}::bigint[])`);
    if (made.positions.length > 0) await db.$executeRaw(Prisma.sql`DELETE FROM chess_positions WHERE id = ANY(${made.positions}::bigint[])`);
    if (made.users.length > 0) {
      await db.$executeRaw(Prisma.sql`DELETE FROM user_stats WHERE "userId" = ANY(${made.users}::bigint[])`);
      await db.$executeRaw(Prisma.sql`DELETE FROM users WHERE id = ANY(${made.users}::bigint[])`);
    }
    await db.$disconnect();
    await rt.$disconnect();
  });

  it("both migrations are applied, M12 before M12v", async () => {
    const rows = await db.$queryRaw<{ name: string }[]>(Prisma.sql`
      SELECT migration_name AS name FROM _prisma_migrations
       WHERE migration_name LIKE '20261203100%' AND finished_at IS NOT NULL AND rolled_back_at IS NULL
       ORDER BY migration_name`);
    assert.deepEqual(rows.map((r) => r.name).slice(0, 2), [
      "20261203100000_m12_tournaments_admin",
      "20261203100100_m12v_validate_tournament_host_fk",
    ]);
  });

  it("the two enums exist with the plan's values", async () => {
    const rows = await db.$queryRaw<{ t: string; v: string }[]>(Prisma.sql`
      SELECT t.typname AS t, e.enumlabel AS v FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid
       WHERE t.typname IN ('TournamentVisibility', 'PositionStatus') ORDER BY t.typname, e.enumsortorder`);
    const by = (t: string) => rows.filter((r) => r.t === t).map((r) => r.v);
    assert.deepEqual(by("TournamentVisibility"), ["PUBLIC", "INVITE"]);
    assert.deepEqual(by("PositionStatus"), ["DRAFT", "PUBLISHED", "ARCHIVED"]);
  });

  it("every new column has its type, nullability and a constant default (or is nullable)", async () => {
    const rows = await db.$queryRaw<{ t: string; c: string; type: string; nullable: string; def: string | null }[]>(Prisma.sql`
      SELECT table_name AS t, column_name AS c, data_type AS type, is_nullable AS nullable, column_default AS def
        FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name IN ('tournaments', 'tournament_participants', 'games', 'game_players', 'chess_positions', 'tournament_positions')`);
    const by = new Map(rows.map((r) => [`${r.t}.${r.c}`, r]));
    for (const [t, c, type, nullable, def] of COLUMNS) {
      const r = by.get(`${t}.${c}`);
      assert.ok(r, `${t}.${c} exists`);
      assert.equal(r.type, type, `${t}.${c} type`);
      assert.equal(r.nullable, nullable, `${t}.${c} nullable`);
      assert.equal(r.def, def, `${t}.${c} default`);
      assert.ok(nullable === "YES" || def !== null || t === "tournament_positions", `${t}.${c}: NOT NULL needs a constant default`);
    }
    const lengths = await db.$queryRaw<{ c: string; n: number }[]>(Prisma.sql`
      SELECT table_name || '.' || column_name AS c, character_maximum_length AS n FROM information_schema.columns
       WHERE (table_name, column_name) IN (('tournaments','slug'), ('tournaments','inviteCode'), ('tournaments','cancelledReason'),
                                           ('tournament_positions','label'), ('tournament_positions','note'))`);
    assert.deepEqual(
      Object.fromEntries(lengths.map((l) => [l.c, l.n])),
      { "tournaments.slug": 80, "tournaments.inviteCode": 24, "tournaments.cancelledReason": 200, "tournament_positions.label": 80, "tournament_positions.note": 200 },
    );
  });

  it("legacy writers keep working with the flags off: a legacy tournament reads the M12 defaults", async () => {
    const creator = await user("m12_legacy_host");
    const t = await legacyTournament(creator, `Legacy arena ${run}`);
    const row = await db.tournament.findUniqueOrThrow({ where: { id: t.id }, include: { participants: true, positions: true } });
    assert.equal(row.slug, null);
    assert.equal(row.inviteCode, null);
    assert.equal(row.visibility, "PUBLIC");
    assert.equal(row.hostUserId, null);
    assert.deepEqual([row.participantCount, row.joinSeq, row.standingsVersion, row.startDelays], [0, 0, 0, 0]);
    assert.deepEqual(parseScoring(row.scoring), DEFAULT_SCORING);
    assert.equal(row.finalStandings, null);
    assert.deepEqual(row.positions, []);
    const p = row.participants[0]!;
    assert.deepEqual(
      [p.score, p.streak, p.fire, p.whiteCount, p.blackCount, p.joinOrder, p.finalRank, p.withdrawnAt, p.ratingAtJoin, p.lastOpponentId],
      [0, 0, false, 0, 0, null, null, null, null, null],
    );
    // The legacy leaderboard order still has its index-backed read.
    const board = await db.tournamentParticipant.findMany({ where: { tournamentId: t.id }, orderBy: [{ points: "desc" }, { wins: "desc" }] });
    assert.equal(board.length, 1);
  });

  it("a legacy tournament game (createLiveGame + the socket's finishGame as replay_realtime) still finishes and scores the legacy columns", async () => {
    const w = await user("m12_white");
    const b = await user("m12_black");
    await settleLiveGames(db, [w.id, b.id]);
    const t = await legacyTournament(w, `Legacy game arena ${run}`);
    await db.tournamentParticipant.create({ data: { tournamentId: t.id, userId: b.id } });
    const g = await createLiveGame(db, {
      mode: "TOURNAMENT",
      creatorId: w.id,
      white: { userId: w.id, name: w.name, rating: 1500 },
      black: { userId: b.id, name: b.name, rating: 1480 },
      startingFen: INITIAL_FEN,
      initialTimeSeconds: 300,
      incrementSeconds: 3,
      tournamentId: t.id,
      status: "IN_PROGRESS",
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    made.games.push(g.id);
    const out = await finishGame(rt, {
      gameId: g.id,
      moves: OPERA_UCI,
      clocksMs: [],
      plyCount: OPERA_UCI.split(" ").length,
      fen: OPERA_FINAL_FEN,
      whiteTimeMs: 200_000,
      blackTimeMs: 150_000,
      method: "checkmate",
      winner: "w",
      pgn: OPERA_PGN,
      endedAt: new Date(),
      ratings: null,
    });
    assert.equal(out.finished, true);
    const game = await db.$queryRaw<{ status: string; tpo: number | null }[]>(Prisma.sql`
      SELECT status::text AS status, "tournamentPositionOrder" AS tpo FROM games WHERE id = ${g.id}`);
    assert.deepEqual(game[0], { status: "COMPLETED", tpo: null });
    const players = await db.$queryRaw<{ color: string; tid: bigint | null; fire: boolean }[]>(Prisma.sql`
      SELECT color, "tournamentId" AS tid, "tournamentFire" AS fire FROM game_players WHERE "gameId" = ${g.id} ORDER BY color DESC`);
    assert.deepEqual(players.map((p) => [p.color, p.tid, p.fire]), [["w", t.id, false], ["b", t.id, false]]);
    const standings = await db.tournamentParticipant.findMany({ where: { tournamentId: t.id }, orderBy: { userId: "asc" } });
    const winner = standings.find((s) => s.userId === w.id)!;
    const loser = standings.find((s) => s.userId === b.id)!;
    assert.deepEqual([winner.points.toNumber(), winner.wins, winner.gamesPlayed], [1, 1, 1]);
    assert.deepEqual([loser.points.toNumber(), loser.losses, loser.gamesPlayed], [0, 1, 1]);
  });

  it("a chess position written without a status is PUBLISHED (legacy admin writes and the content seed)", async () => {
    const pos = await db.chessPosition.create({
      data: { fen: `8/8/8/4k3/8/4K3/8/8 w - - ${run.length} ${Number.parseInt(run.slice(-4), 36) % 900 + 1}`, sideToMove: "w" },
    });
    made.positions.push(pos.id);
    assert.equal(pos.status, "PUBLISHED");
    const stray = await db.$queryRaw<{ n: bigint }[]>(Prisma.sql`SELECT count(*)::bigint AS n FROM chess_positions WHERE status IS NULL`);
    assert.equal(stray[0]!.n, 0n);
  });

  it("the indexes of plan 6.2 / 6.4 exist with their predicates and column order", async () => {
    const rows = await db.$queryRaw<{ name: string; def: string }[]>(Prisma.sql`
      SELECT indexname AS name, indexdef AS def FROM pg_indexes
       WHERE schemaname = 'public' AND indexname IN ('games_tournament_live_idx', 'game_players_tournament_idx',
             'tournaments_finished_idx', 'tournament_participants_rank_idx', 'tournaments_slug_key', 'tournaments_inviteCode_key',
             'tournaments_visibility_status_scheduledStartAt_idx', 'chess_positions_status_idx', 'tournament_positions_pkey')`);
    const def = (n: string) => rows.find((r) => r.name === n)?.def ?? "";
    assert.equal(rows.length, 9);
    assert.match(def("games_tournament_live_idx"), /ON public\.games USING btree \("tournamentId"\) WHERE \(status = 'IN_PROGRESS'::"GameStatus"\)/);
    assert.match(def("game_players_tournament_idx"), /\("tournamentId", "userId"\) WHERE \("tournamentId" IS NOT NULL\)/);
    assert.match(def("tournaments_finished_idx"), /\("completedAt" DESC, id DESC\) WHERE \(status = 'COMPLETED'::"TournamentStatus"\)/);
    assert.match(def("tournament_participants_rank_idx"), /\("tournamentId", score DESC, "gamesPlayed", "joinOrder"\)/);
    assert.match(def("tournaments_slug_key"), /CREATE UNIQUE INDEX .* \(slug\)/);
    assert.match(def("tournaments_inviteCode_key"), /CREATE UNIQUE INDEX .* \("inviteCode"\)/);
    assert.match(def("tournaments_visibility_status_scheduledStartAt_idx"), /\(visibility, status, "scheduledStartAt"\)/);
    assert.match(def("chess_positions_status_idx"), /\(status\)/);
    assert.match(def("tournament_positions_pkey"), /\("tournamentId", "order"\)/);
  });

  it("slug and inviteCode are unique; NULLs (legacy rows before B7) do not collide", async () => {
    const host = await user("m12_unique");
    const a = await legacyTournament(host, `Unique A ${run}`);
    const b = await legacyTournament(host, `Unique B ${run}`);
    const slug = `unique-arena-${run}`.slice(0, 80);
    await db.tournament.update({ where: { id: a.id }, data: { slug, inviteCode: `Q${run}`.slice(0, 8).toUpperCase() } });
    await assert.rejects(db.tournament.update({ where: { id: b.id }, data: { slug } }), /Unique constraint/);
    await assert.rejects(db.tournament.update({ where: { id: b.id }, data: { inviteCode: `Q${run}`.slice(0, 8).toUpperCase() } }), /Unique constraint/);
    const nulls = await db.tournament.count({ where: { id: { in: [b.id] }, slug: null, inviteCode: null } });
    assert.equal(nulls, 1);
  });

  it("the host FK is validated (m12v) and ON DELETE SET NULL; positions cascade with the tournament and outlive the chess position", async () => {
    const fks = await db.$queryRaw<{ conname: string; convalidated: boolean; del: string }[]>(Prisma.sql`
      SELECT conname, convalidated, confdeltype::text AS del FROM pg_constraint
       WHERE conname IN ('tournaments_hostUserId_fkey', 'tournament_positions_tournamentId_fkey', 'tournament_positions_chessPositionId_fkey')
       ORDER BY conname`);
    assert.deepEqual(
      fks.map((f) => [f.conname, f.convalidated, f.del]),
      [
        ["tournament_positions_chessPositionId_fkey", true, "n"],
        ["tournament_positions_tournamentId_fkey", true, "c"],
        ["tournaments_hostUserId_fkey", true, "n"],
      ],
    );

    const creator = await user("m12_creator");
    const host = await makeUser(db, "m12_host");
    const t = await legacyTournament(creator, `Hosted arena ${run}`);
    await db.tournament.update({ where: { id: t.id }, data: { hostUserId: host.id } });
    await assert.rejects(db.tournament.update({ where: { id: t.id }, data: { hostUserId: -1n } }), /Foreign key constraint/);
    await db.$executeRaw(Prisma.sql`DELETE FROM user_stats WHERE "userId" = ${host.id}`);
    await db.$executeRaw(Prisma.sql`DELETE FROM users WHERE id = ${host.id}`);
    const after = await db.tournament.findUniqueOrThrow({ where: { id: t.id }, select: { hostUserId: true, createdByUserId: true } });
    assert.deepEqual(after, { hostUserId: null, createdByUserId: creator.id }, "a deleted host leaves the arena");

    const pos = await db.chessPosition.create({
      data: { fen: `8/8/8/3k4/8/3K4/8/8 b - - ${run.length} ${Number.parseInt(run.slice(-4), 36) % 900 + 1}`, sideToMove: "b", title: "Opposition" },
    });
    await db.tournamentPosition.createMany({
      data: [
        { tournamentId: t.id, order: 0, chessPositionId: pos.id, fen: pos.fen, label: "Opposition", note: "Black to move" },
        { tournamentId: t.id, order: 1, chessPositionId: null, fen: INITIAL_FEN, label: "Standard start" },
      ],
    });
    await assert.rejects(
      db.tournamentPosition.create({ data: { tournamentId: t.id, order: 1, fen: INITIAL_FEN, label: "Duplicate slot" } }),
      /Unique constraint/,
    );
    await db.chessPosition.delete({ where: { id: pos.id } });
    const kept = await db.tournamentPosition.findMany({ where: { tournamentId: t.id }, orderBy: { order: "asc" } });
    assert.deepEqual(kept.map((k) => [k.order, k.chessPositionId, k.label]), [[0, null, "Opposition"], [1, null, "Standard start"]]);
    assert.equal(kept[0]!.fen, pos.fen, "the FEN snapshot survives the position");
    await db.tournament.delete({ where: { id: t.id } });
    made.tournaments.splice(made.tournaments.indexOf(t.id), 1);
    assert.equal(await db.tournamentPosition.count({ where: { tournamentId: t.id } }), 0, "positions cascade");
  });

  describe("replay_realtime grants (scripts/roles/socket.p12.sql)", { skip: roleSeparate ? false : "TEST_REALTIME_DATABASE_URL not set to the socket role" }, () => {
    it("reads the arena, bumps standingsVersion, scores participants and game_players", async () => {
      const w = await user("m12_rt_w");
      const t = await legacyTournament(w, `Grant arena ${run}`);
      const read = await rt.$queryRaw<{ slug: string | null; v: number; scoring: unknown }[]>(Prisma.sql`
        SELECT id, "referenceId", slug, name, status, visibility, "scheduledStartAt", "lobbyOpensAt", "startedAt", "endsAt",
               "lateJoinUntil", "durationMinutes", "initialTimeSeconds", "incrementSeconds", "participantCount",
               "standingsVersion" AS v, scoring, "finalizedAt"
          FROM tournaments WHERE id = ${t.id}`);
      assert.equal(read.length, 1);
      assert.deepEqual(parseScoring(read[0]!.scoring), DEFAULT_SCORING);
      const bumped = await rt.$executeRaw(Prisma.sql`
        UPDATE tournaments SET "standingsVersion" = "standingsVersion" + 1, "updatedAt" = now() WHERE id = ${t.id}`);
      assert.equal(bumped, 1);
      const scored = await rt.$executeRaw(Prisma.sql`
        UPDATE tournament_participants SET score = score + 2, streak = streak + 1, fire = false, "whiteCount" = "whiteCount" + 1,
               "lastOpponentId" = ${w.id}, "gamesPlayed" = "gamesPlayed" + 1
         WHERE "tournamentId" = ${t.id} AND "userId" = ${w.id}`);
      assert.equal(scored, 1);
      const pos = await rt.$queryRaw<{ o: number | null }[]>(Prisma.sql`
        SELECT "tournamentPositionOrder" AS o FROM games WHERE "tournamentId" = ${t.id} LIMIT 1`);
      assert.deepEqual(pos, []);
      const handle = await rt.$queryRaw<{ username: string | null }[]>(Prisma.sql`SELECT username FROM users WHERE id = ${w.id}`);
      assert.equal(handle.length, 1);
      const gp = await rt.$executeRaw(Prisma.sql`
        UPDATE game_players SET "tournamentPoints" = "tournamentPoints", "tournamentFire" = "tournamentFire" WHERE "tournamentId" = ${t.id}`);
      assert.equal(gp, 0);
    });

    it("is refused the invite code, the frozen results, lifecycle writes, inserts, tournament_positions and emails", async () => {
      const w = await user("m12_rt_deny");
      const t = await legacyTournament(w, `Denied arena ${run}`);
      await assert.rejects(rt.$queryRaw(Prisma.sql`SELECT "inviteCode" FROM tournaments WHERE id = ${t.id}`), PERMISSION_DENIED);
      await assert.rejects(rt.$queryRaw(Prisma.sql`SELECT "finalStandings" FROM tournaments WHERE id = ${t.id}`), PERMISSION_DENIED);
      await assert.rejects(rt.$queryRaw(Prisma.sql`SELECT "hostUserId" FROM tournaments WHERE id = ${t.id}`), PERMISSION_DENIED);
      await assert.rejects(rt.$executeRaw(Prisma.sql`UPDATE tournaments SET status = 'ACTIVE' WHERE id = ${t.id}`), PERMISSION_DENIED);
      await assert.rejects(rt.$executeRaw(Prisma.sql`UPDATE tournaments SET scoring = '{}'::jsonb WHERE id = ${t.id}`), PERMISSION_DENIED);
      await assert.rejects(
        rt.$executeRaw(Prisma.sql`INSERT INTO tournaments ("referenceId", name, mode, "initialTimeSeconds", "incrementSeconds", "durationMinutes", "updatedAt")
                                  VALUES (${`rt${run}`}, 'x', 'FREE', 60, 0, 10, now())`),
        PERMISSION_DENIED,
      );
      await assert.rejects(rt.$queryRaw(Prisma.sql`SELECT fen FROM tournament_positions WHERE "tournamentId" = ${t.id}`), PERMISSION_DENIED);
      await assert.rejects(rt.$executeRaw(Prisma.sql`DELETE FROM tournament_participants WHERE "tournamentId" = ${t.id}`), PERMISSION_DENIED);
      await assert.rejects(rt.$queryRaw(Prisma.sql`SELECT email FROM users WHERE id = ${w.id}`), PERMISSION_DENIED);
    });
  });

  it("the p12-admin persona writes the ADMIN role on a local Postgres only; every reset puts it back to USER", async () => {
    const u = await user("m12_persona");
    const email = (await db.$queryRaw<{ email: string }[]>(Prisma.sql`SELECT email FROM users WHERE id = ${u.id}`))[0]!.email;
    const role = async () => (await db.$queryRaw<{ r: string }[]>(Prisma.sql`SELECT role::text AS r FROM users WHERE id = ${u.id}`))[0]!.r;

    await assert.rejects(writeP12Persona(db, email, "p12-admin", { slot: 1, targetHost: "ep-x.us-east-1.aws.neon.tech" }), /local Postgres only/);
    await assert.rejects(writeP12Persona(db, email, "p12-admin", { slot: 18, targetHost: "127.0.0.1" }), /staging seed/);
    await assert.rejects(writeP12Persona(db, email, "p12-admin", { slot: "S", targetHost: "127.0.0.1" }), /pool users 1-4 only/);
    await assert.rejects(writeP12Persona(db, "e2e-playera+clerk_test@chessbattle.dev", "p12-admin", { slot: 1, targetHost: "127.0.0.1" }), /shared e2e user/);
    assert.equal(await role(), "USER", "a refused write changes nothing");

    const report = await writeP12Persona(db, email, "p12-admin", { slot: 3, targetHost: "127.0.0.1" });
    assert.deepEqual([report.persona, report.userId, report.userRef, report.role], ["p12-admin", u.id, u.ref, "ADMIN"]);
    assert.equal(await role(), "ADMIN");
    await writeP12Persona(db, email, "p12-admin", { slot: 3, targetHost: "127.0.0.1" });
    assert.equal(await role(), "ADMIN", "idempotent");

    assert.deepEqual(await clearP12State(db, email), { roleReset: true });
    assert.equal(await role(), "USER");
    assert.deepEqual(await clearP12State(db, email), { roleReset: false }, "a second clear changes nothing");

    await writeP12Persona(db, email, "p12-lapsed", { slot: 3, targetHost: "127.0.0.1" });
    assert.equal(await role(), "USER");
    await assert.rejects(clearP12State(db, `nobody-${run}@test.invalid`), /no users row/);
  });
});

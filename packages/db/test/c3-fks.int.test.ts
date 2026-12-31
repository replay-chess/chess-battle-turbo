/**
 * C3 + C3v against a real Postgres after `prisma migrate deploy` (phase-10 plan 6.7, 12.3 `c3-fks.int.test.ts`):
 * the four user FKs are ON DELETE SET NULL and validated, and deleting a member keeps what another member owns.
 *
 *   a finished game U vs O, written by the socket's own functions (createMatchedGame + finishGame replaying the Opera
 *   game, as replay_realtime when TEST_REALTIME_DATABASE_URL is set) → after DELETE FROM users U: the game exists with
 *   creatorId NULL and whitePlayerId NULL, O's game_players row is intact, U's own row is gone (O's row keeps its
 *   opponentUserId: that column has no FK, so WP5's deletion transaction clears it in its anonymise step)
 *   a COMPLETED tournament U hosted with U and O as participants → createdByUserId NULL, U's standings row kept with
 *   userId NULL (its displayName snapshot, written first as the deletion transaction does), O's row untouched
 *
 * The full deletion transaction (anonymised names, solo games removed, reports, consent) is WP5's
 * account-deletion.int.test.ts; this file proves the schema step it relies on. Skipped unless TEST_DATABASE_URL is set.
 * A local Postgres only: it deletes the users it creates.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { Prisma, PrismaClient } from "#generated";
import { INITIAL_FEN } from "../src/games";
import { createMatchedGame, finishGame } from "../src/live";
import { OPERA_FINAL_FEN, OPERA_UCI, REALTIME_URL, TEST_URL, assertLocalTestUrl, makeUser, settleLiveGames } from "./helpers";

const OPERA_PGN =
  "1. e4 e5 2. Nf3 d6 3. d4 Bg4 4. dxe5 Bxf3 5. Qxf3 dxe5 6. Bc4 Nf6 7. Qb3 Qe7 8. Nc3 c6 9. Bg5 b5 10. Nxb5 cxb5 " +
  "11. Bxb5+ Nbd7 12. O-O-O Rd8 13. Rxd7 Rxd7 14. Rd1 Qe6 15. Bxd7+ Nxd7 16. Qb8+ Nxb8 17. Rd8# 1-0";

const FKS = [
  ["games", "games_creatorId_fkey"],
  ["games", "games_opponentId_fkey"],
  ["tournaments", "tournaments_createdByUserId_fkey"],
  ["tournament_participants", "tournament_participants_userId_fkey"],
] as const;

describe("C3: user FKs SET NULL (Postgres)", { skip: TEST_URL ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: PrismaClient;
  let rt: PrismaClient;

  before(() => {
    assertLocalTestUrl(TEST_URL!);
    assertLocalTestUrl(REALTIME_URL!);
    db = new PrismaClient({ datasourceUrl: TEST_URL });
    rt = new PrismaClient({ datasourceUrl: REALTIME_URL });
  });
  after(async () => {
    await db.$disconnect();
    await rt.$disconnect();
  });

  it("the four FKs are ON DELETE SET NULL, validated, and their columns nullable", async () => {
    const rows = await db.$queryRaw<{ conname: string; convalidated: boolean; confdeltype: string }[]>(Prisma.sql`
      SELECT conname, convalidated, confdeltype::text AS confdeltype FROM pg_constraint
       WHERE conname IN (${Prisma.join(FKS.map(([, c]) => c))})`);
    assert.equal(rows.length, 4);
    for (const r of rows) {
      assert.equal(r.confdeltype, "n", `${r.conname} is ON DELETE SET NULL`);
      assert.equal(r.convalidated, true, `${r.conname} validated by C3v`);
    }
    const cols = await db.$queryRaw<{ table_name: string; column_name: string; is_nullable: string }[]>(Prisma.sql`
      SELECT table_name, column_name, is_nullable FROM information_schema.columns
       WHERE (table_name, column_name) IN (('games','creatorId'), ('tournaments','createdByUserId'), ('tournament_participants','userId'))`);
    assert.equal(cols.length, 3);
    for (const c of cols) assert.equal(c.is_nullable, "YES", `${c.table_name}.${c.column_name}`);
  });

  it("deleting a member keeps the opponent's game (creatorId NULL) and finished standings (userId NULL)", async () => {
    const u = await makeUser(db, "c3_deleted");
    const o = await makeUser(db, "c3_opponent");
    await settleLiveGames(db, [u.id, o.id]);
    const startsAt = new Date(Math.floor(Date.now() / 1000) * 1000 + 3000);
    const created = await createMatchedGame(rt, {
      white: { userId: u.id, name: u.name, rating: 1400 },
      black: { userId: o.id, name: o.name, rating: 1380 },
      initialSeconds: 300,
      incrementSeconds: 3,
      startingFen: INITIAL_FEN,
      ratedEligible: false,
      startsAt,
      joinDeadline: new Date(startsAt.getTime() + 15_000),
    });
    assert.equal(created.created, true, "the matched game was created");
    assert.equal(created.players, 2);
    const gameId = created.id;
    const endedAt = new Date();
    await finishGame(rt, {
      gameId,
      moves: OPERA_UCI,
      clocksMs: [],
      plyCount: OPERA_UCI.split(" ").length,
      fen: OPERA_FINAL_FEN,
      whiteTimeMs: 200_000,
      blackTimeMs: 150_000,
      method: "checkmate",
      winner: "w",
      pgn: OPERA_PGN,
      endedAt,
      ratings: null,
    });
    const before = await db.$queryRaw<{ creatorId: bigint | null; status: string }[]>(Prisma.sql`
      SELECT "creatorId", status::text AS status FROM games WHERE id = ${gameId}`);
    assert.equal(before[0]?.creatorId, u.id, "the deleted member created the game");
    assert.equal(before[0]?.status, "COMPLETED");

    const t = await db.tournament.create({
      data: {
        name: `C3 cup ${u.ref}`,
        mode: "FREE",
        status: "COMPLETED",
        initialTimeSeconds: 180,
        incrementSeconds: 2,
        durationMinutes: 30,
        createdByUserId: u.id,
        completedAt: endedAt,
        participants: {
          create: [
            { userId: u.id, points: new Prisma.Decimal(1), wins: 1, gamesPlayed: 1 },
            { userId: o.id, points: new Prisma.Decimal(0), losses: 1, gamesPlayed: 1 },
          ],
        },
      },
      select: { id: true },
    });
    // The deletion transaction's anonymise step (plan 8.12 c) runs before the user row goes.
    await db.$executeRaw(Prisma.sql`
      UPDATE tournament_participants SET "displayName" = 'Deleted player' WHERE "tournamentId" = ${t.id} AND "userId" = ${u.id}`);

    await db.$executeRaw(Prisma.sql`DELETE FROM users WHERE id = ${u.id}`);

    const game = await db.$queryRaw<{ creatorId: bigint | null; opponentId: bigint | null; whitePlayerId: bigint | null; blackPlayerId: bigint | null; status: string }[]>(Prisma.sql`
      SELECT "creatorId", "opponentId", "whitePlayerId", "blackPlayerId", status::text AS status FROM games WHERE id = ${gameId}`);
    assert.equal(game.length, 1, "the opponent's game survives");
    assert.equal(game[0]!.creatorId, null);
    assert.equal(game[0]!.whitePlayerId, null);
    assert.equal(game[0]!.blackPlayerId, o.id);
    assert.equal(game[0]!.status, "COMPLETED");
    const players = await db.$queryRaw<{ userId: bigint; opponentUserId: bigint | null; result: string | null }[]>(Prisma.sql`
      SELECT "userId", "opponentUserId", result::text AS result FROM game_players WHERE "gameId" = ${gameId}`);
    assert.deepEqual(players.map((p) => p.userId), [o.id], "only the opponent's side remains");
    assert.equal(players[0]!.result, "LOSS");
    // game_players."opponentUserId" carries no foreign key (P2, M2): C3 does not touch it, so the deletion transaction
    // must clear it in its anonymise step (plan 8.12 c, WP5: the same UPDATE that writes "opponentName").
    assert.equal(players[0]!.opponentUserId, u.id, "no FK: the deleted member's id stays until WP5's anonymise step clears it");
    const fk = await db.$queryRaw<{ n: number }[]>(Prisma.sql`
      SELECT count(*)::int AS n FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY(c.conkey)
       WHERE c.conrelid = 'game_players'::regclass AND c.contype = 'f' AND a.attname = 'opponentUserId'`);
    assert.equal(fk[0]!.n, 0);

    const tour = await db.tournament.findUnique({ where: { id: t.id }, select: { createdByUserId: true, participants: { select: { userId: true, displayName: true, points: true } } } });
    assert.ok(tour, "the hosted tournament survives");
    assert.equal(tour.createdByUserId, null);
    const rows = tour.participants.sort((a, b) => Number(b.points) - Number(a.points));
    assert.equal(rows.length, 2);
    assert.equal(rows[0]!.userId, null, "the winner's standings row is kept, unlinked");
    assert.equal(rows[0]!.displayName, "Deleted player");
    assert.equal(rows[1]!.userId, o.id);

    // Clean up the survivors (owner rows of this test only).
    await db.tournament.delete({ where: { id: t.id } });
    await db.$executeRaw(Prisma.sql`DELETE FROM users WHERE id = ${o.id}`);
  });
});

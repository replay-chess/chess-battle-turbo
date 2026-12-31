/**
 * getLiveGameFor's statement (lib/play/live-game.ts, used by lib/data/play.ts) against a real Postgres after
 * `prisma migrate deploy`, with games written by P2's own writer (`createLiveGame`):
 * a live FRIEND or ONLINE game makes the member busy (both players, their colour and the opponent's name, newest
 * first); a waiting invite counts until it expires; bot games, finished games and other members' games never do. An
 * index on the open statuses serves it.
 *
 * Skipped unless TEST_DATABASE_URL is set. A throwaway Docker Postgres ONLY (it creates and deletes its own users and
 * games): never Neon, never production.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { PrismaClient } from "@repo/db";
import { createLiveGame, type CreateLiveGameInput } from "@repo/db/games";
import { rawDb } from "@/lib/games/snapshot.server";
import { liveGameSql, readLiveGameFor } from "./live-game";

const url = process.env.TEST_DATABASE_URL;
const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const HOUR = 3_600_000;

describe("getLiveGameFor (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: PrismaClient;
  const run = Date.now().toString(36);
  const ids: Record<"a" | "b" | "c" | "d", bigint> = {} as never;
  const names: Record<"a" | "b" | "c" | "d", string> = { a: `Live A ${run}`, b: `Live B ${run}`, c: `Live C ${run}`, d: `Live D ${run}` };

  const side = (who: keyof typeof ids) => ({ userId: ids[who], name: names[who], rating: 1500 });
  const game = (input: Partial<CreateLiveGameInput> & Pick<CreateLiveGameInput, "mode" | "creatorId" | "white" | "black">, now = new Date()) =>
    createLiveGame(rawDb(db), {
      startingFen: START,
      initialTimeSeconds: 300,
      incrementSeconds: 3,
      expiresAt: new Date(now.getTime() + HOUR),
      now,
      ...input,
    });
  const live = (who: keyof typeof ids, now = new Date()) => readLiveGameFor(rawDb(db), ids[who], now);

  before(async () => {
    db = new PrismaClient({ datasourceUrl: url });
    for (const who of ["a", "b", "c", "d"] as const) {
      const u = await db.user.create({
        data: { googleId: `user_live_${who}_${run}`, email: `live-${who}-${run}@example.test`, name: names[who], code: `L${who}${run.slice(-4)}`.toUpperCase() },
        select: { id: true },
      });
      ids[who] = u.id;
    }
  });

  after(async () => {
    const all = Object.values(ids);
    await db.game.deleteMany({ where: { OR: [{ whitePlayerId: { in: all } }, { blackPlayerId: { in: all } }, { creatorId: { in: all } }] } });
    await db.user.deleteMany({ where: { id: { in: all } } });
    await db.$disconnect();
  });

  it("a member with no game is free", async () => {
    assert.equal(await live("a"), null);
  });

  it("bot games never block", async () => {
    await game({ mode: "BOT", creatorId: ids.a, white: side("a"), black: null, bot: { elo: 1200 }, studySeconds: 0 });
    assert.equal(await live("a"), null);
  });

  it("a live friend game makes both players busy, each with their colour and the opponent's name", async () => {
    const g = await game({ mode: "FRIEND", creatorId: ids.a, white: side("a"), black: side("b"), status: "IN_PROGRESS" });
    assert.deepEqual(await live("a"), { ref: g.ref, mode: "FRIEND", status: "IN_PROGRESS", color: "w", opponentName: names.b });
    assert.deepEqual(await live("b"), { ref: g.ref, mode: "FRIEND", status: "IN_PROGRESS", color: "b", opponentName: names.a });
    assert.equal(await live("c"), null, "another member's game");
  });

  it("the newest live game wins (an ONLINE game created later)", async () => {
    const later = new Date(Date.now() + 1000);
    const g = await game({ mode: "ONLINE", creatorId: ids.c, white: side("c"), black: side("a"), status: "IN_PROGRESS" }, later);
    const a = await live("a", later);
    assert.equal(a?.ref, g.ref);
    assert.equal(a?.mode, "ONLINE");
    assert.equal(a?.color, "b");
    assert.equal(a?.opponentName, names.c);
  });

  it("a finished game no longer counts", async () => {
    const g = await game({ mode: "FRIEND", creatorId: ids.d, white: side("d"), black: side("c"), status: "IN_PROGRESS" });
    assert.equal((await live("d"))?.ref, g.ref);
    await db.game.update({ where: { referenceId: g.ref }, data: { status: "COMPLETED", completedAt: new Date() } });
    assert.equal(await live("d"), null);
  });

  it("a waiting invite counts until it expires, and an IN_PROGRESS game counts whatever its expiresAt", async () => {
    const now = new Date();
    const waiting = await game({ mode: "FRIEND", creatorId: ids.d, white: null, black: side("d") }, now);
    assert.deepEqual(await live("d", now), { ref: waiting.ref, mode: "FRIEND", status: "WAITING_FOR_OPPONENT", color: "b", opponentName: null });
    assert.equal(await live("d", new Date(now.getTime() + 2 * HOUR)), null, "expired invite");
    const queued = await game({ mode: "ONLINE", creatorId: ids.d, white: side("d"), black: side("b"), status: "IN_PROGRESS", expiresAt: new Date(now.getTime() - 60_000) }, new Date(now.getTime() + 1000));
    assert.equal((await live("d", new Date(now.getTime() + 2 * HOUR)))?.ref, queued.ref);
  });

  // With the real archive (402 finished games) and these live ones the planner reads the open statuses through
  // `games_open_idx` (the partial index) or `games_status_idx` (equal cost here; both bounded by the live set), never a
  // scan of the archive.
  it("an index on the open statuses serves the read, never a scan of the archive", async () => {
    await db.$executeRawUnsafe("ANALYZE games");
    const sql = liveGameSql(ids.a, new Date());
    const explain = (rows: { "QUERY PLAN": string }[]) => rows.map((r) => r["QUERY PLAN"]).join("\n");
    // The planner's own choice: never a Seq Scan. Which index it takes depends on the data: on a database other suites
    // fill with open games at the same time (CI's `pnpm -r test:int`), a member with two games is read cheaper through
    // the per-player indexes (a bitmap OR of games_white_player_idx / games_black_player_idx), which is no archive scan.
    const natural = explain(await db.$queryRawUnsafe(`EXPLAIN ${sql.text}`, ...sql.values));
    assert.doesNotMatch(natural, /Seq Scan/);
    // The open-status index serves the read on its own (the hot-query gates' convention: plan types switched off so a
    // small database still proves the index path).
    const forced = await db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL enable_bitmapscan = off");
      await tx.$executeRawUnsafe("SET LOCAL enable_seqscan = off");
      return explain(await tx.$queryRawUnsafe(`EXPLAIN ${sql.text}`, ...sql.values));
    });
    assert.match(forced, /Index Scan using games_(open|status)_idx on games/);
    assert.doesNotMatch(forced, /Seq Scan/);
  });
});

/**
 * regression: staging M7 (fix-b) — one live game per player on the legacy paths (play-hub-v3 off) against a real
 * Postgres after `prisma migrate deploy`, with games written by P2's own writer (`createLiveGame`):
 *   - `readPlayingGames` (lib/play/live-game.ts): only IN_PROGRESS human games make a member busy (bot games and one's
 *     own waiting invite never do; `exceptGameId` leaves the game being joined out);
 *   - the legacy friend join (`joinLegacyInvite`): a joiner who is playing → busy + their game; a creator who is
 *     playing → busy; the invite stays WAITING; a free pair joins;
 *   - the legacy matchmaker (`createMatchRequest`): a member who is playing cannot search (AlreadyInGameError + the
 *     game); a searching member who started a game meanwhile is never paired.
 *
 * Skipped unless TEST_DATABASE_URL is set. A throwaway Docker Postgres ONLY (it creates and deletes its own users and
 * games): never Neon, never production.
 */
import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { PrismaClient } from "@repo/db";
import { createLiveGame, type CreateLiveGameInput } from "@repo/db/games";
import { rawDb } from "@/lib/games/snapshot.server";
import { readPlayingGames } from "./live-game";

const url = process.env.TEST_DATABASE_URL;
if (url) {
  const host = new URL(url).hostname;
  if (!["localhost", "127.0.0.1", "::1", "postgres"].includes(host)) throw new Error(`refusing to run against ${host}: local Postgres only`);
  process.env.DATABASE_URL = url; // lib/prisma (used by the legacy matchmaker) reads it on first use
}
const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
const HOUR = 3_600_000;
const WHO = ["a", "b", "c", "d", "e", "f"] as const;
type Who = (typeof WHO)[number];

describe("one live game per player: legacy paths (Postgres)", { skip: url ? false : "TEST_DATABASE_URL not set" }, () => {
  let db: PrismaClient;
  const run = Date.now().toString(36);
  const ids = {} as Record<Who, bigint>;
  const refs = {} as Record<Who, string>;
  const name = (w: Who) => `Legacy ${w.toUpperCase()} ${run}`;
  const side = (w: Who) => ({ userId: ids[w], name: name(w), rating: 1500 });
  const game = (input: Partial<CreateLiveGameInput> & Pick<CreateLiveGameInput, "mode" | "creatorId" | "white" | "black">) =>
    createLiveGame(rawDb(db), { startingFen: START, initialTimeSeconds: 300, incrementSeconds: 3, expiresAt: new Date(Date.now() + HOUR), ...input });
  const statusOf = async (ref: string) => (await db.game.findUniqueOrThrow({ where: { referenceId: ref }, select: { status: true } })).status;

  before(async () => {
    db = new PrismaClient({ datasourceUrl: url });
    for (const w of WHO) {
      const u = await db.user.create({
        data: { googleId: `user_legacy_${w}_${run}`, email: `legacy-${w}-${run}@example.test`, name: name(w), code: `G${w}${run.slice(-4)}`.toUpperCase() },
        select: { id: true, referenceId: true },
      });
      ids[w] = u.id;
      refs[w] = u.referenceId;
    }
  });

  after(async () => {
    const all = Object.values(ids);
    await db.matchmakingQueue.deleteMany({ where: { userId: { in: all } } });
    await db.game.deleteMany({ where: { OR: [{ whitePlayerId: { in: all } }, { blackPlayerId: { in: all } }, { creatorId: { in: all } }] } });
    await db.user.deleteMany({ where: { id: { in: all } } });
    await db.$disconnect();
    const { prisma } = await import("@/lib/prisma");
    await prisma.$disconnect();
  });

  it("readPlayingGames: only games in progress count (not bot games, not one's own waiting invite)", async () => {
    await game({ mode: "BOT", creatorId: ids.a, white: side("a"), black: null, bot: { elo: 1200 }, studySeconds: 0 });
    const invite = await game({ mode: "FRIEND", creatorId: ids.a, white: side("a"), black: null });
    assert.deepEqual(await readPlayingGames(rawDb(db), [ids.a]), []);
    const g = await game({ mode: "ONLINE", creatorId: ids.b, white: side("b"), black: side("c"), status: "IN_PROGRESS" });
    assert.deepEqual(await readPlayingGames(rawDb(db), [ids.a, ids.b, ids.c]), [
      { userId: ids.b, ref: g.ref },
      { userId: ids.c, ref: g.ref },
    ]);
    assert.deepEqual(await readPlayingGames(rawDb(db), [ids.b], g.id), [], "the excepted game is left out");
    await db.game.update({ where: { referenceId: g.ref }, data: { status: "COMPLETED", completedAt: new Date() } });
    await db.game.update({ where: { referenceId: invite.ref }, data: { status: "CANCELLED" } });
  });

  it("legacy join: a joiner who is playing gets their game back; a creator who is playing refuses; a free pair joins", async () => {
    const { joinLegacyInvite } = await import("@/lib/games/legacy-join.server");
    const invite = await game({ mode: "FRIEND", creatorId: ids.d, white: side("d"), black: null });
    const busyGame = await game({ mode: "FRIEND", creatorId: ids.e, white: side("e"), black: side("f"), status: "IN_PROGRESS" });

    const byBusyJoiner = await joinLegacyInvite(db, { gameId: invite.id, creatorId: ids.d, ref: invite.ref, me: side("e") });
    assert.deepEqual(byBusyJoiner, { kind: "busy", who: "me", gameRef: busyGame.ref });
    assert.equal(await statusOf(invite.ref), "WAITING_FOR_OPPONENT", "nothing joined");

    // The creator started playing elsewhere while the invite waited.
    const creatorGame = await game({ mode: "ONLINE", creatorId: ids.d, white: side("d"), black: side("c"), status: "IN_PROGRESS" });
    const toBusyCreator = await joinLegacyInvite(db, { gameId: invite.id, creatorId: ids.d, ref: invite.ref, me: side("a") });
    assert.deepEqual(toBusyCreator, { kind: "busy", who: "creator" });
    assert.equal(await statusOf(invite.ref), "WAITING_FOR_OPPONENT");

    await db.game.update({ where: { referenceId: creatorGame.ref }, data: { status: "COMPLETED", completedAt: new Date() } });
    const joined = await joinLegacyInvite(db, { gameId: invite.id, creatorId: ids.d, ref: invite.ref, me: side("a") });
    assert.equal(joined.kind, "joined");
    assert.equal(await statusOf(invite.ref), "IN_PROGRESS");
    const again = await joinLegacyInvite(db, { gameId: invite.id, creatorId: ids.d, ref: invite.ref, me: side("b") });
    assert.notEqual(again.kind, "joined", "a second joiner never gets the same seat");
    await db.game.updateMany({ where: { referenceId: { in: [invite.ref, busyGame.ref] } }, data: { status: "COMPLETED", completedAt: new Date() } });
  });

  it("legacy matchmaker: no search while playing; a member who started a game meanwhile is never paired", async () => {
    const { createMatchRequest, AlreadyInGameError } = await import("@/lib/services/matchmaking");
    const g = await game({ mode: "FRIEND", creatorId: ids.e, white: side("e"), black: side("f"), status: "IN_PROGRESS" });
    await assert.rejects(
      createMatchRequest({ userReferenceId: refs.e, initialTimeSeconds: 187, incrementSeconds: 0 }),
      (err: unknown) => err instanceof AlreadyInGameError && err.gameRef === g.ref,
    );
    assert.equal(await db.matchmakingQueue.count({ where: { userId: ids.e } }), 0, "no queue entry written");

    // C searches (no one else at this odd time control), then starts a friend game; B's search must not pair with C.
    const c = await createMatchRequest({ userReferenceId: refs.c, initialTimeSeconds: 187, incrementSeconds: 0 });
    assert.equal(c.immediateMatch, undefined);
    const cGame = await game({ mode: "FRIEND", creatorId: ids.c, white: side("c"), black: side("d"), status: "IN_PROGRESS" });
    const b = await createMatchRequest({ userReferenceId: refs.b, initialTimeSeconds: 187, incrementSeconds: 0 });
    assert.equal(b.immediateMatch, undefined, "C is playing: not paired");
    const cLive = await db.game.count({ where: { status: "IN_PROGRESS", OR: [{ whitePlayerId: ids.c }, { blackPlayerId: ids.c }] } });
    assert.equal(cLive, 1, "C is in exactly one live game");
    await db.game.updateMany({ where: { referenceId: { in: [g.ref, cGame.ref] } }, data: { status: "COMPLETED", completedAt: new Date() } });
  });
});

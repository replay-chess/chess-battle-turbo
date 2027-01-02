// Search exclusivity and maintenance (phase-12 plan D12-16, §8.13, §12.1 exclusivity row), the find_match refusals
// from the token's claims, and the engine-off switch (interface check D-E), on an in-process socket server with a stub
// web and in-memory participants. The Postgres-backed flows are test/tournaments.int.test.ts.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { signInternal, parseKeyRing } from "@repo/contracts/internal/auth";
import type { SystemNoticeV1 } from "@repo/contracts/http/system";
import { ROOM } from "@repo/contracts/socket/rooms";
import type { QueueStore } from "../../src/queue/store";
import { applyNotice } from "../../src/system/notice";
import { cmd, connect, delay, record, startServer, until, user, waitFor, type User } from "../helpers";
import { MemoryTournamentStore, SLUG, StubWeb, participant, scheduleItem, startArenaServer, type ArenaServer } from "./support";

const WEB_KEY = randomBytes(32).toString("base64");
const INTERNAL = `web:${WEB_KEY}`;
const R = { blitz: [1184, 80, 12] as [number, number, number] };

function queueStore(users: Map<string, User>): QueueStore {
  return {
    async identity(ref) {
      const u = users.get(ref);
      return u ? { userId: u.id, avatarUrl: null, rows: [], blocks: new Set() } : null;
    },
    async createMatchedGame() {
      throw new Error("not in this test");
    },
    async abortUnannounced() {
      return false;
    },
    prewarm() {},
    async blocks() {
      return new Set();
    },
    lastStatementAt: () => null,
  };
}

function notice(): SystemNoticeV1 {
  const now = Date.now();
  return {
    v: 1,
    id: "2026-12-06-db-move",
    mode: "active",
    startsAt: new Date(now - 60_000).toISOString(),
    endsAt: new Date(now + 30 * 60_000).toISOString(),
    message: "We’re moving games to faster servers.",
    affects: ["online"],
  };
}

describe("arena search exclusivity, refusals and maintenance (engine on)", () => {
  const vera = user("vera_b");
  const owl = user("knightowl_88");
  const outsider = user("outsider");
  const users = new Map([vera, owl, outsider].map((u) => [u.ref, u]));
  const web = new StubWeb();
  let server: ArenaServer;
  const now = Date.now();
  const live = scheduleItem({ status: "active", startsAtMs: now - 10 * 60_000, endsAtMs: now + 50 * 60_000 });
  const second = scheduleItem({ slug: "monday-blitz-arena-k2m", status: "active", startsAtMs: now - 5 * 60_000, endsAtMs: now + 55 * 60_000 });
  const lobby = scheduleItem({ slug: "friday-night-arena-z9a", startsAtMs: now + 30 * 60_000 });

  before(async () => {
    for (const u of users.values()) web.users.set(u.ref, u);
    web.items = [live, second, lobby];
    // Participants of every arena: vera and owl (not the outsider).
    const store = new MemoryTournamentStore([participant(vera, { joinOrder: 1 }), participant(owl, { joinOrder: 2 })], 0);
    server = await startArenaServer({ web, store, env: { INTERNAL_API_SECRET: INTERNAL }, queueStore: queueStore(users) });
    await server.handle.arena!.start();
  });

  after(async () => {
    await server.close();
  });

  test("find_match: the pool entry comes from the token and the mirror, with no HTTP call", async () => {
    const { socket } = await connect(server.url, vera, { r: R });
    const ack = await cmd(socket, "tournament:find_match", { slug: SLUG });
    assert.equal(ack.ok, true);
    const entry = server.handle.arena!.searchOf(SLUG, vera.ref)!;
    assert.deepEqual([entry.rating, entry.since], [1184, ack.since], "rating from the token's r claim");
    assert.equal(web.count("pairings"), 0, "no INT-10 with one searcher");
    assert.deepEqual(web.calls.map((c) => c.op), ["schedule"], "no HTTP call per search");
    const again = await connect(server.url, vera, { r: R });
    const second = await cmd(again.socket, "tournament:find_match", { slug: SLUG });
    assert.equal(second.since, ack.since, "a second tab gets the same since");
    await cmd(socket, "tournament:cancel_search", { slug: SLUG });
    assert.equal(server.handle.arena!.searchOf(SLUG, vera.ref), null);
  });

  test("find_match ends a P9 queue search (`queue:moved` to the queue tab)", async () => {
    const queueTab = await connect(server.url, owl, { r: R });
    const joined = await cmd(queueTab.socket, "queue:join", { tc: "5+3", position: "start", color: "random" });
    assert.equal(joined.ok, true, JSON.stringify(joined));
    assert.ok(server.handle.queue.entryOf(owl.ref));
    const moved = waitFor(queueTab.socket, "queue:moved");
    const arenaTab = await connect(server.url, owl, { r: R });
    await new Promise((r) => setTimeout(r, 2_100)); // the per-user find_match window after the queue join
    const ack = await cmd(arenaTab.socket, "tournament:find_match", { slug: SLUG });
    assert.equal(ack.ok, true, JSON.stringify(ack));
    await moved;
    assert.equal(server.handle.queue.entryOf(owl.ref), null);
  });

  test("queue:join ends an arena search (`tournament:search_ended { moved }`)", async () => {
    const tab = await connect(server.url, owl, { r: R });
    assert.ok(server.handle.arena!.searchOf(SLUG, owl.ref), "owl still searches from the previous test");
    const ended = waitFor<{ slug: string; reason: string }>(tab.socket, "tournament:search_ended", 3_000, (p) => p.slug === SLUG);
    const joined = await cmd(tab.socket, "queue:join", { tc: "5+3", position: "start", color: "random" });
    assert.equal(joined.ok, true);
    assert.equal((await ended).reason, "moved");
    assert.equal(server.handle.arena!.searchOf(SLUG, owl.ref), null);
    await cmd(tab.socket, "queue:leave", {});
  });

  test("a search in a second arena moves the search", async () => {
    const tab = await connect(server.url, vera, { r: R });
    await new Promise((r) => setTimeout(r, 2_100));
    assert.equal((await cmd(tab.socket, "tournament:find_match", { slug: SLUG })).ok, true);
    const ended = waitFor<{ slug: string; reason: string }>(tab.socket, "tournament:search_ended", 3_000, (p) => p.slug === SLUG);
    await new Promise((r) => setTimeout(r, 2_100));
    assert.equal((await cmd(tab.socket, "tournament:find_match", { slug: second.slug })).ok, true);
    assert.equal((await ended).reason, "moved");
    assert.equal(server.handle.arena!.searchOf(SLUG, vera.ref), null);
    assert.ok(server.handle.arena!.searchOf(second.slug, vera.ref));
  });

  test("refusals: not_participant, not_member (+ reason) from ent, phase (lobby, unknown slug → not_found)", async () => {
    const out = await connect(server.url, outsider, { r: R });
    assert.equal((await cmd(out.socket, "tournament:find_match", { slug: SLUG })).code, "not_participant");
    const lapsed = await connect(server.url, owl, { r: R, ent: 0 });
    await new Promise((r) => setTimeout(r, 2_100));
    const refused = await cmd(lapsed.socket, "tournament:find_match", { slug: SLUG });
    assert.deepEqual([refused.code, refused.reason], ["not_member", "expired"]);
    const member = await connect(server.url, vera, { r: R });
    assert.equal((await cmd(member.socket, "tournament:find_match", { slug: lobby.slug })).code, "phase");
    const other = await connect(server.url, vera, { r: R }); // P2's per-socket window: one find_match per 2 s per socket
    assert.equal((await cmd(other.socket, "tournament:find_match", { slug: "no-such-arena" })).code, "not_found");
    assert.equal((await cmd(member.socket, "tournament:watch", { slug: "no-such-arena" })).code, "not_found");
  });

  test("a maintenance notice ends every search (`maintenance`) and refuses find_match", async () => {
    const tab = await connect(server.url, vera, { r: R });
    assert.ok(server.handle.arena!.searchOf(second.slug, vera.ref), "vera searches in the second arena");
    const ended = waitFor<{ slug: string; reason: string }>(tab.socket, "tournament:search_ended", 4_000, (p) => p.reason === "maintenance");
    applyNotice(server.handle.io, notice());
    assert.equal((await ended).slug, second.slug);
    await new Promise((r) => setTimeout(r, 2_100));
    const refused = await cmd(tab.socket, "tournament:find_match", { slug: SLUG });
    assert.equal(refused.code, "maintenance");
    applyNotice(server.handle.io, null);
    await until(() => server.handle.arena!.searchOf(second.slug, vera.ref) === null);
  });

  test("the web's player_joined / player_left emits reach the standings mirror even with nobody in the room (§8.5)", async () => {
    const mirror = server.handle.arena!.mirrorOf(SLUG)!;
    await until(() => mirror.isLoaded);
    assert.equal(mirror.has(outsider.ref), false);
    const emit = async (event: string, data: Record<string, unknown>) => {
      const body = JSON.stringify({ v: 1, targets: [{ room: ROOM.tournament(SLUG) }], event, data });
      const headers = signInternal({ keys: parseKeyRing(INTERNAL), method: "POST", path: "/internal/emit", body, nowMs: Date.now(), kid: "web" });
      const res = await fetch(`${server.url}/internal/emit`, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body });
      assert.equal(res.status, 202, await res.text());
    };
    const player = { ref: outsider.ref, username: null, displayName: "Outsider", initials: "O", avatarUrl: null, rating: 1210 };
    await emit("tournament:player_joined", { slug: SLUG, player, count: 3, seed: 3, joinOrder: 3, at: Date.now() });
    assert.equal(mirror.has(outsider.ref), true, "the join reached the mirror");
    assert.equal(mirror.row(outsider.ref)?.joinOrder, 3);
    await emit("tournament:player_left", { slug: SLUG, playerRef: outsider.ref, count: 2, at: Date.now() });
    assert.equal(mirror.has(outsider.ref), false, "the leave removed the row");
  });
});

describe("find_match and the member's other games", () => {
  const vera = user("vera_b");
  const owl = user("knightowl_88");
  const web = new StubWeb();
  let server: ArenaServer;

  before(async () => {
    const now = Date.now();
    web.items = [scheduleItem({ status: "active", startsAtMs: now - 10 * 60_000, endsAtMs: now + 50 * 60_000 })];
    const store = new MemoryTournamentStore([participant(vera, { joinOrder: 1 }), participant(owl, { joinOrder: 2 })], 0);
    server = await startArenaServer({ web, store });
    await server.handle.arena!.start();
  });
  after(async () => {
    await server.close();
  });

  // regression: CI run 53246538382 (arena.spec): a friend link nobody had answered kept its creator out of every arena
  // match for as long as any tab showed it.
  test("the member's own friend link that nobody has joined does not block; the joined game does", async () => {
    const link = server.persistence.add(record({ white: vera, black: null }));
    const waitingTab = await connect(server.url, vera, { r: R });
    assert.equal((await cmd(waitingTab.socket, "game:join", { ref: link.ref })).ok, true);
    const arenaTab = await connect(server.url, vera, { r: R });
    const found = await cmd(arenaTab.socket, "tournament:find_match", { slug: SLUG });
    assert.equal(found.ok, true, JSON.stringify(found));
    await cmd(arenaTab.socket, "tournament:cancel_search", { slug: SLUG });

    // The friend joins (the row has both players) and opens the game: now it is a game being played.
    server.persistence.add(record({ ref: link.ref, white: vera, black: owl }));
    const friend = await connect(server.url, owl, { r: R });
    assert.equal((await cmd(friend.socket, "game:join", { ref: link.ref })).ok, true);
    await delay(2_100); // one find_match per 2 s per user
    for (const tab of [arenaTab, friend]) {
      const refused = await cmd(tab.socket, "tournament:find_match", { slug: SLUG });
      assert.deepEqual([refused.code, refused.gameRef], ["already_in_game", link.ref]);
    }
  });

  test("a friend game both have joined blocks before the friend connects", async () => {
    const rival = user("rival");
    const game = server.persistence.add(record({ white: rival, black: user("late_friend") }));
    web.users.set(rival.ref, rival);
    const tab = await connect(server.url, rival, { r: R });
    server.handle.arena!.mirrorOf(SLUG)!.applyJoin({ ref: rival.ref, username: null, displayName: "Rival", avatarUrl: null, rating: 1500, joinOrder: 3 });
    assert.equal((await cmd(tab.socket, "game:join", { ref: game.ref })).ok, true);
    const refused = await cmd(tab.socket, "tournament:find_match", { slug: SLUG });
    assert.deepEqual([refused.code, refused.gameRef], ["already_in_game", game.ref]);
  });
});

describe("TOURNAMENT_ENGINE off (the default): inert", () => {
  test("every tournament command acks not_found; WS-7 answers 202 { armed: 0 }; no runtime", async () => {
    const server = await startServer({ env: { INTERNAL_API_SECRET: INTERNAL } });
    try {
      assert.equal(server.handle.arena, null);
      const u = user("off");
      const { socket } = await connect(server.url, u);
      for (const name of ["tournament:watch", "tournament:unwatch", "tournament:find_match", "tournament:cancel_search"]) {
        assert.equal((await cmd(socket, name, { slug: SLUG })).code, "not_found", name);
      }
      const body = JSON.stringify({ v: 1, items: [scheduleItem({})] });
      const path = "/internal/tournaments/schedule";
      const headers = signInternal({ keys: parseKeyRing(INTERNAL), method: "POST", path, body, nowMs: Date.now(), kid: "web" });
      const res = await fetch(`${server.url}${path}`, { method: "POST", headers: { ...headers, "content-type": "application/json" }, body });
      assert.equal(res.status, 202);
      assert.deepEqual(await res.json(), { armed: 0 });
      const unsigned = await fetch(`${server.url}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body });
      assert.equal(unsigned.status, 401);
    } finally {
      await server.close();
    }
  });
});

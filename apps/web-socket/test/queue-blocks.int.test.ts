/* eslint-disable @typescript-eslint/no-explicit-any -- acks and events are checked by assertions */
// The matchmaker's block exclusion (phase-10 plan §7.4 "Block exclusions"; build plan WP1 acceptance "the Matchmaker
// skips blocked pairs") against Postgres: the production composition (src/boot.ts with the queue store, the server's
// client as replay_realtime, whose grant on user_blocks is two id columns), socket.io clients with real v2 tokens in one
// e2eRun namespace per test.
//   1. A blocked B before either searched: A and B in the same bucket never pair; a third member C pairs with one of them.
//   2. The block arrives while A is already searching (A's block set was read on join, without it): the web's
//      `blocks:changed` to A's room through `/internal/emit` makes the server re-read A's set at once, so B joining
//      next is not paired with A.
//   3. Presence (verify-1 F2): B watched A (and A watched B) with tickets signed before A blocked B; the same
//      `blocks:changed` drops both watches at once, A coming online is not sent to B, and re-watching with the
//      pre-block ticket is refused (a ticket signed after an unblock would work again).
//   4. verify-2 N1: the same with the BLOCKER offline when the block lands (no socket in A's room): the emit's hook
//      still runs, B's watch of A ends, and B's pre-block ticket is refused.
//   5. verify-2 N1: a member who goes PRIVATE with no socket open: watchers are dropped, the old ticket is refused.
//   6. verify-2 N1: the gate reads Postgres, not only memory: a block written with no emit at all (as after a socket
//      restart forgot the revocation) refuses a ticket that the in-memory registry would still accept; an unblock
//      lets a fresh watch through again.
// Skipped unless TEST_DATABASE_URL is set; refuses any non-local host (db.ts).
import { after, afterEach, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { parseKeyRing, signInternal } from "@repo/contracts/internal/auth";
import { mintSocketToken, parseSocketKeyRing } from "@repo/contracts/socket/token";
import { signPresenceTicket } from "@repo/domain/presence/ticket";
import { Prisma } from "@repo/db";
import type { Socket as ClientSocket } from "socket.io-client";
import { SOCKET_TOKEN_SECRET, client, closeAllClients, cmd, delay, until, waitFor, type User } from "./helpers";
import { DB_SKIP, adminDb, disconnectAdmin, makeUser, startDbServer, type DbServer } from "./db";

const KEYS = parseSocketKeyRing(SOCKET_TOKEN_SECRET);
const k = () => randomBytes(32).toString("base64");
const RING = `web:${k()},ops:${k()},wk:${k()}`;
let runN = 0;
const newRun = () => `wpb${process.pid}x${++runN}x${Math.floor(Math.random() * 1e6)}`;

async function open(url: string, u: User, e2eRun: string): Promise<ClientSocket> {
  const token = mintSocketToken(
    { sub: u.ref, env: "test", ent: Math.floor(Date.now() / 1000) + 86_400, role: "user", name: u.name, e2eRun, r: {} },
    KEYS,
    Date.now(),
  ).token;
  const socket = client(url, { token, proto: 2 });
  await new Promise<void>((resolve, reject) => {
    socket.once("connect", () => resolve());
    socket.once("connect_error", (err) => reject(err));
  });
  return socket;
}

async function join(s: ClientSocket): Promise<any> {
  for (let i = 0; ; i++) {
    const ack: any = await cmd(s, "queue:join", { tc: "5+3", position: "start", color: "random" });
    if (ack.ok || ack.code !== "rate_limited" || ack.retryAfterMs > 2_000 || i >= 3) return ack;
    await delay(ack.retryAfterMs + 20);
  }
}

describe("queue block exclusion (Postgres)", { skip: DB_SKIP }, () => {
  let server: DbServer;
  const users: User[] = [];

  before(async () => {
    server = await startDbServer({ env: { INTERNAL_API_SECRET: RING } });
  });
  afterEach(() => closeAllClients());
  after(async () => {
    const ids = users.map((u) => u.id);
    if (ids.length) {
      await adminDb().$executeRaw(Prisma.sql`DELETE FROM games WHERE id IN (SELECT "gameId" FROM game_players WHERE "userId" = ANY(${ids}::bigint[]))`);
      await adminDb().$executeRaw(Prisma.sql`DELETE FROM users WHERE id = ANY(${ids}::bigint[])`);
    }
    await server.close();
    await disconnectAdmin();
  });

  const block = (blocker: User, blocked: User) =>
    adminDb().$executeRaw(Prisma.sql`INSERT INTO user_blocks ("blockerId", "blockedId") VALUES (${blocker.id}, ${blocked.id}) ON CONFLICT DO NOTHING`);

  test("1. a blocked pair in one bucket never pairs; a third member pairs with one of them", async () => {
    const run = newRun();
    const [a, b, c] = [await makeUser("qba"), await makeUser("qbb"), await makeUser("qbc")];
    users.push(a, b, c);
    await block(a, b);
    const A = await open(server.url, a, run);
    const B = await open(server.url, b, run);
    const seen: Record<string, any> = {};
    A.on("queue:matched", (m: any) => (seen.a = m));
    B.on("queue:matched", (m: any) => (seen.b = m));
    assert.equal((await join(A)).ok, true);
    assert.equal((await join(B)).ok, true);
    // Two ticks of the fast profile (widen at 2 s) pass without a pairing: the only candidates block each other.
    await delay(2_600);
    assert.equal(server.booted.handle.queue.isBlocked(a.ref, b.ref), true, "the cached sets name the pair");
    const C = await open(server.url, c, run);
    const matchedC = waitFor<any>(C, "queue:matched", 15_000);
    assert.equal((await join(C)).ok, true);
    const mc = await matchedC;
    assert.ok([a.ref, b.ref].includes(mc.opponent.ref), "C is paired with A or B");
    await until(() => Boolean(mc.opponent.ref === a.ref ? seen.a : seen.b), 5_000, "the partner's queue:matched");
    const winner = mc.opponent.ref === a.ref ? seen.a : seen.b;
    assert.equal(winner.opponent.ref, c.ref, "and never A with B");
    assert.equal(mc.opponent.ref === a.ref ? seen.b : seen.a, undefined, "the other one is still searching");
    assert.equal(winner.gameRef, mc.gameRef);
  });

  test("2. blocks:changed through /internal/emit re-reads the blocker's set: the next join is not paired with them", async () => {
    const run = newRun();
    const [a, b] = [await makeUser("qbd"), await makeUser("qbe")];
    users.push(a, b);
    const A = await open(server.url, a, run);
    assert.equal((await join(A)).ok, true, "A searches with an empty block set");
    await block(a, b);
    const body = JSON.stringify({ v: 1, targets: [{ userRef: a.ref }], event: "blocks:changed", data: { v: 1, username: "qbe_user", blocked: true } });
    const res = await fetch(`${server.url}/internal/emit`, {
      method: "POST",
      headers: { ...signInternal({ keys: parseKeyRing(RING), kid: "web", method: "POST", path: "/internal/emit", body, nowMs: Date.now() }), "content-type": "application/json" },
      body,
    });
    assert.equal(res.status, 202, await res.text());
    await until(() => server.booted.handle.queue.isBlocked(a.ref, b.ref), 3_000, "A's set re-read with the new block");
    const B = await open(server.url, b, run);
    let paired = false;
    A.once("queue:matched", () => (paired = true));
    B.once("queue:matched", () => (paired = true));
    assert.equal((await join(B)).ok, true);
    await delay(2_600);
    assert.equal(paired, false, "A and B are never paired after the block");
  });

  test("3. presence ends with the block: both watches dropped, no frame after it, the pre-block ticket refused", async () => {
    const run = newRun();
    const [a, b] = [await makeUser("qbf"), await makeUser("qbg")];
    users.push(a, b);
    const presence = server.booted.handle.presence;
    const A = await open(server.url, a, run);
    const B = await open(server.url, b, run);
    const tAB = signPresenceTicket({ watcher: a.ref, target: b.ref, now: new Date() }, KEYS);
    const tBA = signPresenceTicket({ watcher: b.ref, target: a.ref, now: new Date() }, KEYS);
    assert.deepEqual((await cmd(B, "presence:watch", { targets: [{ userRef: a.ref, ticket: tBA }] })).states, [{ userRef: a.ref, online: true }]);
    assert.deepEqual((await cmd(A, "presence:watch", { targets: [{ userRef: b.ref, ticket: tAB }] })).states, [{ userRef: b.ref, online: true }]);
    assert.equal(presence.watcherCount(a.ref), 1);
    await block(a, b);
    const body = JSON.stringify({ v: 1, targets: [{ userRef: a.ref }], event: "blocks:changed", data: { v: 1, username: "qbg_user", blocked: true } });
    const res = await fetch(`${server.url}/internal/emit`, {
      method: "POST",
      headers: { ...signInternal({ keys: parseKeyRing(RING), kid: "web", method: "POST", path: "/internal/emit", body, nowMs: Date.now() }), "content-type": "application/json" },
      body,
    });
    assert.equal(res.status, 202, await res.text());
    await until(() => presence.watcherCount(a.ref) === 0 && presence.watcherCount(b.ref) === 0, 3_000, "both watches dropped");
    let leaked = 0;
    B.on("presence:state", () => leaked++);
    A.disconnect();
    await open(server.url, a, run);
    await delay(300);
    assert.equal(leaked, 0, "the blocked member hears nothing about the blocker");
    const again: any = await cmd(B, "presence:watch", { targets: [{ userRef: a.ref, ticket: tBA }] });
    assert.deepEqual(again.states, [], "the ticket signed before the block is refused");
    assert.equal(presence.watcherCount(a.ref), 0);
  });

  const emit = async (event: string, target: User, data: Record<string, unknown>) => {
    const body = JSON.stringify({ v: 1, targets: [{ userRef: target.ref }], event, data });
    const res = await fetch(`${server.url}/internal/emit`, {
      method: "POST",
      headers: { ...signInternal({ keys: parseKeyRing(RING), kid: "web", method: "POST", path: "/internal/emit", body, nowMs: Date.now() }), "content-type": "application/json" },
      body,
    });
    const text = await res.text();
    assert.equal(res.status, 202, text);
    return JSON.parse(text) as { delivered: number };
  };

  test("4. the blocker has no socket when the block lands: the watch still ends and the pre-block ticket is refused", async () => {
    const run = newRun();
    const [a, b] = [await makeUser("qbh"), await makeUser("qbi")];
    users.push(a, b);
    const presence = server.booted.handle.presence;
    const B = await open(server.url, b, run);
    const tBA = signPresenceTicket({ watcher: b.ref, target: a.ref, now: new Date() }, KEYS);
    assert.deepEqual((await cmd(B, "presence:watch", { targets: [{ userRef: a.ref, ticket: tBA }] })).states, [{ userRef: a.ref, online: false }]);
    assert.equal(presence.watcherCount(a.ref), 1);
    await block(a, b);
    const out = await emit("blocks:changed", a, { v: 1, username: "qbi_user", blocked: true });
    assert.equal(out.delivered, 0, "A has no socket: nothing delivered");
    await until(() => presence.watcherCount(a.ref) === 0, 3_000, "B's watch of A dropped anyway");
    let leaked = 0;
    B.on("presence:state", () => leaked++);
    await open(server.url, a, run);
    await delay(300);
    assert.equal(leaked, 0, "A coming online is not sent to B");
    const again: any = await cmd(B, "presence:watch", { targets: [{ userRef: a.ref, ticket: tBA }] });
    assert.deepEqual(again.states, []);
  });

  test("5. a member goes private with no socket open: watchers dropped, the old ticket refused", async () => {
    const run = newRun();
    const [a, b] = [await makeUser("qbj"), await makeUser("qbk")];
    users.push(a, b);
    const presence = server.booted.handle.presence;
    const B = await open(server.url, b, run);
    const tBA = signPresenceTicket({ watcher: b.ref, target: a.ref, now: new Date() }, KEYS);
    assert.deepEqual((await cmd(B, "presence:watch", { targets: [{ userRef: a.ref, ticket: tBA }] })).states, [{ userRef: a.ref, online: false }]);
    await adminDb().$executeRaw(Prisma.sql`UPDATE users SET visibility = 'PRIVATE' WHERE id = ${a.id}`);
    assert.equal((await emit("profile:updated", a, { v: 1, fields: ["visibility"], private: true })).delivered, 0);
    await until(() => presence.watcherCount(a.ref) === 0, 3_000, "the watch of the private profile dropped");
    assert.deepEqual(((await cmd(B, "presence:watch", { targets: [{ userRef: a.ref, ticket: tBA }] })) as any).states, []);
  });

  test("6. the gate reads Postgres: a block with no emit (a restart forgot it) refuses a valid ticket; an unblock lets a new watch in", async () => {
    const run = newRun();
    const [a, b] = [await makeUser("qbl"), await makeUser("qbm")];
    users.push(a, b);
    const presence = server.booted.handle.presence;
    const B = await open(server.url, b, run);
    await block(b, a); // B blocked A (the watcher is the blocker here): no emit, the registry knows nothing
    const t1 = signPresenceTicket({ watcher: b.ref, target: a.ref, now: new Date() }, KEYS);
    assert.deepEqual(((await cmd(B, "presence:watch", { targets: [{ userRef: a.ref, ticket: t1 }] })) as any).states, []);
    assert.equal(presence.watcherCount(a.ref), 0);
    await adminDb().$executeRaw(Prisma.sql`DELETE FROM user_blocks WHERE "blockerId" = ${b.id} AND "blockedId" = ${a.id}`);
    const t2 = signPresenceTicket({ watcher: b.ref, target: a.ref, now: new Date() }, KEYS);
    assert.deepEqual(((await cmd(B, "presence:watch", { targets: [{ userRef: a.ref, ticket: t2 }] })) as any).states, [{ userRef: a.ref, online: false }]);
  });
});

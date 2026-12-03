/* eslint-disable @typescript-eslint/no-explicit-any -- acks and frames are checked by assertions */
// Profile presence (phase-10 plan §7.4, §8.8, §12.4 `WS/test/presence.test.ts`; D8):
//   - PresenceRegistry (pure, injected timers): online on the first socket; offline only after the grace; a reconnect
//     inside the grace never flickers; coalescing to ≤ 1 frame per target per 2 s (the last state wins); a watcher's
//     watches go with its socket; the per-socket cap of 50; game activity from the session hooks, restored on reconnect.
//   - `presence:watch` / `presence:unwatch` on a real in-process server with socket.io clients and real v2 tokens:
//     a ticket the web signed for this watcher → the initial state and later `presence:state` frames; an invalid,
//     expired, foreign-watcher or foreign-target ticket → that target is left out of the ack; a non-member socket →
//     `not_member`; more than 50 watched refs → `watch_limit`; a live friend/quick game → the activity label and the
//     spectatable flag; a profile turning private (`profile:updated {private:true}` through /internal/emit) drops every
//     watcher and refuses the tickets signed before (verify-1 F2). No database (presence never reads one).
//   - Revocation (pure): revokePair drops the watches both ways; tickets signed before a revocation are refused for
//     their lifetime, tickets signed after it work; revocations are forgotten once no old ticket can be valid.
import { afterEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { PRESENCE_WATCH_MAX_PER_SOCKET, PresenceState, PresenceWatchOk } from "@repo/contracts/socket/presence";
import { parseSocketKeyRing } from "@repo/contracts/socket/token";
import { signPresenceTicket } from "@repo/domain/presence/ticket";
import { PresenceRegistry, presenceActivityOf } from "../src/presence/PresenceRegistry";
import { SOCKET_TOKEN_SECRET, closeAllClients, cmd, connect, delay, startGame, startServer, until, user, waitFor } from "./helpers";

const RING = parseSocketKeyRing(SOCKET_TOKEN_SECRET);
const ticket = (watcher: string, target: string, now = new Date(), ttlSec?: number) =>
  signPresenceTicket({ watcher, target, now, ...(ttlSec ? { ttlSec } : {}) }, RING);

/** A registry with manual timers and a frame log. */
function harness(opts: { graceMs?: number; minGapMs?: number } = {}) {
  let now = 1_000_000;
  const timers: { at: number; fn: () => void; id: number }[] = [];
  let nextId = 1;
  const sent: { socketId: string; state: PresenceState }[] = [];
  const reg = new PresenceRegistry({
    now: () => now,
    send: (socketId, state) => sent.push({ socketId, state }),
    graceMs: opts.graceMs ?? 30_000,
    minGapMs: opts.minGapMs ?? 2_000,
    setTimer: (fn, ms) => {
      const t = { at: now + ms, fn, id: nextId++ };
      timers.push(t);
      return t.id as unknown as ReturnType<typeof setTimeout>;
    },
    clearTimer: (id) => {
      const i = timers.findIndex((t) => t.id === (id as unknown as number));
      if (i >= 0) timers.splice(i, 1);
    },
  });
  const advance = (ms: number) => {
    now += ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const due = timers[0];
      if (!due || due.at > now) break;
      timers.shift();
      due.fn();
    }
  };
  return { reg, sent, advance, pending: () => timers.length };
}

describe("PresenceRegistry (pure)", () => {
  test("online on the first socket; offline only after the grace; a reconnect inside the grace never flickers", () => {
    const { reg, sent, advance } = harness();
    reg.watch("w1", ["cuserB0000000000000000000"]);
    reg.connected("cuserB0000000000000000000", "s1");
    assert.deepEqual(sent.at(-1)?.state, { userRef: "cuserB0000000000000000000", online: true });
    reg.disconnected("cuserB0000000000000000000", "s1");
    advance(29_000);
    assert.equal(reg.isOnline("cuserB0000000000000000000"), true, "still online inside the 30 s grace");
    reg.connected("cuserB0000000000000000000", "s2");
    advance(60_000);
    assert.equal(reg.isOnline("cuserB0000000000000000000"), true);
    assert.equal(sent.filter((f) => f.state.online === false).length, 0, "no offline frame for a reconnect inside the grace");
    reg.disconnected("cuserB0000000000000000000", "s2");
    advance(30_000);
    assert.equal(reg.isOnline("cuserB0000000000000000000"), false);
    assert.deepEqual(sent.at(-1)?.state, { userRef: "cuserB0000000000000000000", online: false });
  });

  test("coalescing: ≤ 1 frame per target per 2 s, the trailing frame carries the latest state", () => {
    const { reg, sent, advance } = harness({ graceMs: 0 });
    const B = "cuserB0000000000000000001";
    reg.watch("w1", [B]);
    reg.connected(B, "s1"); // frame 1 (online)
    reg.gameStarted("cgame000000000000000000001", [B, "cuserC0000000000000000001"], { label: "Blitz 5+3", spectatable: true });
    reg.gameEnded("cgame000000000000000000001");
    assert.equal(sent.length, 1, "the two changes inside the gap wait for the trailing frame");
    advance(2_000);
    assert.equal(sent.length, 2);
    assert.deepEqual(sent[1]!.state, { userRef: B, online: true }, "the latest state (game ended) wins");
  });

  test("watches go with their socket; unwatched targets keep no state; the per-socket cap is 50", () => {
    const { reg } = harness();
    const targets = Array.from({ length: PRESENCE_WATCH_MAX_PER_SOCKET + 5 }, (_, i) => `cuser${String(i).padStart(20, "0")}`);
    const states = reg.watch("w1", targets);
    assert.equal(states.length, PRESENCE_WATCH_MAX_PER_SOCKET, "the 51st target is not added");
    assert.equal(reg.watchedCount("w1"), PRESENCE_WATCH_MAX_PER_SOCKET);
    reg.unwatch("w1", [targets[0]!]);
    assert.equal(reg.watcherCount(targets[0]!), 0);
    reg.dropSocket("w1");
    assert.equal(reg.watchedCount("w1"), 0);
    assert.equal(reg.watcherCount(targets[1]!), 0, "a disconnected watcher leaves no watch behind");
  });

  test("activity: a live game is its players' activity, restored when a player reconnects mid-game", () => {
    const { reg, advance } = harness({ graceMs: 0 });
    const A = "cuserA0000000000000000002";
    reg.connected(A, "s1");
    reg.gameStarted("cgame000000000000000000002", [A, "cuserZ0000000000000000002"], presenceActivityOf({ mode: "ONLINE", timeClass: "blitz", tc: { initialMs: 300_000, incrementMs: 3_000 } }));
    assert.deepEqual(reg.stateOf(A).activity, { kind: "game", gameRef: "cgame000000000000000000002", label: "Blitz 5+3", spectatable: true });
    reg.disconnected(A, "s1");
    advance(1);
    assert.equal(reg.isOnline(A), false);
    reg.connected(A, "s2");
    assert.equal(reg.stateOf(A).activity?.gameRef, "cgame000000000000000000002", "the running game comes back as the activity");
    reg.gameEnded("cgame000000000000000000002");
    assert.equal(reg.stateOf(A).activity, undefined);
  });

  test("labels: friend games are not spectatable; untimed games have no clock", () => {
    assert.deepEqual(presenceActivityOf({ mode: "FRIEND", timeClass: "rapid", tc: { initialMs: 600_000, incrementMs: 0 } }), { label: "Rapid 10+0", spectatable: false });
    assert.deepEqual(presenceActivityOf({ mode: "TOURNAMENT", timeClass: "untimed", tc: null }), { label: "Untimed", spectatable: true });
  });
});

describe("PresenceRegistry revocation (pure)", () => {
  const A = "cuserA0000000000000000000";
  const B = "cuserB0000000000000000000";
  const C = "cuserC0000000000000000000";
  test("revokePair drops the watches both ways, leaves others alone, and refuses tickets signed before it", () => {
    const { reg, advance } = harness();
    reg.connected(A, "sa");
    reg.connected(B, "sb");
    reg.connected(C, "sc");
    reg.watch("sa", [B]);
    reg.watch("sb", [A]);
    reg.watch("sc", [A]);
    const nowSec = () => Math.floor(1_000_000 / 1000);
    const before = nowSec() + 600; // a ticket signed at the revocation instant
    reg.revokePair(A, B);
    assert.equal(reg.isWatching("sa", B), false);
    assert.equal(reg.isWatching("sb", A), false);
    assert.equal(reg.isWatching("sc", A), true, "a third member keeps watching");
    assert.equal(reg.ticketRevoked(B, A, before), true);
    assert.equal(reg.ticketRevoked(A, B, before), true);
    assert.equal(reg.ticketRevoked(C, A, before), false);
    advance(5_000);
    assert.equal(reg.ticketRevoked(B, A, before + 5), false, "a ticket signed after the revocation (an unblock) works");
    advance(600_000);
    assert.equal(reg.ticketRevoked(B, A, before), false, "the revocation is forgotten when no old ticket can be valid");
  });

  test("revokeTarget drops every watcher of a profile that turned private", () => {
    const { reg } = harness();
    reg.watch("s1", [A]);
    reg.watch("s2", [A, B]);
    reg.revokeTarget(A);
    assert.equal(reg.watcherCount(A), 0);
    assert.equal(reg.isWatching("s2", B), true);
    assert.equal(reg.totalWatches(), 1, "the presence.watchers gauge (plan §10.2)");
    assert.equal(reg.ticketRevoked(C, A, Math.floor(1_000_000 / 1000) + 600), true);
  });
});

describe("presence:watch over a real socket", () => {
  afterEach(() => closeAllClients());

  test("a valid ticket: the initial state, then presence:state when the target connects; unwatch drops the watch", async () => {
    const server = await startServer();
    try {
      const watcher = user("Watcher");
      const target = user("Target");
      const { socket: W } = await connect(server.url, watcher);
      const ack = await cmd(W, "presence:watch", { targets: [{ userRef: target.ref, ticket: ticket(watcher.ref, target.ref) }] });
      assert.ok(PresenceWatchOk.safeParse(ack).success, JSON.stringify(ack));
      assert.deepEqual(ack.states, [{ userRef: target.ref, online: false }]);
      const online = waitFor<any>(W, "presence:state", 3_000, (s) => s.userRef === target.ref && s.online === true);
      await connect(server.url, target);
      const frame = await online;
      assert.ok(PresenceState.safeParse(frame).success);
      // A second watch call for the same target answers its current state from memory.
      const again = await cmd(W, "presence:watch", { targets: [{ userRef: target.ref, ticket: ticket(watcher.ref, target.ref) }] });
      assert.deepEqual(again.states, [{ userRef: target.ref, online: true }]);
      const un = await cmd(W, "presence:unwatch", { userRefs: [target.ref] });
      assert.deepEqual(un, { ok: true });
      assert.equal(server.handle.presence.watcherCount(target.ref), 0);
    } finally {
      await server.close();
    }
  });

  test("bad tickets are left out of the ack (forged, expired, another watcher's, another target's)", async () => {
    const server = await startServer();
    try {
      const watcher = user("Watcher");
      const other = user("Other");
      const target = user("Target");
      const good = user("Good");
      const { socket: W } = await connect(server.url, watcher);
      const forged = `${ticket(watcher.ref, target.ref).split(".")[0]}.${"A".repeat(43)}`;
      const expired = ticket(watcher.ref, target.ref, new Date(Date.now() - 20 * 60_000));
      const ack = await cmd(W, "presence:watch", {
        targets: [
          { userRef: target.ref, ticket: forged },
          { userRef: target.ref, ticket: expired },
          { userRef: target.ref, ticket: ticket(other.ref, target.ref) },
          { userRef: target.ref, ticket: ticket(watcher.ref, other.ref) },
          { userRef: good.ref, ticket: ticket(watcher.ref, good.ref) },
        ],
      });
      assert.equal(ack.ok, true);
      assert.deepEqual(
        ack.states.map((s: any) => s.userRef),
        [good.ref],
        "only the target with a valid ticket for this watcher",
      );
    } finally {
      await server.close();
    }
  });

  test("a non-member socket → not_member; more than 50 watched refs → watch_limit", async () => {
    const server = await startServer();
    try {
      const lapsed = user("Lapsed");
      const { socket: L } = await connect(server.url, lapsed, { ent: Math.floor(Date.now() / 1000) - 60 });
      const t = user("T");
      const refused = await cmd(L, "presence:watch", { targets: [{ userRef: t.ref, ticket: ticket(lapsed.ref, t.ref) }] });
      assert.deepEqual(refused, { ok: false, code: "not_member" });

      const watcher = user("Many");
      const { socket: W } = await connect(server.url, watcher);
      let watched = 0;
      for (let round = 0; round < 3; round++) {
        const targets = Array.from({ length: 20 }, () => user("x")).map((u) => ({ userRef: u.ref, ticket: ticket(watcher.ref, u.ref) }));
        const ack = await cmd(W, "presence:watch", { targets });
        if (round < 2) {
          assert.equal(ack.ok, true, JSON.stringify(ack));
          watched += ack.states.length;
        } else {
          assert.deepEqual(ack, { ok: false, code: "watch_limit" }, "40 + 20 > 50");
        }
        await delay(5);
      }
      assert.equal(watched, 40);
    } finally {
      await server.close();
    }
  });

  test("a profile turning private drops its watchers at once; the ticket signed before is refused", async () => {
    const { parseKeyRing, signInternal } = await import("@repo/contracts/internal/auth");
    const { randomBytes } = await import("node:crypto");
    const ring = `web:${randomBytes(32).toString("base64")},wk:${randomBytes(32).toString("base64")}`;
    const server = await startServer({ env: { INTERNAL_API_SECRET: ring } });
    try {
      const watcher = user("Watcher");
      const target = user("Target");
      const { socket: W } = await connect(server.url, watcher);
      await connect(server.url, target);
      const old = ticket(watcher.ref, target.ref);
      assert.deepEqual((await cmd(W, "presence:watch", { targets: [{ userRef: target.ref, ticket: old }] })).states, [{ userRef: target.ref, online: true }]);
      const body = JSON.stringify({ v: 1, targets: [{ userRef: target.ref }], event: "profile:updated", data: { v: 1, fields: ["visibility"], private: true } });
      const res = await fetch(`${server.url}/internal/emit`, {
        method: "POST",
        headers: { ...signInternal({ keys: parseKeyRing(ring), kid: "web", method: "POST", path: "/internal/emit", body, nowMs: Date.now() }), "content-type": "application/json" },
        body,
      });
      assert.equal(res.status, 202, await res.text());
      await until(() => server.handle.presence.watcherCount(target.ref) === 0, 3_000, "the watcher is dropped");
      assert.deepEqual((await cmd(W, "presence:watch", { targets: [{ userRef: target.ref, ticket: old }] })).states, []);
    } finally {
      await server.close();
    }
  });

  test("POST /internal/presence (web, wk): which of the named members are online; ops 403; a bad body 400", async () => {
    const { parseKeyRing, signInternal } = await import("@repo/contracts/internal/auth");
    const { randomBytes } = await import("node:crypto");
    const k = () => randomBytes(32).toString("base64");
    const ring = `web:${k()},wk:${k()},ops:${k()}`;
    const server = await startServer({ env: { INTERNAL_API_SECRET: ring } });
    try {
      const on = user("Online");
      const off = user("Offline");
      await connect(server.url, on);
      const ask = async (kid: string, body: unknown) => {
        const raw = JSON.stringify(body);
        const res = await fetch(`${server.url}/internal/presence`, {
          method: "POST",
          headers: { ...signInternal({ keys: parseKeyRing(ring), kid, method: "POST", path: "/internal/presence", body: raw, nowMs: Date.now() }), "content-type": "application/json" },
          body: raw,
        });
        return { status: res.status, json: (await res.json()) as any };
      };
      const web = await ask("web", { v: 1, userRefs: [on.ref, off.ref], nonce: "n1" });
      assert.equal(web.status, 200);
      assert.deepEqual(web.json, { v: 1, online: [on.ref] });
      assert.deepEqual((await ask("wk", { v: 1, userRefs: [off.ref], nonce: "n2" })).json, { v: 1, online: [] });
      assert.equal((await ask("ops", { v: 1, userRefs: [on.ref], nonce: "n3" })).status, 403);
      assert.equal((await ask("web", { v: 1, userRefs: [on.ref] })).status, 400, "no nonce");
      assert.equal((await ask("web", { v: 1, userRefs: [], nonce: "n4" })).status, 400);
    } finally {
      await server.close();
    }
  });

  test("a live game: the watcher sees the target playing, with the label and the spectatable flag", async () => {
    const server = await startServer();
    try {
      const watcher = user("Watcher");
      const w = user("White");
      const b = user("Black");
      const { socket: S } = await connect(server.url, watcher);
      await cmd(S, "presence:watch", { targets: [{ userRef: w.ref, ticket: ticket(watcher.ref, w.ref) }] });
      const playing = waitFor<any>(S, "presence:state", 5_000, (s) => s.userRef === w.ref && s.activity?.kind === "game");
      const { game } = await startGame(server, w, b, { mode: "ONLINE" });
      const frame = await playing;
      assert.equal(frame.activity.gameRef, game.ref);
      assert.match(frame.activity.label, /^(Blitz|Rapid|Bullet|Classical|Daily|Untimed|Game)( \d+\+\d+)?$/);
      assert.equal(typeof frame.activity.spectatable, "boolean");
      await until(() => server.handle.presence.stateOf(w.ref).activity?.gameRef === game.ref, 2_000, "the registry holds the activity");
    } finally {
      await server.close();
    }
  });
});

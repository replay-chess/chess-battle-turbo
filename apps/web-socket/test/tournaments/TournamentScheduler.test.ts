// The arena timers (phase-12 plan §7.8, §8.7, §12.1 TournamentScheduler row) on a fake clock: the bare scheduler, then
// the runtime's handling of each timer against a stub web (INT-9/10/11) and a real in-process socket server.
import assert from "node:assert/strict";
import { after, describe, test } from "node:test";
import { createMemoryMetrics, SILENT_LOGGER } from "../../src/ports";
import { TournamentScheduler, type TimerKind } from "../../src/tournaments/TournamentScheduler";
import { liveGameRecordToWire } from "@repo/db/tournaments";
import { cmd, connect, record, recordEvents, until, user, waitFor } from "../helpers";
import { FakeClock, MemoryTournamentStore, SLUG, StubWeb, participant, scheduleItem, startArenaServer } from "./support";

const MIN = 60_000;
const R = { blitz: [1184, 80, 12] as [number, number, number] };

function scheduler(clock: FakeClock) {
  const fired: { kind: TimerKind; slug: string; at: number }[] = [];
  const metrics = createMemoryMetrics();
  const rec = (kind: TimerKind) => (slug: string) => fired.push({ kind, slug, at: clock.now() });
  const s = new TournamentScheduler({
    clock,
    timing: { startingSoonBeforeMs: 5 * MIN, endingSoonBeforeMs: 120_000, resyncMs: 60 * MIN },
    metrics,
    log: SILENT_LOGGER,
    handlers: {
      startingSoon: rec("starting_soon"),
      start: rec("start"),
      endingSoon: rec("ending_soon"),
      close: rec("close"),
      forcedFinalize: rec("finalize"),
    },
  });
  return { s, fired, metrics };
}

describe("TournamentScheduler (fake clock)", () => {
  test("LOBBY: the T−5 toast once, the start at T (re-arming never repeats the toast)", async () => {
    const clock = new FakeClock();
    const { s, fired } = scheduler(clock);
    const startsAt = clock.now() + 30 * MIN;
    s.arm("a", { status: "lobby", startsAt, endsAt: null, maxGameSec: 1_110 });
    assert.deepEqual(s.pending("a").sort(), ["start", "starting_soon"]);
    await clock.advance(25 * MIN);
    assert.deepEqual(fired.map((f) => [f.kind, f.at - startsAt]), [["starting_soon", -5 * MIN]]);
    s.arm("a", { status: "lobby", startsAt, endsAt: null, maxGameSec: 1_110 }); // a WS-7 push inside the window
    await clock.advance(5 * MIN);
    assert.deepEqual(fired.map((f) => f.kind), ["starting_soon", "start"], "the toast fired once");
    assert.equal(fired[1]!.at, startsAt);
  });

  test("a boot inside the T−5 window toasts at once; a start time in the past fires at once", async () => {
    const clock = new FakeClock();
    const { s, fired } = scheduler(clock);
    s.arm("late", { status: "lobby", startsAt: clock.now() + 2 * MIN, endsAt: null, maxGameSec: 750 });
    s.arm("past", { status: "lobby", startsAt: clock.now() - 1_000, endsAt: null, maxGameSec: 750 });
    await clock.advance(0);
    assert.deepEqual(fired.map((f) => `${f.slug}:${f.kind}`).sort(), ["late:starting_soon", "past:start"]);
  });

  test("ACTIVE: ending_soon at endsAt − 120 s, close at endsAt, the forced finalize at endsAt + maxGameSec", async () => {
    const clock = new FakeClock();
    const { s, fired, metrics } = scheduler(clock);
    const endsAt = clock.now() + 10 * MIN;
    s.arm("a", { status: "active", startsAt: clock.now() - 50 * MIN, endsAt, maxGameSec: 1_110 });
    await clock.advance(10 * MIN + 1_110_000);
    assert.deepEqual(
      fired.map((f) => [f.kind, f.at - endsAt]),
      [
        ["ending_soon", -120_000],
        ["close", 0],
        ["finalize", 1_110_000],
      ],
    );
    assert.deepEqual(metrics.samples.get("ws.tournament.timer_drift_ms{kind=close}"), [0], "drift is reported per kind");
  });

  test("a boot in the middle of an ACTIVE arena re-arms everything still ahead", async () => {
    const clock = new FakeClock();
    const { s, fired } = scheduler(clock);
    const endsAt = clock.now() + 60_000; // inside the ending_soon window already
    s.arm("a", { status: "active", startsAt: endsAt - 60 * MIN, endsAt, maxGameSec: 750 });
    assert.deepEqual(s.pending("a").sort(), ["close", "ending_soon", "finalize"]);
    await clock.advance(0);
    assert.deepEqual(fired.map((f) => f.kind), ["ending_soon"], "the banner at once");
  });

  test("the re-sync replaces stale timers (a moved start fires once, at the new time)", async () => {
    const clock = new FakeClock();
    const { s, fired } = scheduler(clock);
    let resyncs = 0;
    s.startResync(() => resyncs++);
    s.arm("a", { status: "lobby", startsAt: clock.now() + 70 * MIN, endsAt: null, maxGameSec: 750 });
    await clock.advance(60 * MIN);
    assert.equal(resyncs, 1);
    s.arm("a", { status: "lobby", startsAt: clock.now() + 30 * MIN, endsAt: null, maxGameSec: 750 }); // moved by 20 min
    await clock.advance(10 * MIN);
    assert.deepEqual(fired.filter((f) => f.kind === "start"), [], "the old start never fires");
    await clock.advance(20 * MIN);
    assert.equal(fired.filter((f) => f.kind === "start").length, 1);
    s.stop();
    assert.equal(clock.pending, 0);
  });
});

describe("TournamentRuntime timers (stub web, in-process server, fake clock)", () => {
  const servers: { close(): Promise<void> }[] = [];
  after(async () => {
    for (const s of servers) await s.close();
  });

  async function arena(itemPatch: Parameters<typeof scheduleItem>[0], users = [user("vera_b"), user("knightowl_88")]) {
    const clock = new FakeClock();
    const web = new StubWeb();
    for (const u of users) web.users.set(u.ref, u);
    const store = new MemoryTournamentStore(users.map((u, i) => participant(u, { joinOrder: i + 1 })), 0);
    const item = scheduleItem({ startsAtMs: clock.now() + 30 * MIN, ...itemPatch });
    web.items = [item];
    const server = await startArenaServer({ web, store, clock });
    servers.push(server);
    await server.handle.arena!.start();
    return { clock, web, store, item, server, users };
  }

  // fix-r16 item 5 (P12 dev, INT-9 401 from a missing `ws` key): a refused boot read used to leave the engine idle until a
  // restart. Now the boot keeps retrying with a back-off (capped at the re-sync interval) and arms once the web answers.
  test("a boot whose schedule read is refused (401, permanent) recovers by itself once the web answers", async () => {
    const clock = new FakeClock();
    const u = [user("vera_b"), user("knightowl_88")];
    const web = new StubWeb();
    for (const x of u) web.users.set(x.ref, x);
    web.items = [scheduleItem({ startsAtMs: clock.now() + 3 * 60 * MIN })];
    web.scheduleError = Object.assign(new Error("internal 401"), { transient: false, status: 401 });
    const server = await startArenaServer({ web, store: new MemoryTournamentStore(u.map((x, i) => participant(x, { joinOrder: i + 1 })), 0), clock });
    servers.push(server);
    await server.handle.arena!.start();
    assert.equal(server.handle.arena!.arenaCount(), 0, "nothing armed after the refused read");
    assert.ok(clock.pending > 0, "a retry is armed");
    await clock.advance(60_000);
    const refused = web.count("schedule");
    assert.ok(refused >= 2, "it tried again");
    web.scheduleError = null; // the key is fixed on the web
    await clock.advance(60 * MIN);
    assert.equal(server.handle.arena!.arenaCount(), 1, "armed without a restart");
    assert.deepEqual(server.handle.arena!.pendingTimers(SLUG).sort(), ["start", "starting_soon"]);
    const after = web.count("schedule");
    await clock.advance(60 * MIN);
    assert.ok(web.count("schedule") > after, "the hourly re-sync runs from then on");
  });

  // fix-r16 item 1: an invite-only arena's room is for its participants (and admins); someone who joins later is put in.
  test("invite-only: watch refuses a non-participant (not_found); after their join they get the room's events", async () => {
    const clock = new FakeClock();
    const [a, b, outsider] = [user("vera_b"), user("knightowl_88"), user("lurker_9")];
    const web = new StubWeb();
    for (const x of [a!, b!, outsider!]) web.users.set(x.ref, x);
    const store = new MemoryTournamentStore([a!, b!].map((x, i) => participant(x, { joinOrder: i + 1 })), 0);
    store.inviteOnly = true;
    web.items = [scheduleItem({ startsAtMs: clock.now() + 30 * MIN })];
    const server = await startArenaServer({ web, store, clock });
    servers.push(server);
    await server.handle.arena!.start();
    const co = await connect(server.url, outsider!);
    const ca = await connect(server.url, a!);
    assert.deepEqual(await cmd(co.socket, "tournament:watch", { slug: SLUG }), { ok: false, code: "not_found" });
    assert.equal((await cmd(ca.socket, "tournament:watch", { slug: SLUG })).ok, true, "a participant watches");
    store.rows.push(participant(outsider!, { joinOrder: 3 }));
    server.handle.arena!.onEmit("tournament:player_joined", {
      slug: SLUG,
      joinOrder: 3,
      player: { ref: outsider!.ref, username: outsider!.name, displayName: outsider!.name, avatarUrl: null, rating: 1500 },
    });
    // `tournament:started` goes to the arena room only (the T−5 toast goes to user rooms): proof the joiner is in it.
    const startedAt = new Date(clock.now() + 30 * MIN);
    web.startAnswer = {
      outcome: "started",
      startedAt: startedAt.toISOString(),
      endsAt: new Date(startedAt.getTime() + 60 * MIN).toISOString(),
      lateJoinUntil: new Date(startedAt.getTime() + 50 * MIN).toISOString(),
    };
    const started = waitFor(co.socket, "tournament:started");
    await clock.advance(30 * MIN);
    assert.equal((await started).slug, SLUG);
    assert.equal((await cmd(co.socket, "tournament:watch", { slug: SLUG })).ok, true, "now a participant: the watch answers");
  });

  test("boot arms from INT-9; T−5 toasts every participant's user room; start → `started` to the room", async () => {
    const { clock, web, item, server, users } = await arena({});
    assert.equal(web.count("schedule"), 1);
    assert.deepEqual(server.handle.arena!.pendingTimers(SLUG).sort(), ["start", "starting_soon"]);
    const [a, b] = users;
    const ca = await connect(server.url, a!);
    const cb = await connect(server.url, b!);
    const ack = await cmd(ca.socket, "tournament:watch", { slug: SLUG });
    assert.equal(ack.ok, true);
    const toastA = waitFor(ca.socket, "tournament:starting_soon");
    const toastB = waitFor(cb.socket, "tournament:starting_soon");
    await clock.advance(30 * MIN - 5_000); // fast profile: the toast at T − 5 s
    const [ta, tb] = await Promise.all([toastA, toastB]);
    assert.deepEqual([ta.slug, ta.name, ta.startsAt], [SLUG, "Sunday Fischer Cup", Date.parse(item.startsAt)]);
    assert.equal(tb.slug, SLUG);
    const startedAt = new Date(clock.now() + 5_000);
    web.startAnswer = {
      outcome: "started",
      startedAt: startedAt.toISOString(),
      endsAt: new Date(startedAt.getTime() + 60 * MIN).toISOString(),
      lateJoinUntil: new Date(startedAt.getTime() + 50 * MIN).toISOString(),
    };
    const started = waitFor(ca.socket, "tournament:started");
    await clock.advance(5_000);
    const ev = await started;
    assert.deepEqual([ev.slug, ev.startedAt, ev.endsAt], [SLUG, startedAt.getTime(), startedAt.getTime() + 60 * MIN]);
    assert.equal(web.count("start"), 1);
    assert.deepEqual(server.handle.arena!.pendingTimers(SLUG).sort(), ["close", "ending_soon", "finalize"]);
    assert.equal(server.handle.arena!.activeCount(), 1);
  });

  test("delayed, then cancelled: `updated { delayed }` with the new start, then `cancelled` and the arena is gone", async () => {
    const { clock, web, server, users } = await arena({});
    const c = await connect(server.url, users[0]!);
    await cmd(c.socket, "tournament:watch", { slug: SLUG });
    const events = recordEvents(c.socket, ["tournament:updated", "tournament:cancelled"]);
    const newStart = clock.now() + 40 * MIN;
    web.startAnswer = { outcome: "delayed", startsAt: new Date(newStart).toISOString() };
    await clock.advance(30 * MIN);
    await until(() => events.length >= 1);
    assert.deepEqual(events.map((e) => e.event), ["tournament:updated"]);
    assert.deepEqual([events[0]!.payload.delayed, events[0]!.payload.startsAt, events[0]!.payload.fields], [true, newStart, ["startsAt"]]);
    web.startAnswer = { outcome: "cancelled", reason: "not_enough_players" };
    await clock.advance(10 * MIN);
    await until(() => events.length >= 2);
    assert.deepEqual(events.map((e) => e.event), ["tournament:updated", "tournament:cancelled"]);
    assert.equal(events[1]!.payload.reason, "not_enough_players");
    assert.equal(server.handle.arena!.arenaCount(), 0);
    assert.equal(web.count("start"), 2);
  });

  test("a WS-7 host start re-arms and emits `started`; ending_soon at endsAt − 2 s (fast); close → finalize (a) → `ended`", async () => {
    const { clock, web, item, server, users } = await arena({});
    const c = await connect(server.url, users[0]!);
    await cmd(c.socket, "tournament:watch", { slug: SLUG });
    const events = recordEvents(c.socket, ["tournament:started", "tournament:ending_soon", "tournament:ended"]);
    const endsAt = clock.now() + 60 * MIN;
    const armed = server.handle.arena!.upsert([{ ...item, status: "active", endsAt: new Date(endsAt).toISOString(), lateJoinUntil: new Date(endsAt - 10 * MIN).toISOString() }]);
    assert.equal(armed, 1);
    await until(() => events.length >= 1);
    assert.deepEqual(events.map((e) => e.event), ["tournament:started"]);
    web.finalizeAnswer = { finalVersion: 0, podium: [] };
    await clock.advance(60 * MIN);
    await until(() => events.length >= 3);
    assert.deepEqual(events.map((e) => e.event), ["tournament:started", "tournament:ending_soon", "tournament:ended"]);
    assert.deepEqual(web.calls.filter((x) => x.op === "finalize").map((x) => x.body), [{ forced: false }], "finalize (a): no live game at endsAt");
    assert.equal(server.handle.arena!.arenaCount(), 0);
  });

  /**
   * An ACTIVE arena ending in 10 min (fake clock started at the real time, so the tokens' `ent` stays valid) with one
   * paired game in memory. The game has no study phase, so a resign before the first move ends it at once.
   */
  async function liveArena() {
    const clock = new FakeClock(Date.now());
    const vera = user("vera_b");
    const owl = user("knightowl_88");
    const web = new StubWeb();
    for (const u of [vera, owl]) web.users.set(u.ref, u);
    web.pairingPlan = (pairs) =>
      pairs.map((p) => ({
        clientPairId: p.clientPairId,
        ok: true as const,
        game: liveGameRecordToWire(record({ white: web.users.get(p.whiteRef)!, black: web.users.get(p.blackRef)!, mode: "TOURNAMENT", initialTimeSeconds: 300, incrementSeconds: 3 })),
      }));
    const store = new MemoryTournamentStore([participant(vera, { joinOrder: 1 }), participant(owl, { joinOrder: 2 })], 0);
    const endsAt = clock.now() + 10 * MIN;
    web.items = [scheduleItem({ status: "active", startsAtMs: endsAt - 60 * MIN, endsAtMs: endsAt })];
    const server = await startArenaServer({ web, store, clock });
    servers.push(server);
    await server.handle.arena!.start();
    const a = await connect(server.url, vera, { r: R });
    const b = await connect(server.url, owl, { r: R });
    const paired = waitFor<{ gameRef: string; color: "w" | "b" }>(a.socket, "tournament:paired");
    assert.equal((await cmd(a.socket, "tournament:find_match", { slug: SLUG })).ok, true);
    assert.equal((await cmd(b.socket, "tournament:find_match", { slug: SLUG })).ok, true);
    await clock.advance(0); // the pairer's immediate tick runs on the arena clock
    const p = await paired;
    const watcher = await connect(server.url, user("watcher"));
    await cmd(watcher.socket, "tournament:watch", { slug: SLUG });
    const events = recordEvents(watcher.socket, ["tournament:game_ended", "tournament:ended"]);
    return { clock, web, server, a, b, p, endsAt, events };
  }

  test("finalize (b): at endsAt a game is still running → no finalize; it runs once that game's end has settled", async () => {
    const { clock, web, server, a, b, p, events } = await liveArena();
    await clock.advance(10 * MIN); // close at endsAt
    assert.equal(web.count("finalize"), 0, "a live game holds the finalize");
    assert.deepEqual(server.handle.arena!.pendingTimers(SLUG), ["finalize"], "only the forced finalize is left");
    for (const s of [a.socket, b.socket]) assert.equal((await cmd(s, "game:join", { ref: p.gameRef })).ok, true);
    const resigner = p.color === "w" ? a.socket : b.socket;
    assert.deepEqual(await cmd(resigner, "game:resign", { ref: p.gameRef }), { ok: true });
    await until(() => events.some((e) => e.event === "tournament:ended"), 5_000, "ended after the last game");
    assert.deepEqual(events.map((e) => e.event), ["tournament:game_ended", "tournament:ended"]);
    assert.deepEqual(web.calls.filter((x) => x.op === "finalize").map((x) => x.body), [{ forced: false }]);
    assert.equal(server.metrics.counts.get("ws.tournament.finalize_forced") ?? 0, 0);
    assert.equal(server.handle.arena!.arenaCount(), 0);
  });

  test("finalize (a) waits for an INT-10 batch in flight at endsAt: its game is tracked, played, and finalize (b) runs after it (verify-1 correctness 1)", async () => {
    const clock = new FakeClock(Date.now());
    const vera = user("vera_b");
    const owl = user("knightowl_88");
    const web = new StubWeb();
    for (const u of [vera, owl]) web.users.set(u.ref, u);
    web.pairingPlan = (pairs) =>
      pairs.map((p) => ({
        clientPairId: p.clientPairId,
        ok: true as const,
        game: liveGameRecordToWire(record({ white: web.users.get(p.whiteRef)!, black: web.users.get(p.blackRef)!, mode: "TOURNAMENT", initialTimeSeconds: 300, incrementSeconds: 3 })),
      }));
    let release!: () => void;
    web.pairingGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const store = new MemoryTournamentStore([participant(vera, { joinOrder: 1 }), participant(owl, { joinOrder: 2 })], 0);
    const endsAt = clock.now() + 10 * MIN;
    web.items = [scheduleItem({ status: "active", startsAtMs: endsAt - 60 * MIN, endsAtMs: endsAt })];
    const server = await startArenaServer({ web, store, clock });
    servers.push(server);
    await server.handle.arena!.start();
    const a = await connect(server.url, vera, { r: R });
    const b = await connect(server.url, owl, { r: R });
    const watcher = await connect(server.url, user("watcher"));
    await cmd(watcher.socket, "tournament:watch", { slug: SLUG });
    const events = recordEvents(watcher.socket, ["tournament:game_started", "tournament:game_ended", "tournament:ended"]);
    const paired = waitFor<{ gameRef: string; color: "w" | "b" }>(a.socket, "tournament:paired");
    assert.equal((await cmd(a.socket, "tournament:find_match", { slug: SLUG })).ok, true);
    assert.equal((await cmd(b.socket, "tournament:find_match", { slug: SLUG })).ok, true);
    await clock.advance(0); // the pairer's immediate tick: INT-10 sent, its answer held
    await until(() => web.count("pairings") === 1, 5_000, "INT-10 sent");
    await clock.advance(10 * MIN); // endsAt: close while the batch is in flight
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(web.count("finalize"), 0, "no finalize while an INT-10 batch is in flight");
    assert.equal(server.handle.arena!.arenaCount(), 1, "the arena is kept");
    release(); // the web's answer arrives after endsAt: the game it created before endsAt
    const p = await paired;
    await until(() => events.some((e) => e.event === "tournament:game_started"), 5_000, "game_started to the room");
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(web.count("finalize"), 0, "the paired game holds the finalize");
    for (const s of [a.socket, b.socket]) assert.equal((await cmd(s, "game:join", { ref: p.gameRef })).ok, true);
    const resigner = p.color === "w" ? a.socket : b.socket;
    assert.deepEqual(await cmd(resigner, "game:resign", { ref: p.gameRef }), { ok: true });
    await until(() => events.some((e) => e.event === "tournament:ended"), 5_000, "ended after the game");
    assert.deepEqual(events.map((e) => e.event), ["tournament:game_started", "tournament:game_ended", "tournament:ended"]);
    assert.deepEqual(web.calls.filter((x) => x.op === "finalize").map((x) => x.body), [{ forced: false }], "finalize (b), once");
    assert.equal(server.handle.arena!.arenaCount(), 0);
  });

  test("finalize (c): forced at endsAt + maxGameSec while a game still runs (that game is not scored)", async () => {
    const { clock, web, server, events } = await liveArena();
    await clock.advance(10 * MIN);
    assert.equal(web.count("finalize"), 0);
    await clock.advance(1_110_000 - 1);
    assert.equal(web.count("finalize"), 0, "not a millisecond early");
    await clock.advance(1);
    await until(() => events.some((e) => e.event === "tournament:ended"), 5_000, "ended by the forced finalize");
    assert.deepEqual(web.calls.filter((x) => x.op === "finalize").map((x) => x.body), [{ forced: true }]);
    assert.equal(server.metrics.counts.get("ws.tournament.finalize_forced"), 1);
    assert.ok(server.metrics.samples.has("ws.tournament.timer_drift_ms{kind=finalize}"), "drift is reported");
    assert.equal(server.handle.arena!.arenaCount(), 0);
  });

  test("INT-11a retries a failing web with backoff until it answers", async () => {
    const { clock, web, server } = await arena({});
    web.startAnswer = Object.assign(new Error("down"), { transient: true });
    await clock.advance(30 * MIN);
    assert.equal(web.count("start"), 1);
    await clock.advance(250); // fast profile: 250 ms, 500 ms, …
    assert.equal(web.count("start"), 2);
    web.startAnswer = { outcome: "noop", status: "lobby" };
    await clock.advance(500);
    assert.equal(web.count("start"), 3);
    assert.equal(web.count("schedule"), 2, "a noop on a lobby arena re-reads the schedule");
    await clock.advance(1_000);
    assert.equal(web.count("start"), 3, "no hot loop: the next attempt waits for the longest backoff");
    await clock.advance(3_000);
    assert.equal(web.count("start"), 4);
    void server;
  });
  test("a re-sync whose INT-9 read began before a WS-7 push keeps the pushed arena; an arena INT-9 no longer lists is dropped (regression: resync-drops-new-arena)", async () => {
    const { clock, web, item, server } = await arena({});
    const runtime = server.handle.arena!;
    // A stale INT-9 answer (the Data Cache still lists only the first arena) that arrives after an admin's new arena
    // reached the socket through WS-7.
    let answer!: (items: ReturnType<typeof scheduleItem>[]) => void;
    web.schedule = () => {
      web.calls.push({ op: "schedule" });
      return new Promise((r) => (answer = r));
    };
    const pending = runtime.resync();
    await clock.advance(1_000);
    const fresh = scheduleItem({ id: "9001", slug: "brand-new-arena-q7z", ref: "cmbrandnewarena000000000x", startsAtMs: clock.now() + 40 * MIN });
    runtime.upsert([fresh]);
    assert.equal(runtime.arenaCount(), 2);
    answer([item]);
    await pending;
    assert.equal(runtime.arenaCount(), 2, "the pushed arena survives the stale read");
    // The next re-sync reads after the push: an arena INT-9 does not list any more is dropped (cancelled, deleted).
    web.schedule = async () => {
      web.calls.push({ op: "schedule" });
      return [item];
    };
    await clock.advance(1_000);
    await runtime.resync();
    assert.equal(runtime.arenaCount(), 1, "not listed by a read that began after its last push: dropped");
  });
});

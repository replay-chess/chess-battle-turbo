/* eslint-disable @typescript-eslint/no-explicit-any -- acks and events are checked by assertions */
// fix-r25 (owner 2026-12-31), the Matchmaker without a database: an in-memory queue store (nothing is read or written
// anywhere) behind the real socket server on the fast profile (±100; ±200 at 2 s; +100 every second; any rating at
// 6 s; timeout at 12 s). Covers what the pure tick's tests cannot: the server ignores a client's colour, the
// "either range" rule end to end, one `queue:status` per step, the timeout, and the three `info` log lines.
import { after, afterEach, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { QueueJoinOk, QueueStatusEvent } from "@repo/contracts/socket/queue";
import { QUEUE_CONFIG_FAST } from "@repo/game-core/matchmaking/config";
import type { CreateMatchedGameInput, CreateMatchedGameResult } from "@repo/db/live";
import { createSocketServer, type SocketServerHandle } from "../src/app";
import type { RatingRow } from "../src/game/ratingCache";
import { createMemoryMetrics, type LogFields, type Logger } from "../src/ports";
import type { Identity, QueueStore } from "../src/queue/store";
import { MemoryPersistence, closeAllClients, cmd, connect, delay, testEnv, testTiming, user, waitFor, type User } from "./helpers";

const C = QUEUE_CONFIG_FAST;

/** Members by ref with their Blitz rating; `createMatchedGame` answers from memory. */
class MemoryQueueStore implements QueueStore {
  readonly members = new Map<string, { id: bigint; rating: number }>();
  readonly created: CreateMatchedGameInput[] = [];
  private nextId = 9_000n;

  add(u: User, rating: number): void {
    this.members.set(u.ref, { id: u.id, rating });
  }

  async identity(userRef: string): Promise<Identity | null> {
    const m = this.members.get(userRef);
    if (!m) return null;
    const row: RatingRow = {
      pool: "BLITZ",
      rating: m.rating,
      rd: 60,
      volatility: 0.06,
      games: 40,
      peak: null,
      peakAt: null,
      seededFrom: null,
      seedRating: null,
      seedRd: null,
      updatedAt: new Date(),
    };
    return { userId: m.id, avatarUrl: null, rows: [row], blocks: new Set() };
  }

  async createMatchedGame(input: CreateMatchedGameInput): Promise<CreateMatchedGameResult> {
    this.created.push(input);
    this.nextId += 1n;
    return { id: this.nextId, ref: input.ref!, rated: input.ratedEligible, created: true, players: 2 };
  }

  async abortUnannounced(): Promise<boolean> {
    return false;
  }

  prewarm(): void {}

  async blocks(): Promise<Set<string>> {
    return new Set();
  }

  lastStatementAt(): number | null {
    return Date.now();
  }
}

interface Line {
  level: string;
  message: string;
  fields: LogFields;
}

function recordingLogger(lines: Line[]): Logger {
  const at = (level: string) => (message: string, fields?: LogFields) => void lines.push({ level, message, fields: fields ?? {} });
  return { debug: at("debug"), info: at("info"), warn: at("warn"), error: at("error") };
}

describe("fix-r25: the queue's widening range, colours and log lines (no database)", () => {
  let handle: SocketServerHandle;
  let url: string;
  let store: MemoryQueueStore;
  const lines: Line[] = [];
  const queueLines = (message: string) => lines.filter((l) => l.message === message);

  before(async () => {
    store = new MemoryQueueStore();
    handle = createSocketServer({
      env: testEnv(),
      persistence: new MemoryPersistence(),
      metrics: createMemoryMetrics(),
      log: recordingLogger(lines),
      timing: testTiming(),
      drainTimeoutMs: 1_000,
      queueStore: store,
    });
    url = `http://127.0.0.1:${await handle.listen(0, "127.0.0.1")}`;
  });
  afterEach(() => {
    closeAllClients();
    lines.length = 0;
  });
  after(async () => {
    closeAllClients();
    await handle.shutdown();
  });

  /** A member with a Blitz row, connected with a queue-capable token. */
  async function member(name: string, rating: number) {
    const u = user(name);
    store.add(u, rating);
    const { socket } = await connect(url, u, { r: {} });
    return { u, socket };
  }

  test("the server ignores a client's colour: w + w pair with opposite colours; a join without a colour is accepted", async () => {
    const a = await member("Alice Example", 1500);
    const b = await member("Bob Example", 1500);
    const ma = waitFor<any>(a.socket, "queue:matched", 4_000);
    const mb = waitFor<any>(b.socket, "queue:matched", 4_000);
    // An older client still sends a fixed colour: accepted, stored as "random".
    const ja = await cmd(a.socket, "queue:join", { tc: "5+3", position: "start", color: "w" });
    assert.equal(ja.ok, true, JSON.stringify(ja));
    assert.ok(QueueJoinOk.safeParse(ja).success);
    assert.equal(handle.queue.entryOf(a.u.ref)?.color, "random");
    assert.deepEqual([ja.range.plusMinus, ja.widenAt - ja.joinedAt, ja.timeoutAt - ja.joinedAt], [100, C.WIDEN_AT_MS, C.TIMEOUT_MS]);
    const jb = await cmd(b.socket, "queue:join", { tc: "5+3", position: "start", color: "w" });
    assert.equal(jb.ok, true, JSON.stringify(jb));
    // Under the old rule two members who both asked for White never paired.
    const [ea, eb] = [await ma, await mb];
    assert.equal(ea.gameRef, eb.gameRef);
    assert.deepEqual([ea.you, eb.you].sort(), ["b", "w"]);
    assert.equal(ea.rated, true, "always rated");

    // "b" and no colour at all are accepted and stored the same way; a wrong spelling is still refused by the contract.
    const c = await member("Cara Example", 2400);
    const d = await member("Dan Example", 600);
    const jc = await cmd(c.socket, "queue:join", { tc: "5+3", position: "start", color: "b" });
    const jd = await cmd(d.socket, "queue:join", { tc: "5+3", position: "start" });
    assert.deepEqual([jc.ok, jd.ok], [true, true], JSON.stringify([jc, jd]));
    assert.deepEqual([handle.queue.entryOf(c.u.ref)?.color, handle.queue.entryOf(d.u.ref)?.color], ["random", "random"]);
    const e = await member("Eve Example", 1500);
    const bad = await cmd(e.socket, "queue:join", { tc: "5+3", position: "start", color: "white" });
    assert.equal(bad.ok, false);
    assert.deepEqual(await cmd(c.socket, "queue:leave", {}), { ok: true });
    assert.deepEqual(await cmd(d.socket, "queue:leave", {}), { ok: true });

    // One `info` line per accepted join and one for the pair; refs, enums and numbers only (never a name).
    const joins = queueLines("queue: join accepted");
    assert.equal(joins.length, 4);
    assert.deepEqual(
      { ...joins[0]!.fields, waiting: undefined },
      { op: "queue_join", user: a.u.ref, pool: "blitz", preset: "5+3", start: "start", rating: 1500, provisional: false, resumed: false, waited_ms: 0, waiting: undefined },
    );
    const made = queueLines("queue: pair made");
    assert.equal(made.length, 1);
    const f = made[0]!.fields;
    assert.deepEqual(
      [f.op, f.game, f.pool, f.preset, f.merged, f.rated, f.gap, f.beyond_tight, f.range, f.rating_white, f.rating_black],
      ["queue_pair", ea.gameRef, "blitz", "5+3", false, true, 0, false, 100, 1500, 1500],
    );
    const text = JSON.stringify(lines);
    for (const name of ["Alice", "Bob", "Cara", "Dan", "Example"]) assert.ok(!text.includes(name), `a log line carries the name ${name}`);
    assert.ok(lines.every((l) => l.level !== "error"), JSON.stringify(lines.filter((l) => l.level === "error")));
  });

  test("either range: a newcomer 150 away pairs at once with a member who has waited past the first widening", async () => {
    const waiter = await member("waiter", 1200);
    const newcomer = await member("newcomer", 1350);
    const jw = await cmd(waiter.socket, "queue:join", { tc: "3+2", position: "start", color: "random" });
    assert.equal(jw.ok, true, JSON.stringify(jw));
    await delay(C.WIDEN_AT_MS + 300);
    const matched = waitFor<any>(newcomer.socket, "queue:matched", 1_500);
    const jn = await cmd(newcomer.socket, "queue:join", { tc: "3+2", position: "start", color: "random" });
    assert.equal(jn.range.plusMinus, 100, "the newcomer's own range is still ±100");
    const ev = await matched;
    assert.ok(ev.serverNow - jn.joinedAt < 1_000, `paired ${ev.serverNow - jn.joinedAt} ms after the newcomer joined`);
    const f = queueLines("queue: pair made")[0]!.fields;
    assert.deepEqual([f.gap, f.beyond_tight, f.range], [150, true, 200]);
    assert.ok((f.waited_ms_a as number) >= C.WIDEN_AT_MS && (f.waited_ms_b as number) < 1_000, JSON.stringify(f));
  });

  test("two members 600 apart who join together pair only once the range is unlimited; each step sends one queue:status", async () => {
    const low = await member("low", 1200);
    const high = await member("high", 1800);
    const statuses: any[] = [];
    low.socket.on("queue:status", (p) => statuses.push(p));
    const matched = waitFor<any>(low.socket, "queue:matched", C.RANGE_ANY_AT_MS + 3_000);
    const jl = await cmd(low.socket, "queue:join", { tc: "5+0", position: "start", color: "random" });
    const jh = await cmd(high.socket, "queue:join", { tc: "5+0", position: "start", color: "random" });
    assert.deepEqual([jl.ok, jh.ok], [true, true]);
    const ev = await matched;
    assert.ok(ev.serverNow - jh.joinedAt >= C.RANGE_ANY_AT_MS, `paired after ${ev.serverNow - jh.joinedAt} ms, before any rating`);
    assert.equal(ev.rated, true, "always rated, whatever the gap");
    // ±200, ±300, ±400, ±500 arrive before the match; "any" may or may not get out before the pair leaves the queue.
    const seen = statuses.map((x) => [x.range.plusMinus, x.range.any === true]);
    assert.deepEqual(seen.slice(0, 4), [[200, false], [300, false], [400, false], [500, false]], JSON.stringify(seen));
    for (const x of statuses) assert.ok(QueueStatusEvent.safeParse(x).success, JSON.stringify(x));
    assert.deepEqual(statuses[0].range, { min: 1000, max: 1400, plusMinus: 200 });
    const f = queueLines("queue: pair made")[0]!.fields;
    assert.deepEqual([f.gap, f.beyond_tight, f.range], [600, true, -1]);
  });

  test("alone: the range widens to any rating, a resumed join reports it, and the search times out at 12 s with one log line", async () => {
    const solo = await member("solo", 1184);
    const statuses: any[] = [];
    solo.socket.on("queue:status", (p) => statuses.push(p));
    const timeout = waitFor<any>(solo.socket, "queue:timeout", C.TIMEOUT_MS + 3_000);
    const ack = await cmd(solo.socket, "queue:join", { tc: "3+2", position: "start" });
    assert.equal(ack.ok, true, JSON.stringify(ack));
    await delay(C.RANGE_ANY_AT_MS + 600);
    // A re-join of the same search (a reconnect) keeps the wait, and its ack carries the range of now.
    const again = await cmd(solo.socket, "queue:join", { tc: "3+2", position: "start" });
    assert.equal(again.joinedAt, ack.joinedAt);
    assert.deepEqual(again.range, { min: 684, max: 1684, plusMinus: 500, any: true });
    assert.ok(QueueJoinOk.safeParse(again).success);
    const t = await timeout;
    assert.ok(t.searchedMs >= C.TIMEOUT_MS && t.searchedMs < C.TIMEOUT_MS + 1_500, `searchedMs ${t.searchedMs}`);
    assert.deepEqual(
      statuses.map((x) => [x.range.plusMinus, x.range.any === true]),
      [[200, false], [300, false], [400, false], [500, false], [500, true]],
      "one queue:status per step, none repeated after the re-join",
    );
    assert.equal(handle.queue.entryOf(solo.u.ref), null);
    const out = queueLines("queue: search timed out");
    assert.equal(out.length, 1);
    const f = out[0]!.fields;
    assert.deepEqual([f.op, f.user, f.pool, f.preset, f.rating, f.connected, f.waiting], ["queue_timeout", solo.u.ref, "blitz", "3+2", 1184, true, 0]);
    assert.ok((f.waited_ms as number) >= C.TIMEOUT_MS);
    const resumed = queueLines("queue: join accepted").map((l) => l.fields.resumed);
    assert.deepEqual(resumed, [false, true]);
  });
});

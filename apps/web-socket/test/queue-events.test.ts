/* eslint-disable @typescript-eslint/no-explicit-any -- acks and events are checked by assertions */
// fix-r28: the queue's server events on a server without a database (an in-memory queue store, a recording
// telemetry). `queue_joined_server` once per search (never for a resumed one), `queue_left_server` once per member at
// every exit (a pair sends two `matched`), and `queue_matched` / `game_created` still once per pair and per game (the
// dashboards count games with `game_created`). Every captured event parses through the registry.
import { after, afterEach, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import type { CreateMatchedGameInput, CreateMatchedGameResult } from "@repo/db/live";
import { QUEUE_CONFIG_FAST } from "@repo/game-core/matchmaking/config";
import { parseEvent } from "../../../packages/analytics/src/index";
import { createSocketServer, type SocketServerHandle } from "../src/app";
import { ratingBandOf } from "../src/game/ratedGame";
import type { RatingRow } from "../src/game/ratingCache";
import { createMemoryMetrics } from "../src/ports";
import { captureQueueEvent } from "../src/queue/metrics";
import type { Identity, QueueStore } from "../src/queue/store";
import { MemoryPersistence, MemoryTelemetry, closeAllClients, cmd, connect, delay, testEnv, testTiming, user, waitFor, type User } from "./helpers";

class MemoryQueueStore implements QueueStore {
  readonly members = new Map<string, { id: bigint; rating: number }>();
  private nextId = 7_000n;

  add(u: User, rating: number): void {
    this.members.set(u.ref, { id: u.id, rating });
  }

  async identity(userRef: string): Promise<Identity | null> {
    const m = this.members.get(userRef);
    if (!m) return null;
    const row: RatingRow = { pool: "BLITZ", rating: m.rating, rd: 60, volatility: 0.06, games: 40, peak: null, peakAt: null, seededFrom: null, seedRating: null, seedRd: null, updatedAt: new Date() };
    return { userId: m.id, avatarUrl: null, rows: [row], blocks: new Set() };
  }

  async createMatchedGame(input: CreateMatchedGameInput): Promise<CreateMatchedGameResult> {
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

describe("fix-r28: queue server events (no database)", () => {
  let handle: SocketServerHandle;
  let url: string;
  let store: MemoryQueueStore;
  const telemetry = new MemoryTelemetry();
  const of = (event: string, refs: string[]) => telemetry.events.filter((e) => e.event === event && refs.includes(e.distinctId));

  before(async () => {
    store = new MemoryQueueStore();
    handle = createSocketServer({
      env: testEnv(),
      persistence: new MemoryPersistence(),
      metrics: createMemoryMetrics(),
      timing: testTiming(),
      drainTimeoutMs: 1_000,
      queueStore: store,
      telemetry,
    });
    url = `http://127.0.0.1:${await handle.listen(0, "127.0.0.1")}`;
  });
  afterEach(() => closeAllClients());
  after(async () => {
    closeAllClients();
    await handle.shutdown();
  });

  async function member(name: string, rating: number) {
    const u = user(name);
    store.add(u, rating);
    const { socket } = await connect(url, u, { r: {} });
    return { u, socket };
  }

  test("a pair: two joins, two `matched` exits, one queue_matched and one game_created", async () => {
    const a = await member("r28 a", 1184);
    const b = await member("r28 b", 1210);
    const refs = [a.u.ref, b.u.ref];
    const ma = waitFor<any>(a.socket, "queue:matched", 4_000);
    const mb = waitFor<any>(b.socket, "queue:matched", 4_000);
    assert.equal((await cmd(a.socket, "queue:join", { tc: "5+3", position: "start" })).ok, true);
    assert.equal((await cmd(b.socket, "queue:join", { tc: "5+3", position: "start" })).ok, true);
    await Promise.all([ma, mb]);

    const joined = of("queue_joined_server", refs);
    assert.deepEqual(joined.map((e) => e.distinctId).sort(), [...refs].sort());
    assert.deepEqual(joined.find((e) => e.distinctId === a.u.ref)!.props, {
      app_env: "test",
      pool: "blitz",
      tc: "5+3",
      position_mode: "start",
      rating_bucket: 1100,
      provisional: false,
    });
    const left = of("queue_left_server", refs);
    assert.deepEqual(left.map((e) => e.distinctId).sort(), [...refs].sort(), "one exit per member");
    for (const e of left) {
      assert.deepEqual([e.props.pool, e.props.tc, e.props.outcome, e.props.widen_step], ["blitz", "5+3", "matched", 0]);
      assert.ok(typeof e.props.wait_ms === "number" && e.props.wait_ms >= 0 && Number.isInteger(e.props.wait_ms));
    }
    // Per pair and per game, not per player: the dashboards count games with `game_created`.
    assert.equal(of("queue_matched", refs).length, 1);
    assert.equal(of("game_created", refs).length, 1);
    for (const e of telemetry.events.filter((x) => refs.includes(x.distinctId))) {
      assert.deepEqual(parseEvent(e.event, e.props), { ok: true }, e.event);
    }
  });

  test("a cancelled search: one `cancelled` exit; a second leave sends nothing", async () => {
    const c = await member("r28 c", 2600);
    assert.equal((await cmd(c.socket, "queue:join", { tc: "3+2", position: "start" })).ok, true);
    assert.deepEqual(await cmd(c.socket, "queue:leave", {}), { ok: true });
    assert.deepEqual(await cmd(c.socket, "queue:leave", {}), { ok: true });
    const left = of("queue_left_server", [c.u.ref]);
    assert.equal(left.length, 1);
    assert.deepEqual([left[0]!.props.outcome, left[0]!.props.pool, left[0]!.props.tc], ["cancelled", "blitz", "3+2"]);
    assert.deepEqual(parseEvent("queue_left_server", left[0]!.props), { ok: true });
    assert.equal(of("queue_joined_server", [c.u.ref]).length, 1);
  });

  test("a resumed join is not a new search; a search moved to another pool ends `cancelled` and starts a new one", async () => {
    const d = await member("r28 d", 300);
    const wait = QUEUE_CONFIG_FAST.JOIN_RATE.windowMs + 100; // one join per window per member
    assert.equal((await cmd(d.socket, "queue:join", { tc: "3+2", position: "start" })).ok, true);
    await delay(wait);
    // The same search again (a reconnect, another tab): never a second join event, and no exit.
    assert.equal((await cmd(d.socket, "queue:join", { tc: "3+2", position: "start" })).ok, true);
    assert.equal(of("queue_joined_server", [d.u.ref]).length, 1);
    assert.equal(of("queue_left_server", [d.u.ref]).length, 0);
    await delay(wait);
    assert.equal((await cmd(d.socket, "queue:join", { tc: "10+0", position: "start" })).ok, true);
    assert.deepEqual(of("queue_joined_server", [d.u.ref]).map((e) => e.props.pool), ["blitz", "rapid"]);
    const left = of("queue_left_server", [d.u.ref]);
    assert.deepEqual(left.map((e) => [e.props.pool, e.props.outcome]), [["blitz", "cancelled"]]);
    assert.ok((left[0]!.props.widen_step as number) >= 1, "the range had widened by then");
    assert.deepEqual(parseEvent("queue_left_server", left[0]!.props), { ok: true });
    await cmd(d.socket, "queue:leave", {});
  });

  test("rating_changed carries the person property rating_band_<pool> (200-wide)", () => {
    const sink = new MemoryTelemetry();
    captureQueueEvent(sink, "test", "rating_changed", "u_ref", { pool: "blitz", delta: 8, before_bucket: 1100, provisional: false, games: 41 }, { rating_band_blitz: ratingBandOf(1192.4) });
    assert.deepEqual(sink.events[0]!.props.$set, { rating_band_blitz: 1000 });
    assert.deepEqual(parseEvent("rating_changed", sink.events[0]!.props), { ok: true });
    assert.deepEqual([ratingBandOf(1200), ratingBandOf(-3), ratingBandOf(9_999)], [1200, 0, 4000]);
  });
});

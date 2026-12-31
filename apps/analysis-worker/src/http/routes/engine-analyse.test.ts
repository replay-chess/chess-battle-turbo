// POST /engine/analyse end to end through the worker's real HTTP server (phase-07 plan §12.1 `WK/src/http/
// engine-analyse.test.ts`, §7.7): HMAC through verifyInternal (webwk and opswk accepted, ws refused, unsigned 401), the
// 1 KB body, invalid JSON / body 400, an invalid FEN and a mated position 422 `illegal_position`, an illegal move 422
// `illegal_moves {at}`, the node clamp (and the env default), the eval cache (a second identical request and a
// request at a lower budget are hits; a repetition bypasses it), 503 `busy` when the queue is full and when the wait
// is over 1 s, 504 `timeout` from a search that does not return (the fake engine, held), the lazy start and the idle
// exit, the per-caller rate limit. The interactive lane runs the worker's FakeEngine (ENGINE=fake) and a real SQLite
// eval cache in a temp directory.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import { parseKeyRing, restrictKeyRing, signInternal, WORKER_ACCEPTED_KIDS } from "@repo/contracts/internal/auth";
import {
  ENGINE_ANALYSE_PATH,
  ENGINE_NODES_MAX,
  ENGINE_NODES_MIN,
  EngineAnalyseError,
  EngineAnalyseResponse,
} from "@repo/contracts/internal/engine";
import { EvalCache } from "../../cache/evalcache";
import { FakeEngine } from "../../engine/fake";
import { cacheCandidates, InteractiveEngine, prepare, wireScore } from "../../engine/interactive";
import type { Engine, SearchRequest, SearchResult } from "../../engine/types";
import { silentLogger } from "../../obs/log";
import { Metrics } from "../../obs/metrics";
import { realClock } from "../../scheduler/clock";
import { createHttpServer } from "../server";
import { clampNodes, engineAnalyseRoute, CallerBuckets } from "./engine-analyse";

const key = () => randomBytes(32).toString("base64");
const ring = parseKeyRing(`wk:${key()},webwk:${key()},ws:${key()},opswk:${key()}`);
const accept = restrictKeyRing(ring, WORKER_ACCEPTED_KIDS);
const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
/** G-01's asked position family: a middlegame FEN with captures available. */
const MIDDLE = "r1bq1rk1/pp2bppp/2n1pn2/3p4/2PP4/2N1PN2/PP3PPP/R2QKB1R w KQ - 0 9";
const MATED = "rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3";

/** A fake engine whose searches wait until released (the 504 / busy cases). */
class HeldEngine implements Engine {
  readonly kind = "fake" as const;
  readonly buildId = "fake";
  readonly name = "Held Fake";
  private readonly inner = new FakeEngine();
  private gate: (() => void) | null = null;
  held = 0;
  killed = 0;
  async start() {
    await this.inner.start();
  }
  async newGame() {
    await this.inner.newGame();
  }
  async search(req: SearchRequest): Promise<SearchResult> {
    this.held++;
    await new Promise<void>((r) => (this.gate = r));
    return this.inner.search(req);
  }
  release() {
    this.gate?.();
    this.gate = null;
  }
  kill() {
    this.killed++;
    this.release();
    this.inner.kill();
  }
  async quit() {
    await this.inner.quit();
  }
}

describe("POST /engine/analyse (worker HTTP server, interactive lane, fake engine)", () => {
  const dir = mkdtempSync(join(tmpdir(), "wk-engine-"));
  const metrics = new Metrics({ workerId: "t", bootId: "00000000", version: "0", profile: "sf18-v1" }, Date.now());
  const cache = EvalCache.open({ path: join(dir, "evals.sqlite"), log: silentLogger, metrics, nowMs: () => Date.now() });
  const clock = realClock();
  const fakes: FakeEngine[] = [];
  let mode: "fake" | "held" = "fake";
  const held: HeldEngine[] = [];
  const interactive = new InteractiveEngine({
    factory: () => {
      if (mode === "held") {
        const e = new HeldEngine();
        held.push(e);
        return e;
      }
      const e = new FakeEngine();
      fakes.push(e);
      return e;
    },
    cache,
    cacheEngine: () => "fake",
    cacheBudgets: [200_000, 300_000],
    clock,
    log: silentLogger,
    idleMs: 300,
    searchTimeoutMs: 400,
    queueWaitMs: 250,
  });
  const route = engineAnalyseRoute(interactive, { nodesDefault: 200_000, nodesMax: 300_000, ratePerSec: 1_000 }, { clock, log: silentLogger });
  const server = createHttpServer({
    acceptKeys: accept,
    nowMs: () => Date.now(),
    log: silentLogger,
    kick: () => ({ draining: false, nextRunAt: null }),
    metrics: () => metrics.snapshot(Date.now(), { draining: false, nextRunAtMs: null, lastDrainAtMs: null }),
    ready: () => ({ ready: true, engine: "fake", evalCache: "open", draining: false }),
    engineAnalyse: route,
  });
  let base = "";
  let n = 0;

  before(async () => {
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  after(async () => {
    server.close();
    await interactive.stop();
    cache.close();
  });

  /** A signed request; every body carries a fresh reqId so two requests never share a signature. */
  async function call(body: Record<string, unknown> | string, kid = "webwk") {
    const text = typeof body === "string" ? body : JSON.stringify({ v: 1, reqId: `t-${++n}`, ...body });
    const res = await fetch(`${base}${ENGINE_ANALYSE_PATH}`, {
      method: "POST",
      headers: { ...signInternal({ keys: ring, kid, method: "POST", path: ENGINE_ANALYSE_PATH, body: text, nowMs: Date.now() }), "content-type": "application/json" },
      body: text,
    });
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  }

  it("auth: webwk and opswk are served; the socket kid is 403; unsigned and forged are 401 (verifyInternal)", async () => {
    assert.equal((await call({ fen: START, multipv: 1 })).status, 200);
    assert.equal((await call({ fen: START, multipv: 1 }, "opswk")).status, 200);
    assert.equal((await call({ fen: START, multipv: 1 }, "ws")).status, 403);
    const text = JSON.stringify({ v: 1, fen: START, multipv: 1, reqId: "unsigned" });
    const unsigned = await fetch(`${base}${ENGINE_ANALYSE_PATH}`, { method: "POST", body: text, headers: { "content-type": "application/json" } });
    assert.equal(unsigned.status, 401);
    const forged = signInternal({ keys: parseKeyRing(`webwk:${key()}`), kid: "webwk", method: "POST", path: ENGINE_ANALYSE_PATH, body: text, nowMs: Date.now() });
    assert.equal((await fetch(`${base}${ENGINE_ANALYSE_PATH}`, { method: "POST", body: text, headers: { ...forged } })).status, 401);
    assert.equal((await fetch(`${base}${ENGINE_ANALYSE_PATH}`)).status, 405);
  });

  it("a 200 parses as EngineAnalyseResponse: White's view, UCI lines, the searched FEN after `moves`", async () => {
    const r = await call({ fen: START, moves: ["e2e4", "e7e5"], multipv: 3, nodes: 100_000 });
    assert.equal(r.status, 200);
    const body = EngineAnalyseResponse.parse(r.json);
    assert.equal(body.fen, "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2");
    assert.equal(body.lines.length, 3);
    for (const l of body.lines) assert.ok(prepare(body.fen, l.pvUci.slice(0, 1)).ok, "each line starts with a legal move");
    assert.equal(body.cached, false);
    assert.equal(body.nodes, 100_000);
  });

  it("400 for broken JSON and a body outside the contract; 413 over 1 KB", async () => {
    assert.deepEqual(await call("{not json"), { status: 400, json: { error: "invalid_json" } });
    assert.equal((await call({ fen: START, multipv: 4 })).status, 400);
    assert.equal((await call({ fen: START, multipv: 1, extra: true })).status, 400);
    assert.equal((await call({ fen: START, multipv: 1, nodes: 1.5 })).json.error, "invalid_body");
    assert.equal((await call({ fen: START, multipv: 1, moves: Array.from({ length: 13 }, () => "e2e4") })).status, 400);
    assert.equal((await call({ fen: START, multipv: 1, pad: "x".repeat(1100) })).status, 413);
  });

  it("422 illegal_position for an invalid FEN and a position with no legal move; 422 illegal_moves with its index", async () => {
    for (const fen of ["not a fen", "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBN w KQkq - 0 1", MATED]) {
      const r = await call({ fen, multipv: 1 });
      assert.equal(r.status, 422, fen);
      assert.deepEqual(EngineAnalyseError.parse(r.json), { error: "illegal_position" });
    }
    const r = await call({ fen: START, moves: ["e2e4", "e7e5", "e1e3"], multipv: 1 });
    assert.equal(r.status, 422);
    assert.deepEqual(r.json, { error: "illegal_moves", at: 2 });
  });

  it("nodes: clamped to the env ceiling and the floor; absent → the env default", async () => {
    assert.equal(clampNodes(undefined, { nodesDefault: 200_000, nodesMax: 300_000 }), 200_000);
    assert.equal(clampNodes(10, { nodesDefault: 200_000, nodesMax: 300_000 }), ENGINE_NODES_MIN);
    assert.equal(clampNodes(5_000_000, { nodesDefault: 200_000, nodesMax: 300_000 }), 300_000);
    assert.equal(clampNodes(5_000_000, { nodesDefault: 200_000, nodesMax: 9_000_000 }), ENGINE_NODES_MAX);
    assert.equal(clampNodes("x", { nodesDefault: 200_000, nodesMax: 300_000 }), "x");
    const big = await call({ fen: MIDDLE, multipv: 1, nodes: 5_000_000 });
    assert.equal(big.status, 200);
    assert.equal(big.json.nodes, 300_000, "a request over the ceiling is served at the ceiling");
    const dflt = await call({ fen: MIDDLE, moves: ["h2h3"], multipv: 1 });
    assert.equal(dflt.json.nodes, 200_000, "no nodes → ENGINE_INTERACTIVE_NODES_DEFAULT");
  });

  it("eval cache: the same request and a shallower one are hits (nodes ≥ requested); a repetition bypasses it", async () => {
    const searches = () => fakes.reduce((s, e) => s + e.searches, 0);
    const fen = "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3";
    const s0 = searches();
    const first = await call({ fen, multipv: 2, nodes: 250_000 });
    assert.equal(first.json.cached, false);
    assert.equal(searches(), s0 + 1);
    const again = await call({ fen, multipv: 2, nodes: 250_000 });
    assert.equal(again.json.cached, true);
    assert.deepEqual(again.json.lines, first.json.lines, "a hit equals the search it came from");
    const fewer = await call({ fen, multipv: 1, nodes: 50_000 });
    assert.equal(fewer.json.cached, true, "fewer lines at a lower budget: the deeper row answers");
    assert.deepEqual((fewer.json.lines as unknown[])[0], (first.json.lines as unknown[])[0]);
    const deeper = await call({ fen, multipv: 2, nodes: 300_000 });
    assert.equal(deeper.json.cached, false, "a deeper request than any stored search runs the engine");
    assert.equal(searches(), s0 + 2);
    // Nf3 Nf6 Ng1 Ng8 repeats the start: the searched EPD occurred earlier in the request → no cache read or write.
    const rep = { fen: START, moves: ["g1f3", "g8f6", "f3g1", "f6g8"], multipv: 1, nodes: 120_000 };
    await call(rep);
    const rep2 = await call(rep);
    assert.equal(rep2.json.cached, false);
    assert.deepEqual(cacheCandidates(250_000, 2).slice(0, 2), [
      { nodes: 250_000, multipv: 2 },
      { nodes: 250_000, multipv: 3 },
    ]);
    assert.ok(cacheCandidates(250_000, 1).every((c) => c.nodes >= 250_000));
  });

  it("scores leave as White's view in the stored encoding (cp, or mate as a signed move count)", () => {
    assert.deepEqual(wireScore(270), { cp: 270, mate: null });
    assert.deepEqual(wireScore(-60), { cp: -60, mate: null });
    assert.deepEqual(wireScore(29997), { cp: null, mate: 3 });
    assert.deepEqual(wireScore(-29998), { cp: null, mate: -2 });
  });

  it("finds a mate in one from the side to move's view and reports it for White", async () => {
    // Black to move mates with Qh4# (fool's mate): mate < 0 = Black mates.
    const r = await call({ fen: "rnbqkbnr/pppp1ppp/8/4p3/6P1/5P2/PPPPP2P/RNBQKBNR b KQkq - 0 2", multipv: 1, nodes: 60_000 });
    const body = EngineAnalyseResponse.parse(r.json);
    assert.deepEqual(body.lines[0], { cp: null, mate: -1, pvUci: ["d8h4"] });
  });

  it("504 timeout when a search does not return in time; the process is killed and the next request starts a new one", async () => {
    mode = "held";
    await interactive.stop();
    // stop() refuses new work; a fresh lane for the held cases.
    const lane = new InteractiveEngine({
      factory: () => {
        const e = new HeldEngine();
        held.push(e);
        return e;
      },
      cache: null,
      cacheEngine: () => "fake",
      clock,
      log: silentLogger,
      idleMs: 300,
      searchTimeoutMs: 300,
      queueWaitMs: 200,
      queueMax: 2,
    });
    const r = await lane.analyse({ fen: MIDDLE, moves: [], multipv: 1, nodes: 50_000, reqId: "slow" });
    assert.deepEqual(r, { status: 504, body: { error: "timeout" } });
    assert.equal(held[0]!.killed, 1, "the held process was killed");
    assert.equal(lane.starts, 1);
    const next = lane.analyse({ fen: MIDDLE, moves: [], multipv: 1, nodes: 50_000, reqId: "after" });
    await new Promise((res) => setTimeout(res, 50));
    held[1]!.release();
    assert.equal((await next).status, 200);
    assert.equal(lane.starts, 2, "a new process after the timeout");

    // 503 busy: one running, queueMax (2) waiting, the next refused at once; a waiter past queueWaitMs is refused.
    const running = lane.analyse({ fen: MIDDLE, moves: [], multipv: 1, nodes: 50_000, reqId: "r1" });
    await new Promise((res) => setTimeout(res, 20));
    const w1 = lane.analyse({ fen: MIDDLE, moves: [], multipv: 1, nodes: 50_000, reqId: "w1" });
    const w2 = lane.analyse({ fen: MIDDLE, moves: [], multipv: 1, nodes: 50_000, reqId: "w2" });
    assert.equal(lane.waiting, 2);
    assert.deepEqual(await lane.analyse({ fen: MIDDLE, moves: [], multipv: 1, nodes: 50_000, reqId: "full" }), { status: 503, body: { error: "busy" } });
    assert.deepEqual(await w1, { status: 503, body: { error: "busy" } }, "waited past ENGINE_QUEUE_WAIT_MS");
    assert.deepEqual(await w2, { status: 503, body: { error: "busy" } });
    held.at(-1)!.release();
    assert.equal((await running).status, 200);
    await lane.stop();
  });

  it("starts the process lazily and exits it after the idle time", async () => {
    const engines: FakeEngine[] = [];
    const lane = new InteractiveEngine({
      factory: () => {
        const e = new FakeEngine();
        engines.push(e);
        return e;
      },
      cache: null,
      cacheEngine: () => "fake",
      clock,
      log: silentLogger,
      idleMs: 150,
    });
    assert.equal(lane.state, "idle");
    assert.equal(engines.length, 0, "no process before the first request");
    assert.equal((await lane.analyse({ fen: MIDDLE, moves: [], multipv: 1, nodes: 50_000, reqId: "a" })).status, 200);
    assert.equal(lane.state, "ready");
    await new Promise((res) => setTimeout(res, 300));
    assert.equal(lane.state, "idle", "exited after ENGINE_INTERACTIVE_IDLE_MS");
    assert.equal((await lane.analyse({ fen: MIDDLE, moves: ["h2h3"], multipv: 1, nodes: 50_000, reqId: "b" })).status, 200);
    assert.equal(lane.starts, 2);
    await lane.stop();
  });

  it("the per-caller bucket refuses past its rate and refills", () => {
    let t = 0;
    const b = new CallerBuckets(3, () => t);
    assert.deepEqual([b.take("webwk"), b.take("webwk"), b.take("webwk"), b.take("webwk")], [true, true, true, false]);
    assert.equal(b.take("opswk"), true, "per caller");
    t += 400;
    assert.equal(b.take("webwk"), true, "refilled");
  });
});

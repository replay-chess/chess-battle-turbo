// AD-2 adapter (lib/launch/p12/admin-health.ts): the socket and worker `/ready` probes against real local HTTP servers
// answering the bodies P2's socket (`readiness()`) and P3's worker (`/ready`) send, the queue status rule, and the
// whole read. The queue SQL on a real Postgres is admin-health.int.test.ts.
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, it } from "node:test";
import {
  LAUNCH_HEALTH_MIN_PRIORITY,
  LAUNCH_QUEUE_SQL,
  describeLaunchHealth,
  probeReady,
  queueStatusOf,
  readLaunchHealth,
  readyUrlsFor,
  type QueueReader,
} from "./admin-health";

type Reply = { status: number; body: unknown; delayMs?: number };
let replies: Record<string, Reply> = {};
let server: Server;
let origin = "";

before(async () => {
  server = createServer((req, res) => {
    const r = replies[req.url ?? ""] ?? { status: 404, body: { error: "not_found" } };
    setTimeout(() => {
      res.writeHead(r.status, { "content-type": "application/json" });
      res.end(typeof r.body === "string" ? r.body : JSON.stringify(r.body));
    }, r.delayMs ?? 0);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

const now = () => new Date("2026-12-16T10:00:00.000Z");
const deps = { fetch: (u: string, i: RequestInit) => fetch(u, i), timeoutMs: 400, now };
const queueOf =
  (queued: number, oldestSec: number): QueueReader =>
  async (sql, params) => {
    assert.equal(sql, LAUNCH_QUEUE_SQL);
    assert.deepEqual(params, [LAUNCH_HEALTH_MIN_PRIORITY]);
    return { queued, oldestSec };
  };

describe("probeReady", () => {
  it("200 { ready: true } is ready", async () => {
    replies = { "/ready": { status: 200, body: { ready: true, draining: false, restored: true, outboxOldestMs: 0, dbOkAt: 1 } } };
    const h = await probeReady(`${origin}/ready`, deps);
    assert.equal(h.status, "ready");
    assert.equal(h.httpStatus, 200);
    assert.equal(h.detail, null);
    assert.equal(h.checkedAt, "2026-12-16T10:00:00.000Z");
  });

  it("503 while draining (the socket's body) is not_ready with the reason", async () => {
    replies = { "/ready": { status: 503, body: { ready: false, draining: true, restored: true, outboxOldestMs: 0, dbOkAt: null } } };
    const h = await probeReady(`${origin}/ready`, deps);
    assert.equal(h.status, "not_ready");
    assert.match(h.detail!, /^draining/);
  });

  it("an HTTP error is down, a refused connection is down, a timeout is unknown", async () => {
    replies = { "/worker/ready": { status: 502, body: "bad gateway" } };
    assert.equal((await probeReady(`${origin}/worker/ready`, deps)).status, "down");
    assert.equal((await probeReady("http://127.0.0.1:1/ready", deps)).status, "down");
    replies = { "/ready": { status: 200, body: { ready: true }, delayMs: 1_500 } };
    const slow = await probeReady(`${origin}/ready`, deps);
    assert.equal(slow.status, "unknown");
    assert.match(slow.detail!, /timeout after 400 ms/);
  });

  it("a 200 without ready: true is not_ready (never trusted as healthy)", async () => {
    replies = { "/ready": { status: 200, body: "<html>" } };
    assert.equal((await probeReady(`${origin}/ready`, deps)).status, "not_ready");
  });
});

describe("queue status (P12 §8.9 oldest-job rule)", () => {
  it("normal < 5 min, busy < 15 min, backed_up after", () => {
    assert.equal(queueStatusOf(0), "normal");
    assert.equal(queueStatusOf(299), "normal");
    assert.equal(queueStatusOf(300), "busy");
    assert.equal(queueStatusOf(899), "busy");
    assert.equal(queueStatusOf(900), "backed_up");
  });
});

describe("readLaunchHealth", () => {
  it("all healthy: ok, one line for the runbook", async () => {
    replies = { "/ready": { status: 200, body: { ready: true } }, "/worker/ready": { status: 200, body: { ready: true } } };
    const h = await readLaunchHealth({ ...readyUrlsFor(origin), readQueue: queueOf(2, 40), fetch: deps.fetch, now });
    assert.equal(h.ok, true);
    assert.equal(h.queue.status, "normal");
    assert.match(describeLaunchHealth(h), /^socket ready \d+ ms · worker ready \d+ ms · queue normal: 2 due at priority >= 80, oldest 40 s$/);
  });

  it("a worker 503, a backed-up queue or a failed queue read make it not ok, never a throw", async () => {
    replies = { "/ready": { status: 200, body: { ready: true } }, "/worker/ready": { status: 503, body: { ready: false } } };
    const a = await readLaunchHealth({ ...readyUrlsFor(`${origin}/`), readQueue: queueOf(0, 0), fetch: deps.fetch, now });
    assert.equal(a.ok, false);
    assert.equal(a.worker.status, "not_ready");

    replies["/worker/ready"] = { status: 200, body: { ready: true } };
    const b = await readLaunchHealth({ ...readyUrlsFor(origin), readQueue: queueOf(40, 1_200), fetch: deps.fetch, now });
    assert.equal(b.ok, false);
    assert.equal(b.queue.status, "backed_up");

    const c = await readLaunchHealth({
      ...readyUrlsFor(origin),
      readQueue: async () => {
        throw new Error("connect failed for postgresql://u:secret@db.example/x");
      },
      fetch: deps.fetch,
      now,
    });
    assert.equal(c.queue.status, "unknown");
    assert.doesNotMatch(c.queue.detail!, /secret/);
    assert.equal(c.ok, false);
  });

  it("readyUrlsFor: the Caddy site serves both /ready and /worker/ready", () => {
    assert.deepEqual(readyUrlsFor("https://ws-chess.playchess.tech/"), {
      socketReadyUrl: "https://ws-chess.playchess.tech/ready",
      workerReadyUrl: "https://ws-chess.playchess.tech/worker/ready",
    });
  });
});

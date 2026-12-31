// fix-r27: `ws.command_ms{cmd}` around every command, the Sentry user of an error entry, and the web heartbeat
// (`web.health.up` / `web.health.ms`).
import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import type { Socket } from "socket.io";
import { registerCommands } from "../src/commands";
import type { CommandContext, CommandTable } from "../src/commands/context";
import { sentryUserOf } from "../src/obs/sentry";
import { checkWebHealth, startWebHealth, WEB_HEALTH_PATH } from "../src/obs/web-health";
import { createMemoryMetrics, type LogFields } from "../src/ports";

function harness(table: CommandTable) {
  const metrics = createMemoryMetrics();
  const errors: Array<[string, LogFields | undefined]> = [];
  const socket = Object.assign(new EventEmitter(), { data: { userRef: "cuserreference0000000001" }, disconnect() {} });
  const ctx = {
    now: () => Date.now(),
    metrics,
    log: { debug() {}, info() {}, warn() {}, error: (m: string, f?: LogFields) => void errors.push([m, f]) },
  } as unknown as CommandContext;
  registerCommands(socket as unknown as Socket, ctx, table);
  const send = (name: string, payload: unknown) =>
    new Promise<unknown>((resolve) => {
      socket.emit(name, payload, resolve);
    });
  return { metrics, errors, send };
}

const samplesOf = (m: ReturnType<typeof createMemoryMetrics>) => [...m.samples.entries()].filter(([k]) => k.startsWith("ws.command_ms"));

const REF = "cgamereference0000000001";

test("ws.command_ms{cmd} is sampled once for a sync, an async and a failing command", async () => {
  const h = harness({
    "queue:leave": () => ({ ok: true }),
    "game:leave": async () => ({ ok: true }),
    "game:resign": async () => {
      throw new Error("boom");
    },
  } as unknown as CommandTable);
  assert.deepEqual(await h.send("queue:leave", {}), { ok: true });
  assert.deepEqual(await h.send("game:leave", { ref: REF }), { ok: true });
  assert.deepEqual(await h.send("game:resign", { ref: REF }), { ok: false, code: "internal" });
  const samples = samplesOf(h.metrics);
  assert.deepEqual(
    samples.map(([key]) => key).sort(),
    ["ws.command_ms{cmd=game:leave}", "ws.command_ms{cmd=game:resign}", "ws.command_ms{cmd=queue:leave}"],
  );
  for (const [, values] of samples) {
    assert.equal(values.length, 1);
    assert.ok(values[0]! >= 0);
  }
  // An invalid payload never reaches a handler and is not timed.
  await h.send("game:leave", { ref: 7 });
  assert.equal(samplesOf(h.metrics).find(([k]) => k.includes("game:leave"))![1].length, 1);
  // The failed command's error entry names the connection's opaque user reference (the Sentry user id).
  assert.deepEqual(h.errors, [["command failed", { cmd: "game:resign", game: REF, user: "cuserreference0000000001" }]]);
});

test("a throwing metrics sink never fails a command", async () => {
  const metrics = createMemoryMetrics();
  const socket = Object.assign(new EventEmitter(), { data: {}, disconnect() {} });
  const ctx = {
    now: () => Date.now(),
    metrics: {
      count: metrics.count.bind(metrics),
      sample: () => {
        throw new Error("sink down");
      },
    },
    log: { debug() {}, info() {}, warn() {}, error() {} },
  } as unknown as CommandContext;
  registerCommands(socket as unknown as Socket, ctx, { "queue:leave": () => ({ ok: true }) } as unknown as CommandTable);
  const ack = await new Promise<unknown>((resolve) => socket.emit("queue:leave", {}, resolve));
  assert.deepEqual(ack, { ok: true });
});

test("the Sentry user of an entry is the opaque user reference, never free text", () => {
  assert.deepEqual(sentryUserOf({ user: "cuserreference0000000001" }), { id: "cuserreference0000000001" });
  assert.equal(sentryUserOf({ user: "someone@example.com" }), null);
  assert.equal(sentryUserOf({ user: "Some Name" }), null);
  assert.equal(sentryUserOf({ game: "g1" }), null);
  assert.equal(sentryUserOf(undefined), null);
});

function gaugeSink() {
  const out: Array<[string, number, Record<string, string>]> = [];
  return { out, sink: { gauge: (n: string, v: number, t: Record<string, string>) => void out.push([n, v, t]) } };
}

test("web heartbeat: 200 → up 1 with the time; the URL is WEB_APP_URL + /api/health", async () => {
  const { out, sink } = gaugeSink();
  let url = "";
  let t = 1_000;
  const res = await checkWebHealth({
    webAppUrl: "https://web.example/",
    sink,
    base: { env: "test" },
    now: () => (t += 60),
    fetchImpl: (async (u: unknown) => ((url = String(u)), new Response("{}", { status: 200 }))) as unknown as typeof fetch,
  });
  assert.equal(url, `https://web.example${WEB_HEALTH_PATH}`);
  assert.deepEqual(res, { up: 1, ms: 60 });
  assert.deepEqual(out, [
    ["web.health.up", 1, { env: "test" }],
    ["web.health.ms", 60, { env: "test" }],
  ]);
});

test("web heartbeat: a 503, a network error and a timeout are up 0; nothing throws and nothing is retried", async () => {
  let calls = 0;
  const cases: Array<typeof fetch> = [
    (async () => (calls++, new Response("", { status: 503 }))) as unknown as typeof fetch,
    (async () => (calls++, Promise.reject(new TypeError("fetch failed")))) as unknown as typeof fetch,
    ((_u: unknown, init?: { signal?: AbortSignal }) =>
      new Promise((_resolve, reject) => {
        calls++;
        // AbortSignal.timeout's timer is unref'd: with nothing else pending the event loop would end before the
        // abort fires (seen on CI's Node 22). A referenced timer stands in for the open socket of a real request.
        const open = setInterval(() => undefined, 1_000);
        init?.signal?.addEventListener("abort", () => (clearInterval(open), reject(init.signal!.reason)));
      })) as unknown as typeof fetch,
  ];
  for (const fetchImpl of cases) {
    const { out, sink } = gaugeSink();
    const res = await checkWebHealth({ webAppUrl: "https://web.example", sink, fetchImpl, timeoutMs: 30 });
    assert.equal(res.up, 0);
    assert.equal(out[0]![0], "web.health.up");
    assert.equal(out[0]![1], 0);
    assert.equal(out[1]![0], "web.health.ms");
  }
  assert.equal(calls, 3);
  const broken = { gauge: () => { throw new Error("sink down"); } };
  await assert.doesNotReject(checkWebHealth({ webAppUrl: "https://web.example", sink: broken, fetchImpl: cases[0]! }));
});

test("web heartbeat: the timer checks every interval and stops", async () => {
  const { out, sink } = gaugeSink();
  const hb = startWebHealth({
    webAppUrl: "https://web.example",
    sink,
    everyMs: 15,
    fetchImpl: (async () => new Response("{}", { status: 200 })) as unknown as typeof fetch,
  });
  await new Promise((r) => setTimeout(r, 80));
  hb.stop();
  const n = out.length;
  assert.ok(n >= 2, "at least one check");
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(out.length, n, "stopped");
});

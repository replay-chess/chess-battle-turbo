// api()'s lost-request policy (fix-r3, staging 2026-12-04: POST /api/challenges and DELETE /api/challenges/<code>
// aborted by the client at 15.0 s with an immediate retry answering in ~1 s; /api/me/search cut off at 8 s twice):
// a hedged second attempt after the route class's first-byte deadline, first answer wins, at most two attempts, never
// for a request that may not be sent twice; slow or hedged requests are reported.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, mock, test } from "node:test";
import { onlineManager } from "@tanstack/react-query";
import { api } from "./client";
import { ApiError, resetApiErrorDeps, setApiErrorDeps, type SlowRequestReport } from "./errors";
import { REQUEST_CLASSES, hedgeDelayMs, requestPolicy } from "./request-policy";

type Call = { url: string; init: RequestInit; resolve: (r: Response) => void; reject: (e: unknown) => void };
let calls: Call[];
const realFetch = globalThis.fetch;
let reports: SlowRequestReport[];

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const flush = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

beforeEach(() => {
  calls = [];
  reports = [];
  globalThis.fetch = ((input: RequestInfo | URL, init: RequestInit = {}) =>
    new Promise<Response>((resolve, reject) => {
      calls.push({ url: String(input), init, resolve, reject });
      init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
    })) as typeof fetch;
  setApiErrorDeps({ telemetry: { errorToast: () => undefined, slowRequest: (r) => void reports.push(r) } });
  mock.timers.enable({ apis: ["setTimeout", "Date"] });
});

afterEach(() => {
  mock.timers.reset();
  globalThis.fetch = realFetch;
  onlineManager.setOnline(true);
  resetApiErrorDeps();
});

const header = (c: Call, name: string) => new Headers(c.init.headers).get(name);

describe("the request policy table", () => {
  test("reads, search and health are hedged; challenge writes only when verified idempotent; everything else never", () => {
    assert.equal(requestPolicy("GET", "/api/me").cls, "read");
    assert.equal(requestPolicy("GET", "/api/me/search").cls, "search");
    assert.equal(requestPolicy("GET", "/api/health").cls, "health");
    assert.equal(requestPolicy("GET", "/api/billing/details").firstByteMs, null);
    assert.equal(requestPolicy("GET", "/api/me/games/export.pgn").firstByteMs, null);
    assert.equal(requestPolicy("POST", "/api/challenges", { idempotencyKey: "k" }).cls, "challenge-write");
    assert.equal(requestPolicy("POST", "/api/challenges").firstByteMs, null, "CHL-1 without its key is never sent twice");
    assert.equal(requestPolicy("POST", "/api/challenges/AB12CD34/accept").cls, "challenge-write");
    assert.equal(requestPolicy("POST", "/api/challenges/AB12CD34/decline").cls, "challenge-write");
    assert.equal(requestPolicy("DELETE", "/api/challenges/AB12CD34").cls, "challenge-write");
    for (const [m, p] of [
      ["POST", "/api/games"],
      ["POST", "/api/billing/refresh"],
      ["POST", "/api/subscription/change-plan/preview"],
      ["PATCH", "/api/me/prefs"],
      ["DELETE", "/api/me"],
      ["POST", "/api/share"],
    ] as const) {
      assert.equal(requestPolicy(m, p, { idempotencyKey: "k" }).firstByteMs, null, `${m} ${p}`);
    }
    assert.equal(requestPolicy("GET", "/api/me", { keepalive: true }).firstByteMs, null);
    assert.equal(REQUEST_CLASSES.read.firstByteMs, 3_500);
    const d = [0, 0.5, 1].map((r) => hedgeDelayMs(4_000, () => r));
    assert.deepEqual(d, [3_600, 4_000, 4_400], "±10 % jitter");
  });
});

describe("hedged attempts (fake timers)", () => {
  test("a GET with no headers by the deadline: a second attempt (no-store, x-rc-attempt 2) answers; the first is aborted", async () => {
    const p = api("/api/me", { hedgeAfterMs: 3_500 });
    await flush();
    assert.equal(calls.length, 1);
    mock.timers.tick(3_499);
    await flush();
    assert.equal(calls.length, 1);
    mock.timers.tick(1);
    await flush();
    assert.equal(calls.length, 2);
    assert.equal(calls[1]!.init.cache, "no-store");
    assert.equal(header(calls[1]!, "x-rc-attempt"), "2");
    assert.equal(header(calls[0]!, "x-rc-attempt"), null);
    calls[1]!.resolve(json({ data: { who: "second" } }));
    assert.deepEqual((await p).data, { who: "second" });
    assert.equal(calls[0]!.init.signal?.aborted, true, "the loser is aborted");
    assert.equal(reports.length, 1);
    assert.equal(reports[0]!.hedged, true);
    assert.equal(reports[0]!.hedgeWon, true);
    assert.equal(reports[0]!.attempt, 2);
    assert.equal(reports[0]!.outcome, "ok");
  });

  test("the first attempt answering after the hedge started wins; the second is aborted; never a third", async () => {
    const p = api("/api/challenges/AB12CD34", { method: "DELETE", hedgeAfterMs: 4_000 });
    await flush();
    mock.timers.tick(4_000);
    await flush();
    assert.equal(calls.length, 2);
    calls[0]!.resolve(new Response(null, { status: 204 }));
    await p;
    assert.equal(calls[1]!.init.signal?.aborted, true);
    mock.timers.tick(20_000);
    await flush();
    assert.equal(calls.length, 2);
    assert.equal(reports[0]!.hedgeWon, false);
  });

  test("CHL-1 with its key is hedged with the same key; a non-idempotent POST never is", async () => {
    const created = api("/api/challenges", { method: "POST", body: { tc: "5+3" }, idempotencyKey: "0b7c3a5e-6a51-4a7e-9a55-0f5c1c2e9d11", hedgeAfterMs: 4_000 });
    await flush();
    mock.timers.tick(4_000);
    await flush();
    assert.equal(calls.length, 2);
    assert.equal(header(calls[1]!, "idempotency-key"), "0b7c3a5e-6a51-4a7e-9a55-0f5c1c2e9d11");
    assert.equal(calls[1]!.init.body, calls[0]!.init.body);
    calls[1]!.resolve(json({ data: { code: "AB12CD34" } }, 201));
    await created;

    calls = [];
    const bot = api("/api/games", { method: "POST", body: { mode: "BOT" }, idempotencyKey: "0b7c3a5e-6a51-4a7e-9a55-0f5c1c2e9d12", hedgeAfterMs: 4_000 });
    await flush();
    mock.timers.tick(14_999);
    await flush();
    assert.equal(calls.length, 1, "POST /api/games is not on the verified list");
    mock.timers.tick(1);
    await assert.rejects(bot, (e: unknown) => e instanceof ApiError && e.code === "timeout");
  });

  test("a first attempt that fails at once starts the second without waiting for the deadline (GET only)", async () => {
    const p = api("/api/me");
    await flush();
    calls[0]!.reject(new TypeError("Failed to fetch"));
    await flush();
    mock.timers.tick(250);
    await flush();
    assert.equal(calls.length, 2);
    calls[1]!.resolve(json({ data: 1 }));
    assert.equal((await p).data, 1);

    calls = [];
    const post = api("/api/billing/refresh", { method: "POST" });
    await flush();
    calls[0]!.reject(new TypeError("Failed to fetch"));
    await assert.rejects(post, (e: unknown) => e instanceof ApiError && e.code === "network");
    assert.equal(calls.length, 1);
  });

  test("hedgeAfterMs: null turns the hedge off; the caller's abort ends both attempts as aborted", async () => {
    const off = api("/api/me", { hedgeAfterMs: null, timeoutMs: 10_000 });
    await flush();
    mock.timers.tick(9_999);
    await flush();
    assert.equal(calls.length, 1);
    mock.timers.tick(1);
    await assert.rejects(off, (e: unknown) => e instanceof ApiError && e.code === "timeout");
    assert.equal(reports.at(-1)!.phase, "no_headers");
    assert.equal(reports.at(-1)!.outcome, "timeout");

    calls = [];
    const ctrl = new AbortController();
    const p = api("/api/me", { signal: ctrl.signal, hedgeAfterMs: 1_000 });
    await flush();
    mock.timers.tick(1_000);
    await flush();
    assert.equal(calls.length, 2);
    ctrl.abort();
    await assert.rejects(p, (e: unknown) => e instanceof ApiError && e.code === "aborted");
    assert.ok(calls.every((c) => c.init.signal?.aborted));
  });

  test("onHedge is called once when the second attempt starts", async () => {
    let hedges = 0;
    const p = api("/api/challenges/AB12CD34/accept", { method: "POST", hedgeAfterMs: 4_000, onHedge: () => hedges++ });
    await flush();
    mock.timers.tick(4_000);
    await flush();
    assert.equal(hedges, 1);
    calls[1]!.resolve(json({ data: { gameRef: "x" } }));
    await p;
  });

  test("a slow request is reported with the phase it had reached (headers came, the body was slow)", async () => {
    const p = api("/api/me", { hedgeAfterMs: null });
    await flush();
    mock.timers.tick(1_000);
    let release: (v: string) => void = () => undefined;
    const slowBody = new Promise<string>((r) => (release = r));
    const res = json({ data: 1 });
    Object.defineProperty(res, "text", { value: () => slowBody });
    calls[0]!.resolve(res);
    await flush();
    mock.timers.tick(5_000);
    release(JSON.stringify({ data: 1 }));
    await p;
    assert.equal(reports.length, 1);
    assert.equal(reports[0]!.phase, "body_pending");
    assert.equal(reports[0]!.hedged, false);
    assert.ok(reports[0]!.durationMs >= 5_000);
  });

  test("a fast request is not reported", async () => {
    const p = api("/api/me");
    await flush();
    calls[0]!.resolve(json({ data: 1 }));
    await p;
    assert.equal(reports.length, 0);
  });
});

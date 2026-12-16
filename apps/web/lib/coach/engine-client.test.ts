// The coach's engine budget (2026-12 dev browser pass: a legal typed what-if got "engine unavailable" because the fixed
// 2.5 s budget does not cover a US East → Mumbai call to a busy 1-CPU worker): the timeout and the what-if node
// budget come from env, with safe defaults and clamping.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ENGINE_NODES_MAX, ENGINE_NODES_MIN } from "@repo/contracts/internal/engine";
import { COACH_ENGINE_TIMEOUT_DEFAULT_MS, COACH_WHATIF_NODES_DEFAULT, engineTimeoutMs, whatIfNodes } from "./engine-client";

describe("engine budget from env", () => {
  it("defaults: 5 s for the call, 100k nodes for a what-if", () => {
    assert.equal(engineTimeoutMs({}), COACH_ENGINE_TIMEOUT_DEFAULT_MS);
    assert.equal(COACH_ENGINE_TIMEOUT_DEFAULT_MS, 5_000);
    assert.equal(whatIfNodes({}), COACH_WHATIF_NODES_DEFAULT);
    assert.equal(COACH_WHATIF_NODES_DEFAULT, 100_000);
  });
  it("reads and clamps the values; a bad one is the default", () => {
    assert.equal(engineTimeoutMs({ COACH_ENGINE_TIMEOUT_MS: "7000" }), 7_000);
    assert.equal(engineTimeoutMs({ COACH_ENGINE_TIMEOUT_MS: "100" }), 1_000);
    assert.equal(engineTimeoutMs({ COACH_ENGINE_TIMEOUT_MS: "99999" }), 15_000);
    assert.equal(engineTimeoutMs({ COACH_ENGINE_TIMEOUT_MS: "soon" }), 5_000);
    assert.equal(whatIfNodes({ COACH_WHATIF_NODES: "1" }), ENGINE_NODES_MIN);
    assert.equal(whatIfNodes({ COACH_WHATIF_NODES: "9999999" }), ENGINE_NODES_MAX);
    assert.equal(whatIfNodes({ COACH_WHATIF_NODES: "150000" }), 150_000);
  });
});

// Round 7 E (dev: a legal what-if answered "engine unavailable" in 1.4 s and no line reached the Vercel logs): the
// configuration by name, the failure detail as names (an error code, never text), the last call for the deep health
// check, and nothing secret in any of it. No network: a fake transport.
import { randomBytes } from "node:crypto";
import {
  analysePosition,
  engineConfig,
  engineHealth,
  engineLastCall,
  fetchErrorCode,
  recordEngineCall,
  resetEngineLastCallForTests,
  type EngineTransport,
} from "./engine-client";

const KEY = randomBytes(32).toString("base64");
const OTHER = randomBytes(32).toString("base64");
const URL_ = "https://worker.example.test";
const ENV = { ANALYSIS_WORKER_URL: URL_, INTERNAL_API_SECRET: `webwk:${KEY}` };
const BODY = { v: 1 as const, fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", moves: ["e2e4"], multipv: 1, nodes: 100_000, reqId: "whatif-t1" };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const fail = (code: string): EngineTransport => async () => {
  throw Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error(`connect ${code} 10.0.0.1:443`), { code }) });
};

describe("engineConfig: why the engine is not configured, by name", () => {
  it("each reason", () => {
    assert.deepEqual(engineConfig(ENV), { configured: true });
    assert.deepEqual(engineConfig({ ...ENV, ANALYSIS_WORKER_URL: " " }), { configured: false, reason: "no_url" });
    assert.deepEqual(engineConfig({ ...ENV, ANALYSIS_WORKER_URL: "80.225.200.210:8080" }), { configured: false, reason: "bad_url" });
    assert.deepEqual(engineConfig({ ...ENV, ANALYSIS_WORKER_URL: "ftp://worker" }), { configured: false, reason: "bad_url" });
    assert.deepEqual(engineConfig({ ANALYSIS_WORKER_URL: URL_ }), { configured: false, reason: "no_secret" });
    assert.deepEqual(engineConfig({ ...ENV, INTERNAL_API_SECRET: `wk:${OTHER}` }), { configured: false, reason: "no_webwk_key" });
    assert.deepEqual(engineConfig({ ...ENV, INTERNAL_API_SECRET: "webwk:c2hvcnQ" }), { configured: false, reason: "secret_malformed" }, "a key under 32 bytes");
    assert.deepEqual(engineConfig({ ...ENV, INTERNAL_API_SECRET: "a bare legacy secret" }), { configured: false, reason: "no_webwk_key" }, "a bare value is the `web` kid");
  });
});

describe("analysePosition failures, in names (no network)", () => {
  it("not configured: the reason enum as detail, no call made", async () => {
    let calls = 0;
    const transport: EngineTransport = async () => (calls++, json(200, {}));
    const r = await analysePosition(BODY, { env: { ...ENV, INTERNAL_API_SECRET: `wk:${OTHER}` }, transport });
    assert.deepEqual([r.ok, !r.ok && r.reason, !r.ok && r.detail, calls], [false, "not_configured", "no_webwk_key", 0]);
    const bad = await analysePosition(BODY, { env: { ...ENV, ANALYSIS_WORKER_URL: "worker:8080" }, transport });
    assert.deepEqual([!bad.ok && bad.reason, !bad.ok && bad.detail], ["not_configured", "bad_url"]);
  });
  it("401 / 403 from the worker: not_configured with the status (the fast path of a wrong key or clock)", async () => {
    const r = await analysePosition(BODY, { env: ENV, transport: async () => json(401, { error: "unauthorized" }) });
    assert.ok(!r.ok && r.reason === "not_configured" && r.status === 401);
  });
  it("a proxy's 502 / a 404: bad_response with the status", async () => {
    const r = await analysePosition(BODY, { env: ENV, transport: async () => new Response("<html>Bad Gateway</html>", { status: 502 }) });
    assert.ok(!r.ok && r.reason === "bad_response" && r.status === 502);
  });
  it("connection refused twice: unavailable, the error code in the detail (one retry)", async () => {
    let calls = 0;
    const refused = fail("ECONNREFUSED");
    const r = await analysePosition(BODY, { env: ENV, transport: async (u, i) => (calls++, refused(u, i)) });
    assert.equal(calls, 2);
    assert.ok(!r.ok && r.reason === "unavailable");
    assert.equal(!r.ok && r.detail, "connect error (ECONNREFUSED)");
  });
  it("a TLS failure: unavailable at once, 'fetch failed (CODE)', no retry", async () => {
    let calls = 0;
    const tls = fail("ERR_TLS_CERT_ALTNAME_INVALID");
    const r = await analysePosition(BODY, { env: ENV, transport: async (u, i) => (calls++, tls(u, i)) });
    assert.equal(calls, 1);
    assert.equal(!r.ok && r.detail, "fetch failed (ERR_TLS_CERT_ALTNAME_INVALID)");
  });
  it("fetchErrorCode keeps names only", () => {
    assert.equal(fetchErrorCode(Object.assign(new Error("x"), { cause: { code: "UND_ERR_CONNECT_TIMEOUT" } })), "UND_ERR_CONNECT_TIMEOUT");
    assert.equal(fetchErrorCode(Object.assign(new Error("x"), { code: "secret value with spaces" })), null);
    assert.equal(fetchErrorCode(new Error("plain")), null);
    assert.equal(fetchErrorCode("text"), null);
  });
});

describe("the deep health engine block", () => {
  it("configured + reason, the last call (names, status, ms, at), never a URL or key", () => {
    resetEngineLastCallForTests();
    assert.deepEqual(engineHealth(ENV), { configured: true, timeoutMs: 5_000, lastCall: null });
    recordEngineCall({ ok: false, reason: "not_configured", status: 401, ms: 1_412, detail: "the worker refused the signature (401: the webwk key, the signed path or the clock)" }, "whatif", new Date("2026-12-15T10:00:00Z"));
    const h = engineHealth({ ANALYSIS_WORKER_URL: URL_ });
    assert.deepEqual(h, {
      configured: false,
      reason: "no_secret",
      timeoutMs: 5_000,
      lastCall: { ok: false, reason: "not_configured", status: 401, ms: 1_412, at: "2026-12-15T10:00:00.000Z", purpose: "whatif", detail: "the worker refused the signature (401: the webwk key, the signed path or the clock)" },
    });
    const text = JSON.stringify(engineHealth(ENV));
    assert.ok(!text.includes(KEY) && !text.includes("worker.example.test"), text);
  });
  it("an aborted call (a Stop) is not recorded; a success is", () => {
    resetEngineLastCallForTests();
    recordEngineCall({ ok: false, reason: "aborted", ms: 3 }, "whatif");
    assert.equal(engineLastCall(), null);
    recordEngineCall({ ok: true, ms: 640, result: {} as never }, "whatif", new Date("2026-12-15T10:00:01Z"));
    assert.deepEqual(engineLastCall(), { ok: true, reason: null, status: 200, ms: 640, at: "2026-12-15T10:00:01.000Z", purpose: "whatif", detail: null });
  });
});

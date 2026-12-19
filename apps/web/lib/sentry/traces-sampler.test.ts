import { test } from "node:test";
import assert from "node:assert/strict";
import { ACCOUNTS_TRACE_RATE, CATALOG_TRACE_RATE, COACH_TRACE_RATE, DEFAULT_TRACE_RATE, LEARN_TRACE_RATE, TRAIN_ATTEMPTS_TRACE_RATE, dropNotModifiedPoll, sampleRateForPath, samplingMethod, samplingPath, tracesSampler } from "./traces-sampler";
import { sentryScrubOptions } from "./scrub";

test("health checks are never traced", () => {
  assert.equal(sampleRateForPath("/api/health", "dev"), 0);
  assert.equal(sampleRateForPath("/api/healthcheck", "production"), 0);
});

test("billing and webhook routes are always traced", () => {
  for (const path of [
    "/api/webhook/dodo-payments",
    "/api/webhook/clerk",
    "/api/checkout",
    "/api/subscription",
    "/api/subscription/cancel",
    "/api/billing/refresh",
  ]) {
    assert.equal(sampleRateForPath(path, "production"), 1, path);
  }
});

test("/api/me and other API routes sample at the default rate", () => {
  assert.equal(sampleRateForPath("/api/me", "dev"), DEFAULT_TRACE_RATE);
  assert.equal(sampleRateForPath("/api/chess/move", "dev"), DEFAULT_TRACE_RATE);
  // A prefix that only looks like a billing route.
  assert.equal(sampleRateForPath("/api/checkouts", "production"), DEFAULT_TRACE_RATE);
});

test("pages: 1.0 on dev, 0.1 elsewhere", () => {
  assert.equal(sampleRateForPath("/play", "dev"), 1);
  assert.equal(sampleRateForPath("/play", "production"), DEFAULT_TRACE_RATE);
  assert.equal(sampleRateForPath("/play", undefined), DEFAULT_TRACE_RATE);
});

test("unknown path falls back to the default", () => {
  assert.equal(sampleRateForPath(null, "dev"), DEFAULT_TRACE_RATE);
});

test("samplingPath reads the request, attributes or span name", () => {
  assert.equal(samplingPath({ normalizedRequest: { url: "https://x.dev/api/me?x=1" } }), "/api/me");
  assert.equal(samplingPath({ attributes: { "http.target": "/api/health?deep=1" } }), "/api/health");
  assert.equal(samplingPath({ name: "GET /api/checkout" }), "/api/checkout");
  assert.equal(samplingPath({ name: "middleware GET" }), null);
});

test("tracesSampler inherits the parent decision unless the rate is 0", () => {
  const calls: number[] = [];
  const inheritOrSampleWith = (rate: number) => {
    calls.push(rate);
    return 1;
  };
  assert.equal(tracesSampler({ name: "POST /api/chess/move", inheritOrSampleWith }, "production"), 1);
  assert.deepEqual(calls, [DEFAULT_TRACE_RATE]);
  assert.equal(tracesSampler({ name: "GET /api/health", inheritOrSampleWith }, "production"), 0);
  assert.deepEqual(calls, [DEFAULT_TRACE_RATE]);
  assert.equal(tracesSampler({ name: "GET /play" }, "dev"), 1);
});

// regression: p04-trace-rates (FIX-2, review round 2): the P4 rates of phase-04 plan §10.2 were missing, so the Lichess
// callback sampled at 0.1 instead of 1.0, /api/accounts/* at 0.1 instead of 0.2, and import.status 304 polls at 0.1.
test("P4: the Lichess callback at 1.0, other /api/accounts/* at 0.2", () => {
  assert.equal(sampleRateForPath("/api/accounts/lichess/callback", "production"), 1);
  for (const path of ["/api/accounts", "/api/accounts/chesscom/lookup", "/api/accounts/chesscom", "/api/accounts/lichess/start", "/api/accounts/lichess/sync"]) {
    assert.equal(sampleRateForPath(path, "production"), ACCOUNTS_TRACE_RATE, path);
  }
  assert.equal(ACCOUNTS_TRACE_RATE, 0.2);
  assert.equal(sampleRateForPath("/api/accountsx", "production"), DEFAULT_TRACE_RATE, "a prefix that only looks like accounts");
  assert.equal(tracesSampler({ name: "GET /api/accounts/lichess/callback" }, "production"), 1);
});

test("P4: import.status is sampled like any API route, and its 304 polls are dropped after the response", () => {
  assert.equal(sampleRateForPath("/api/import/status", "production"), DEFAULT_TRACE_RATE);
  const tx = (status: number, where: { transaction?: string; url?: string; ctx?: "trace" | "response" }) => ({
    type: "transaction",
    transaction: where.transaction,
    request: where.url ? { url: where.url } : undefined,
    contexts: where.ctx === "response" ? { response: { status_code: status } } : { trace: { data: { "http.response.status_code": status } } },
  });
  assert.equal(dropNotModifiedPoll(tx(304, { transaction: "GET /api/import/status" })), true);
  assert.equal(dropNotModifiedPoll(tx(304, { url: "https://x.dev/api/import/status?since=1", ctx: "response" })), true);
  assert.equal(dropNotModifiedPoll(tx(200, { transaction: "GET /api/import/status" })), false, "a changed status is kept");
  assert.equal(dropNotModifiedPoll(tx(304, { transaction: "GET /api/me" })), false, "only the polled route");
  assert.equal(dropNotModifiedPoll({ type: "transaction", transaction: "GET /api/import/status" }), false, "no status: kept");
  const kept = sentryScrubOptions.beforeSendTransaction(tx(200, { transaction: "GET /api/import/status" }));
  assert.notEqual(kept, null);
  assert.equal(sentryScrubOptions.beforeSendTransaction(tx(304, { transaction: "GET /api/import/status" })), null);
});

// regression: weakness-poll-sampled (P6 FIX-1, phase-06 plan §10.2 "0 for the polling fallback"): TR-5's conditional
// polls are never sampled and its 304s are dropped; its first, unconditional GET keeps the /api/train/* rate.
test("P6: GET /api/train/weakness with If-None-Match at 0; its 304s dropped; the plain GET at 0.1", () => {
  const poll = { name: "GET /api/train/weakness", normalizedRequest: { url: "/api/train/weakness", headers: { "If-None-Match": 'W/"wk1"' } } };
  assert.equal(tracesSampler(poll, "production"), 0);
  assert.equal(tracesSampler({ ...poll, inheritOrSampleWith: () => 1 }, "production"), 0, "an incoming trace does not keep a poll");
  assert.equal(tracesSampler({ name: "GET /api/train/weakness", normalizedRequest: { url: "/api/train/weakness", headers: {} } }, "production"), DEFAULT_TRACE_RATE);
  assert.equal(tracesSampler({ name: "GET /api/train/weakness", attributes: { "http.request.header.if_none_match": 'W/"wk1"' } }, "production"), 0);
  assert.equal(tracesSampler({ name: "POST /api/train/weakness/recompute", normalizedRequest: { url: "/api/train/weakness/recompute", headers: { "if-none-match": "x" } } }, "production"), DEFAULT_TRACE_RATE, "only the polled GET");
  const tx = (status: number) => ({ type: "transaction", transaction: "GET /api/train/weakness", contexts: { trace: { data: { "http.response.status_code": status } } } });
  assert.equal(dropNotModifiedPoll(tx(304)), true);
  assert.equal(dropNotModifiedPoll(tx(200)), false, "a changed payload is kept");
});

// FIX-2 (phase-05 plan §10.2): the outbox flush is sampled at 0.05 for volume; the other Train routes keep 0.1.
test("P5: /api/train/attempts at 0.05, other /api/train/* at 0.1", () => {
  assert.equal(TRAIN_ATTEMPTS_TRACE_RATE, 0.05);
  assert.equal(sampleRateForPath("/api/train/attempts", "production"), 0.05);
  assert.equal(tracesSampler({ name: "POST /api/train/attempts" }, "production"), 0.05);
  for (const path of ["/api/train/today", "/api/train/bank", "/api/train/sessions", "/api/train/sessions/cx/extend", "/api/home"]) {
    assert.equal(sampleRateForPath(path, "production"), DEFAULT_TRACE_RATE, path);
  }
});

test("coach API and pages: 0.2 in production, 1.0 on dev (phase-07 plan §10.2)", () => {
  for (const path of ["/api/coach/messages", "/api/coach/messages/cabc123/retry", "/api/coach/context", "/coach", "/review/cg01ref00000000000000000/coach"]) {
    assert.equal(sampleRateForPath(path, "production"), COACH_TRACE_RATE, path);
    assert.equal(sampleRateForPath(path, "dev"), 1, path);
  }
  assert.equal(COACH_TRACE_RATE, 0.2);
  // Look-alikes keep their own rate.
  assert.equal(sampleRateForPath("/api/coaches", "production"), DEFAULT_TRACE_RATE);
  assert.equal(sampleRateForPath("/review/cg01ref00000000000000000", "production"), DEFAULT_TRACE_RATE);
  assert.equal(sampleRateForPath("/coaching", "production"), DEFAULT_TRACE_RATE);
  assert.equal(tracesSampler({ name: "POST /api/coach/messages" }, "production"), COACH_TRACE_RATE);
});

test("P8: catalogue reads at 0.01, LRN-* and PLAY-1 at 0.2, all 1.0 on dev (phase-08 §10.2)", () => {
  for (const p of ["/api/legends", "/api/openings", "/api/openings/italian-game", "/api/openings/index", "/api/positions", "/api/positions/opera-game", "/api/legacy/pickers"]) {
    assert.equal(sampleRateForPath(p, "production"), CATALOG_TRACE_RATE, p);
    assert.equal(sampleRateForPath(p, "dev"), 1, p);
  }
  // P1's admin routes under /api/legends/* are not catalogue reads.
  assert.equal(sampleRateForPath("/api/legends/search", "production"), DEFAULT_TRACE_RATE);
  for (const p of ["/api/learn/progress", "/api/learn/lessons/morphy-opera-game/progress", "/api/learn/openings/italian-game/drill"]) {
    assert.equal(sampleRateForPath(p, "production"), LEARN_TRACE_RATE, p);
    assert.equal(sampleRateForPath(p, "dev"), 1, p);
  }
  assert.equal(sampleRateForPath("/api/games", "production", "POST"), LEARN_TRACE_RATE);
  assert.equal(sampleRateForPath("/api/games", "production", "GET"), DEFAULT_TRACE_RATE);
  assert.equal(tracesSampler({ name: "POST /api/games" }, "production"), LEARN_TRACE_RATE);
  assert.equal(tracesSampler({ name: "GET /api/games" }, "production"), DEFAULT_TRACE_RATE);
  assert.equal(tracesSampler({ attributes: { "http.request.method": "POST", "url.path": "/api/games" } }, "production"), LEARN_TRACE_RATE);
  assert.equal(samplingMethod({ name: "post /api/games" }), "POST");
});

test("P10 (plan §10.2; verify-1 M10): DELETE /api/me at 1.0, the push click and the one-click unsubscribe at 0", () => {
  assert.equal(sampleRateForPath("/api/me", "production", "DELETE"), 1);
  assert.equal(tracesSampler({ name: "DELETE /api/me" }, "production"), 1);
  assert.equal(sampleRateForPath("/api/me", "production", "GET"), DEFAULT_TRACE_RATE);
  for (const p of ["/api/push/clicked", "/api/email/unsubscribe"]) {
    assert.equal(sampleRateForPath(p, "production", "POST"), 0, p);
    assert.equal(sampleRateForPath(p, "dev", "GET"), 0, p);
  }
});

test("P12 (plan §10.2): INT-10 pairings, INT-11a start and INT-11b finalize are always traced; the schedule read is not", () => {
  for (const kind of ["pairings", "start", "finalize"]) {
    assert.equal(sampleRateForPath(`/api/internal/tournaments/friday-opera-arena-txc/${kind}`, "production", "POST"), 1, kind);
    assert.equal(tracesSampler({ name: `POST /api/internal/tournaments/friday-opera-arena-txc/${kind}` }, "production"), 1, kind);
  }
  assert.equal(sampleRateForPath("/api/internal/tournaments/schedule", "production", "POST"), DEFAULT_TRACE_RATE);
  assert.equal(sampleRateForPath("/api/internal/tournaments/a/b/pairings", "production", "POST"), DEFAULT_TRACE_RATE);
});

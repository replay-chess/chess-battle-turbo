import { test } from "node:test";
import assert from "node:assert/strict";
import { COACH_TEXT_KEYS, REDACTED, isCoachUrl, scrubBreadcrumb, scrubEvent, sentryScrubOptions } from "./scrub";

const event = () => ({
  request: {
    url: "https://app.example/api/cron/tasks?task=reconcile&__clerk_db_jwt=abc&token=t",
    query_string: "task=reconcile&__clerk_db_jwt=abc&token=t",
    cookies: { __session: "jwt", __client_uat: "1" },
    data: { email: "a@b.c" },
    env: { REMOTE_ADDR: "1.2.3.4" },
    headers: {
      authorization: "Bearer cron-secret",
      cookie: "__session=jwt",
      "x-internal-token": "internal",
      "x-e2e-token": "e2e",
      "x-perf-token": "perf",
      "x-forwarded-for": "1.2.3.4",
      "User-Agent": "UA",
      "x-request-id": "rid",
      "content-type": "application/json",
    },
  },
  user: { id: "ref_1", ip_address: "1.2.3.4", email: "a@b.c" },
});

test("drops cookies, body, env and every credential header; keeps the allow-list", () => {
  const e = scrubEvent(event());
  assert.equal(e.request.cookies, undefined);
  assert.equal(e.request.data, undefined);
  assert.equal(e.request.env, undefined);
  assert.deepEqual(e.request.headers, { "User-Agent": "UA", "x-request-id": "rid", "content-type": "application/json" });
});

test("redacts secret query values in query_string and url", () => {
  const e = scrubEvent(event());
  const q = new URLSearchParams(e.request.query_string);
  assert.equal(q.get("task"), "reconcile");
  assert.equal(q.get("__clerk_db_jwt"), REDACTED);
  assert.equal(q.get("token"), REDACTED);
  assert.ok(!e.request.url.includes("abc"));
  assert.ok(e.request.url.startsWith("https://app.example/api/cron/tasks?"));
});

test("object and tuple query strings are redacted too", () => {
  const obj = scrubEvent({ request: { query_string: { ticket: "x", page: "2" } } });
  assert.deepEqual(obj.request.query_string, { ticket: REDACTED, page: "2" });
  const tuples = scrubEvent({ request: { query_string: [["secret", "x"], ["page", "2"]] } });
  assert.deepEqual(tuples.request.query_string, [["secret", REDACTED], ["page", "2"]]);
});

test("removes the IP and email from user, keeps the reference id", () => {
  const e = scrubEvent(event());
  assert.deepEqual(e.user, { id: "ref_1" });
});

test("events without a request pass through", () => {
  assert.deepEqual(scrubEvent({ user: null }), { user: null });
  assert.deepEqual(sentryScrubOptions.beforeSendTransaction({}), {});
});

// ── The coach (phase-07 plan §10.2 "Scrubbing", §11.3) ─────────────────────────────────────────────────────────
const QUESTION = "Why was 19.Qd2 a miss? my-private-question";

test("a coach request: no body, no q=, no Authorization, no coach text in extra or contexts", () => {
  const e = scrubEvent({
    transaction: "POST /api/coach/messages",
    request: {
      url: `https://app.example/api/coach/messages?q=${encodeURIComponent(QUESTION)}&page=2`,
      query_string: `q=${encodeURIComponent(QUESTION)}&page=2`,
      data: { question: QUESTION, clientId: "x" },
      headers: { authorization: "Bearer t", cookie: "__session=jwt", "content-type": "application/json" },
    },
    extra: { question: QUESTION, prompt: "SYSTEM …", rules: ["V2"], nested: { answer: "Rxf5 wins", tokenTypes: ["san"] } },
    contexts: { coach: { messages: [{ role: "user", content: QUESTION }], failedRules: ["V7"] } },
  });
  const text = JSON.stringify(e);
  assert.ok(!text.includes("my-private-question"), text);
  assert.equal(e.request.data, undefined);
  assert.deepEqual(Object.keys(e.request.headers ?? {}), ["content-type"]);
  assert.equal(e.request.url, `https://app.example/api/coach/messages?q=${encodeURIComponent(REDACTED)}&page=2`);
  assert.equal(e.request.query_string, `q=${encodeURIComponent(REDACTED)}&page=2`);
  assert.deepEqual(e.extra, { rules: ["V2"], nested: { tokenTypes: ["san"] } });
  assert.deepEqual(e.contexts, { coach: { failedRules: ["V7"] } });
});

test("coach pages redact q; since Phase 8 a search term is redacted on every page too (P8 FIX-2: the catalogue search)", () => {
  assert.ok(!JSON.stringify(scrubEvent({ request: { url: `https://app.example/coach?q=${QUESTION}` } })).includes("private"));
  assert.ok(!JSON.stringify(scrubEvent({ request: { url: `https://app.example/review/cabcdefghijklmnopqrstuvw/coach?q=x&ply=36` } })).includes("q=x"));
  assert.ok(!scrubEvent({ request: { url: "https://app.example/openings?q=sicilian" } }).request.url.includes("sicilian"));
  assert.deepEqual(scrubEvent({ extra: { question: "kept outside the coach" } }).extra, { question: "kept outside the coach" });
});

test("isCoachUrl: the coach API and pages only", () => {
  for (const u of ["/api/coach/messages", "https://x.dev/api/coach/context?scope=game", "/coach", "/coach?q=a", "/review/cabc/coach", "POST /api/coach/messages/cabc/retry"]) {
    assert.ok(isCoachUrl(u), u);
  }
  for (const u of ["/coaching", "/api/coaches", "/review/cabc", "/review/cabc/legend", null, undefined]) assert.ok(!isCoachUrl(u), String(u));
  assert.ok(COACH_TEXT_KEYS.has("question") && COACH_TEXT_KEYS.has("prompt") && COACH_TEXT_KEYS.has("answer"));
});

test("breadcrumbs: a coach fetch loses q= and its text; secret params are dropped from any URL", () => {
  const coach = scrubBreadcrumb({ category: "fetch", data: { url: `/api/coach/messages?q=${QUESTION}`, method: "POST", body: QUESTION, status_code: 200 } });
  assert.ok(!JSON.stringify(coach).includes("private"));
  assert.equal(coach.data?.method, "POST");
  assert.equal(coach.data?.status_code, 200);
  const nav = scrubBreadcrumb({ category: "navigation", data: { from: "/play", to: `/coach?q=${QUESTION}` } });
  assert.ok(!JSON.stringify(nav).includes("private"));
  const other = sentryScrubOptions.beforeBreadcrumb({ category: "fetch", data: { url: "/api/me?token=abc&page=1" } });
  assert.equal(other.data?.url, `/api/me?token=${encodeURIComponent(REDACTED)}&page=1`);
});

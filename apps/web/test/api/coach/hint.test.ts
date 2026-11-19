// CO-6 without a database: the template path needs none (no flag `coach-hint-llm`, so no breaker read): both levels,
// `private, no-store` with no max-age, the 422s, 400s, 413, the limiter's 429, the flag's 404, 401 and 402, and the
// `coach_hint_served` event from after(); the LLM wording and the charge are hint.int.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CoachHintResponse } from "@repo/contracts/http/coach";
import { ErrorEnvelope, ok } from "@repo/contracts/http/envelope";
import { setCoachEventSink } from "@/lib/coach/telemetry.server";
import { callRoute, G01_36, NON_MEMBER } from "./unit-harness";

const { POST } = await import("@/app/api/coach/hint/route");
const hint = (init: Parameters<typeof callRoute>[3]) => callRoute(POST, "POST", "/api/coach/hint", { flags: "coach:on", ...init });

describe("CO-6 POST /api/coach/hint (no database)", () => {
  it("both template levels; no-store, no max-age, no statement; the served event after the response", async () => {
    const one = await hint({ body: { fen: G01_36, level: 1, bestUci: "f1f5", pv: [] } });
    assert.equal(one.res.status, 200);
    assert.equal(one.res.headers.get("cache-control"), "private, no-store");
    assert.deepEqual(ok(CoachHintResponse).parse(await one.json()).data, { text: "Look at your rook on f1.", verified: true, highlight: ["f1"] });
    assert.equal(one.recorded.logs.find((l) => l.message === "api")!.context.dbStatements, 0);
    const events: unknown[] = [];
    const restore = setCoachEventSink((event, properties) => events.push({ event, properties }));
    try {
      for (const task of one.recorded.afterTasks) await task();
    } finally {
      restore();
    }
    const appEnv = (events[0] as { properties: { app_env?: unknown } } | undefined)?.properties.app_env;
    assert.ok(["local", "dev", "test", "production"].includes(String(appEnv)), "app_env on every event");
    assert.deepEqual(events, [{ event: "coach_hint_served", properties: { level: 1, source: "template", cached: false, app_env: appEnv } }]);
    const two = await hint({ body: { fen: G01_36, level: 2, bestUci: "f1f5", pv: ["f1f5"] } });
    assert.equal(ok(CoachHintResponse).parse(await two.json()).data.text, "Rxf5 wins the loose bishop on f5.");
  });
  it("422 illegal_position and illegal_moves; 400 for a bad body; 413", async () => {
    assert.equal(ErrorEnvelope.parse(await (await hint({ body: { fen: "garbage", level: 1, bestUci: "e2e4", pv: [] } })).json()).error.code, "illegal_position");
    assert.equal(ErrorEnvelope.parse(await (await hint({ body: { fen: G01_36, level: 1, bestUci: "a1a8", pv: [] } })).json()).error.code, "illegal_moves");
    for (const body of [{ fen: G01_36, level: 0, bestUci: "f1f5", pv: [] }, { fen: G01_36, level: 1, bestUci: "f1f5" }, { fen: G01_36, level: 1, bestUci: "f1f5", pv: [], x: 1 }]) {
      assert.equal((await hint({ body })).res.status, 400, JSON.stringify(body));
    }
    assert.equal((await hint({ headers: { "content-length": "1025" }, body: {} })).res.status, 413);
  });
  it("401, 402, 404 with the flag off, 429 from coach-hint", async () => {
    const body = { fen: G01_36, level: 1, bestUci: "f1f5", pv: [] };
    assert.equal((await hint({ body, signedOut: true })).res.status, 401);
    assert.equal((await hint({ body, viewer: NON_MEMBER() })).res.status, 402);
    assert.equal((await callRoute(POST, "POST", "/api/coach/hint", { body })).res.status, 404);
    const limited = await hint({ body, rateLimit: { allowed: false, retryAfterSec: 30, bucket: "coach-hint" } });
    assert.equal(limited.res.status, 429);
    assert.equal(limited.res.headers.get("retry-after"), "30");
  });
});

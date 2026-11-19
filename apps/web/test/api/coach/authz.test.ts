// The P7-D1 coach routes against the registry (phase-07 plan §7.2, §11.1): every D1 route file is a route() handler
// built from its `coachEndpoints` entry (method, path, auth, cache tier, rate limit, body limit), the stop route is the
// only `owner` one, every route answers 401 signed out and 404 with the `coach` flag off, and no response, error or
// not, carries `max-age > 0` (AP-04). The real-row matrix is authz.int.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { coachEndpoints } from "@repo/contracts/http/registry";
import type { RouteHandler } from "@/lib/api/route";
import { callRoute, G01_36, REF } from "./unit-harness";

const ROUTES: { def: (typeof coachEndpoints)[keyof typeof coachEndpoints]; file: string; method: "GET" | "POST"; path: string; body?: unknown; query?: Record<string, string> }[] = [
  { def: coachEndpoints.context, file: "app/api/coach/context/route", method: "GET", path: "/api/coach/context", query: { scope: "general" } },
  { def: coachEndpoints.threadMessages, file: "app/api/coach/threads/[ref]/messages/route", method: "GET", path: `/api/coach/threads/${REF}/messages` },
  { def: coachEndpoints.message, file: "app/api/coach/messages/[ref]/route", method: "GET", path: `/api/coach/messages/${REF}` },
  { def: coachEndpoints.hint, file: "app/api/coach/hint/route", method: "POST", path: "/api/coach/hint", body: { fen: G01_36, level: 1, bestUci: "f1f5", pv: [] } },
  { def: coachEndpoints.feedback, file: "app/api/coach/messages/[ref]/feedback/route", method: "POST", path: `/api/coach/messages/${REF}/feedback`, body: { rating: "up" } },
  { def: coachEndpoints.suggestions, file: "app/api/coach/suggestions/route", method: "GET", path: "/api/coach/suggestions", query: { scope: "general" } },
  { def: coachEndpoints.stop, file: "app/api/coach/messages/[ref]/stop/route", method: "POST", path: `/api/coach/messages/${REF}/stop` },
];

async function handlerOf(r: (typeof ROUTES)[number]): Promise<RouteHandler> {
  const mod = (await import(`@/${r.file}`)) as Record<string, RouteHandler>;
  return mod[r.method]!;
}

function maxAge(res: Response): number {
  return Number(/max-age=(\d+)/.exec(res.headers.get("cache-control") ?? "")?.[1] ?? 0);
}

describe("P7-D1 coach routes ↔ registry", () => {
  it("covers every coach entry except the two streams (P7-D2)", () => {
    const ids = Object.values(coachEndpoints).map((e) => e.id).filter((id) => id !== "coach.messages.create" && id !== "coach.messages.retry");
    assert.deepEqual(ROUTES.map((r) => r.def.id).sort(), ids.sort());
  });

  it("each handler's spec is its registry entry", async () => {
    for (const r of ROUTES) {
      const spec = (await handlerOf(r)).spec;
      for (const key of ["id", "method", "path", "auth", "cache", "class", "status", "maxBodyBytes"] as const) {
        assert.deepEqual(spec[key as keyof typeof spec], r.def[key as keyof typeof r.def], `${r.def.id}.${key}`);
      }
      assert.deepEqual(spec.rateLimit, (r.def as { rateLimit?: unknown }).rateLimit, `${r.def.id}.rateLimit`);
      assert.equal(spec.auth === "owner", r.def.id === "coach.messages.stop", r.def.id);
    }
  });

  it("401 signed out and 404 with the flag off on every route; no max-age on any answer", async () => {
    for (const r of ROUTES) {
      const handler = await handlerOf(r);
      const params: Record<string, string> = r.path.includes(REF) ? { ref: REF } : {};
      const anon = await callRoute(handler, r.method, r.path, { params, body: r.body, query: r.query, signedOut: true });
      assert.equal(anon.res.status, 401, r.def.id);
      assert.equal(maxAge(anon.res), 0);
      const off = await callRoute(handler, r.method, r.path, { params, body: r.body, query: r.query });
      assert.equal(off.res.status, 404, r.def.id);
      assert.equal(maxAge(off.res), 0);
    }
  });
});

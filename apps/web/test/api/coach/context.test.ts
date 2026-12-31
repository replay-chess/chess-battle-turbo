// CO-1 without a database (plan §7.2, §11.1): 401, 402, the flag's 404 (before any statement), 400 for scope=game
// without gameRef or a bad ply; the database half is context.int.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ErrorEnvelope } from "@repo/contracts/http/envelope";
import { callRoute, NON_MEMBER, REF } from "./unit-harness";

const { GET } = await import("@/app/api/coach/context/route");
const get = (init: Parameters<typeof callRoute>[3]) => callRoute(GET, "GET", "/api/coach/context", init);

describe("CO-1 GET /api/coach/context (no database)", () => {
  it("401 signed out, 402 non-member", async () => {
    assert.equal((await get({ signedOut: true, query: { scope: "general" } })).res.status, 401);
    const r = await get({ viewer: NON_MEMBER(), query: { scope: "general" } });
    assert.equal(r.res.status, 402);
    assert.equal(ErrorEnvelope.parse(await r.json()).error.details?.reason, "trial_available");
  });
  it("the coach flag off → 404, no statement", async () => {
    const r = await get({ query: { scope: "game", gameRef: REF } });
    assert.equal(r.res.status, 404);
    assert.equal(r.res.headers.get("cache-control"), "private, no-store");
    assert.equal(r.recorded.logs.find((l) => l.message === "api")!.context.dbStatements, 0);
  });
  it("400: scope=game without gameRef, a bad ref, a bad ply or explain, an unknown key", async () => {
    const bad: Record<string, string>[] = [{ scope: "game" }, { scope: "game", gameRef: "nope" }, { scope: "game", gameRef: REF, ply: "-1" }, { scope: "general", explain: "2" }, { scope: "general", extra: "1" }];
    for (const query of bad) {
      const r = await get({ query, flags: "coach:on" });
      assert.equal(r.res.status, 400, JSON.stringify(query));
      assert.equal(ErrorEnvelope.parse(await r.json()).error.code, "validation_failed");
    }
  });
});

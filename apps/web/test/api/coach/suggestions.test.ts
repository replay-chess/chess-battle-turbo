// CO-8 without a database: 401, 402, the flag's 404, 400 for a scope other than general; the database half (chips,
// ETag, 304) is suggestions.int.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { callRoute, NON_MEMBER } from "./unit-harness";

const { GET } = await import("@/app/api/coach/suggestions/route");
const get = (init: Parameters<typeof callRoute>[3]) => callRoute(GET, "GET", "/api/coach/suggestions", init);

describe("CO-8 GET /api/coach/suggestions (no database)", () => {
  it("401, 402, 404 with the flag off, 400 for another scope", async () => {
    assert.equal((await get({ signedOut: true })).res.status, 401);
    assert.equal((await get({ viewer: NON_MEMBER() })).res.status, 402);
    const off = await get({ query: { scope: "general" } });
    assert.equal(off.res.status, 404);
    assert.equal(off.res.headers.get("cache-control"), "private, no-store", "errors are never cached");
    assert.equal((await get({ query: { scope: "game" }, flags: "coach:on" })).res.status, 400);
  });
});

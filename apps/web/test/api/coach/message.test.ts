// CO-5 without a database: 401, 402, the flag's 404, 400 for a malformed ref; the database half is message.int.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { callRoute, LAPSED, REF } from "./unit-harness";

const { GET } = await import("@/app/api/coach/messages/[ref]/route");

describe("CO-5 GET /api/coach/messages/{ref} (no database)", () => {
  it("401, 402 for a lapsed member, 404 with the flag off, 400 for a bad ref", async () => {
    const get = (init: Parameters<typeof callRoute>[3]) => callRoute(GET, "GET", `/api/coach/messages/${REF}`, { params: { ref: REF }, ...init });
    assert.equal((await get({ signedOut: true })).res.status, 401);
    assert.equal((await get({ viewer: LAPSED() })).res.status, 402);
    assert.equal((await get({})).res.status, 404);
    assert.equal((await callRoute(GET, "GET", "/api/coach/messages/NOPE", { params: { ref: "NOPE" }, flags: "coach:on" })).res.status, 400);
  });
});

// CO-2 without a database: 401, 402, the flag's 404, 400 for a malformed ref, cursor or limit (the cursor is parsed
// before the statement); the database half is threads.int.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { callRoute, NON_MEMBER, REF } from "./unit-harness";

const { GET } = await import("@/app/api/coach/threads/[ref]/messages/route");
const get = (init: Parameters<typeof callRoute>[3]) => callRoute(GET, "GET", `/api/coach/threads/${REF}/messages`, { params: { ref: REF }, ...init });

describe("CO-2 GET /api/coach/threads/{ref}/messages (no database)", () => {
  it("401, 402, and 404 with the flag off", async () => {
    assert.equal((await get({ signedOut: true })).res.status, 401);
    assert.equal((await get({ viewer: NON_MEMBER() })).res.status, 402);
    const off = await get({});
    assert.equal(off.res.status, 404);
    assert.equal(off.recorded.logs.find((l) => l.message === "api")!.context.dbStatements, 0);
  });
  it("400: a malformed ref, limit or cursor", async () => {
    assert.equal((await callRoute(GET, "GET", "/api/coach/threads/x/messages", { params: { ref: "x" }, flags: "coach:on" })).res.status, 400);
    for (const query of [{ limit: "31" }, { limit: "abc" }, { before: "!!" }, { before: "eyJub3QiOiJhIGN1cnNvciJ9" }] as Record<string, string>[]) {
      const r = await get({ query, flags: "coach:on" });
      assert.equal(r.res.status, 400, JSON.stringify(query));
      assert.equal(r.recorded.logs.find((l) => l.message === "api")!.context.dbStatements, 0);
    }
  });
});

// CO-9 without a database: owner auth (401 signed out; a lapsed member is NOT refused with 402), the flag's 404 from
// the owner probe before any statement, 413 over 256 B, the limiter's 429; the database half is stop.int.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { coachEndpoints } from "@repo/contracts/http/registry";
import { callRoute, LAPSED, REF } from "./unit-harness";

const { POST } = await import("@/app/api/coach/messages/[ref]/stop/route");
const stop = (init: Parameters<typeof callRoute>[3]) => callRoute(POST, "POST", `/api/coach/messages/${REF}/stop`, { params: { ref: REF }, ...init });

describe("CO-9 POST /api/coach/messages/{ref}/stop (no database)", () => {
  it("is the registry's owner endpoint with its own probe", () => {
    assert.equal(POST.spec.auth, "owner");
    assert.equal(POST.spec.id, coachEndpoints.stop.id);
    assert.equal(typeof (POST.spec as { owner?: unknown }).owner, "function");
  });
  it("401 signed out; a lapsed member reaches the owner probe (404 here: the flag is off)", async () => {
    assert.equal((await stop({ signedOut: true })).res.status, 401);
    const lapsed = await stop({ viewer: LAPSED() });
    assert.equal(lapsed.res.status, 404);
    assert.equal(lapsed.recorded.logs.find((l) => l.message === "api")!.context.dbStatements, 0);
  });
  it("413 over 256 B; 429 from coach-stop", async () => {
    assert.equal((await stop({ headers: { "content-length": "257" }, rawBody: "x" })).res.status, 413);
    const r = await stop({ rateLimit: { allowed: false, retryAfterSec: 9, bucket: "coach-stop" } });
    assert.equal(r.res.status, 429);
    assert.equal(r.res.headers.get("retry-after"), "9");
  });
});

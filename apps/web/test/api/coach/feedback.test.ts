// CO-7 without a database: 401, 402, the flag's 404, 400 for a bad body (validated before the handler), 413 over 1 KB,
// the limiter's 429 with Retry-After; the database half (the upsert) is feedback.int.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ErrorEnvelope } from "@repo/contracts/http/envelope";
import { callRoute, NON_MEMBER, REF } from "./unit-harness";

const { POST } = await import("@/app/api/coach/messages/[ref]/feedback/route");
const send = (init: Parameters<typeof callRoute>[3]) => callRoute(POST, "POST", `/api/coach/messages/${REF}/feedback`, { params: { ref: REF }, body: { rating: "up" }, ...init });

describe("CO-7 POST /api/coach/messages/{ref}/feedback (no database)", () => {
  it("401, 402, 404 with the flag off", async () => {
    assert.equal((await send({ signedOut: true })).res.status, 401);
    assert.equal((await send({ viewer: NON_MEMBER() })).res.status, 402);
    assert.equal((await send({})).res.status, 404);
  });
  it("400 for a bad body, invalid_json, 413 over 1 KB", async () => {
    for (const body of [{ rating: "meh" }, {}, { rating: "down", reason: "rude" }, { rating: "down", note: "x".repeat(301) }, { rating: "up", x: 1 }]) {
      assert.equal((await send({ body, flags: "coach:on" })).res.status, 400, JSON.stringify(body));
    }
    assert.equal(ErrorEnvelope.parse(await (await send({ rawBody: "{nope", flags: "coach:on" })).json()).error.code, "invalid_json");
    assert.equal((await send({ headers: { "content-length": "1025" }, flags: "coach:on" })).res.status, 413);
  });
  it("429 from the coach-feedback bucket carries Retry-After", async () => {
    const r = await send({ rateLimit: { allowed: false, retryAfterSec: 17, bucket: "coach-feedback" }, flags: "coach:on" });
    assert.equal(r.res.status, 429);
    assert.equal(r.res.headers.get("retry-after"), "17");
    assert.equal(ErrorEnvelope.parse(await r.json()).error.details?.bucket, "coach-feedback");
  });
});

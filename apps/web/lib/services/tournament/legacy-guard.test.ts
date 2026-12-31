// The legacy routes' rule for v3 rows (verify-1 security finding 1); the routes themselves run on Postgres in
// test/api/tournaments-legacy.int.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ARENA_MANAGED, ARENA_MANAGED_MESSAGE, legacyAccessOf, legacyRefusal } from "./legacy-guard";

describe("legacy tournament routes vs v3 rows", () => {
  it("invite-only rows are hidden (404) to every legacy route, read or write", () => {
    for (const slug of [null, "invite-only-duel-7cm"]) {
      const access = legacyAccessOf({ slug, visibility: "INVITE" });
      assert.equal(access, "hidden");
      assert.deepEqual(legacyRefusal(access, false), { status: 404, body: { error: "Tournament not found" } });
      assert.equal(legacyRefusal(access, true)?.status, 404);
    }
  });
  it("public rows with a slug are read-only to the legacy routes: reads pass, writes 409 arena_managed", () => {
    const access = legacyAccessOf({ slug: "friday-opera-arena-txc", visibility: "PUBLIC" });
    assert.equal(access, "arena");
    assert.equal(legacyRefusal(access, false), null);
    const w = legacyRefusal(access, true);
    assert.equal(w?.status, 409);
    assert.equal(w?.body.reason, ARENA_MANAGED);
  });
  it("public rows without a slug (pre-P12) keep the legacy behaviour", () => {
    const access = legacyAccessOf({ slug: null, visibility: "PUBLIC" });
    assert.equal(access, "legacy");
    assert.equal(legacyRefusal(access, false), null);
    assert.equal(legacyRefusal(access, true), null);
  });
  it("an arena row's refusal never sends the member to reload into a page the flag may not serve (verify-1-cycle-2 plan 1)", () => {
    const w = legacyRefusal(legacyAccessOf({ slug: "friday-opera-arena-txc", visibility: "PUBLIC" }), true);
    assert.deepEqual(w, { status: 409, body: { error: ARENA_MANAGED_MESSAGE, reason: ARENA_MANAGED } });
    assert.doesNotMatch(w!.body.error, /reload/i);
  });
});

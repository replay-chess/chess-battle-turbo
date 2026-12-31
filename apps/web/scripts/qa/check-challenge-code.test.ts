// scripts/qa/check-challenge-code.ts (fix-r3 item 15): refuses every host but the dev endpoint and a local Postgres
// before connecting; reads one row by code; prints no URL.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SeedGuardError } from "@repo/db/seed-guards";
import { assertReadableHost, challengeCheckSql, describeCheck } from "./check-challenge-code";

describe("check-challenge-code", () => {
  it("allows a local Postgres and the Neon dev endpoint; refuses production and any other host", () => {
    assert.equal(assertReadableHost("postgresql://u:p@127.0.0.1:56600/replay"), "127.0.0.1");
    assert.equal(assertReadableHost("postgresql://u:p@ep-fancy-dust-b8b3dp81-pooler.c-14.us-east-1.aws.neon.tech/db"), "ep-fancy-dust-b8b3dp81-pooler.c-14.us-east-1.aws.neon.tech");
    assert.throws(() => assertReadableHost("postgresql://u:p@ep-other-prod-123.us-east-1.aws.neon.tech/db"), SeedGuardError);
    assert.throws(() => assertReadableHost("postgresql://u:p@db.example.com/db"), SeedGuardError);
    assert.throws(() => assertReadableHost(undefined), SeedGuardError);
  });

  it("one SELECT by code (bound), and a report without ids", () => {
    const q = challengeCheckSql("SEEDEXP1");
    assert.match(q.sql, /^SELECT .* FROM challenges WHERE code = (\$1|\?) LIMIT 1$/s);
    assert.deepEqual(q.values, ["SEEDEXP1"]);
    assert.doesNotMatch(q.sql, /INSERT|UPDATE|DELETE/i);
    assert.equal(describeCheck("SEEDEXP1", { exists: false }), 'SEEDEXP1: no challenge with this code (the page shows "This Game Doesn\'t Exist").');
    assert.equal(describeCheck("SEEDEXP1", { exists: true, status: "OPEN", pastExpiry: true, createdDay: "2026-11-20" }), "SEEDEXP1: exists · status OPEN · past its expiry · created 2026-11-20");
  });
});

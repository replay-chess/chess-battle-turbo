// The e2e database fixture refuses every non-loopback host (phase-09 plan §12.4: "refuses any host outside DEV_DB_HOSTS";
// here loopback and the CI service container only).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { dbFixtureUnavailable, e2eDbUrl, withE2eDb } from "./db";

describe("e2e db fixture", () => {
  it("accepts loopback and the CI service host only", () => {
    for (const host of ["localhost", "127.0.0.1", "postgres"]) {
      assert.ok(e2eDbUrl({ DATABASE_URL: `postgresql://u:p@${host}:5432/e2e` }));
    }
    assert.ok(e2eDbUrl({ DATABASE_URL: "postgresql://u:p@[::1]:5432/e2e" }));
    for (const url of ["postgresql://u:p@ep-x.us-east-1.aws.neon.tech/neondb", "postgresql://u:p@10.0.0.4:5432/db", "not a url"]) {
      assert.equal(e2eDbUrl({ DATABASE_URL: url }), null, url);
      assert.match(dbFixtureUnavailable({ DATABASE_URL: url }) ?? "", /loopback/);
    }
    assert.equal(e2eDbUrl({ DIRECT_URL: "postgresql://u:p@ep-x.neon.tech/db", DATABASE_URL: "postgresql://u:p@localhost/db" }), null, "DIRECT_URL wins");
    assert.match(dbFixtureUnavailable({}) ?? "", /no DATABASE_URL/);
  });

  it("withE2eDb throws before connecting to a remote host", async () => {
    await assert.rejects(withE2eDb(async () => 1, { DATABASE_URL: "postgresql://u:p@ep-x.neon.tech/db" }), /loopback/);
  });
});

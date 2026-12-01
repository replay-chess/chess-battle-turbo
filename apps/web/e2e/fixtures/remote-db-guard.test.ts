// The e2e remote-database guard (remote-db-guard.ts). regression: e2e-global-setup-reached-neon (Phase 9 WP-D / WP-L:
// a run without E2E_ENV_FILE loaded .env.test's Neon URL and the global setup wrote to the Neon dev branch).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  REMOTE_DB_OPT_IN,
  RemoteDatabaseRefused,
  assertLocalE2eDatabases,
  isLoopbackHost,
  remoteDatabaseFindings,
} from "./remote-db-guard";

const LOCAL = "postgresql://postgres:pw@127.0.0.1:55900/e2e";
const LOCALHOST = "postgres://replay_realtime:pw@localhost:5432/replay";
// Fake values in the shapes that matter (a Neon pooled host, a bare remote host); no real credentials.
const NEON = "postgresql://neondb_owner:not-a-secret@ep-example-123456.c-14.us-east-1.aws.neon.tech/neondb?sslmode=require";
const REMOTE = "postgres://u:p@db.example.com:5432/x";

describe("e2e remote-database guard", () => {
  it("knows the loopback hosts", () => {
    for (const h of ["localhost", "LOCALHOST", "127.0.0.1", "127.1.2.3", "::1", "[::1]"]) assert.equal(isLoopbackHost(h), true, h);
    for (const h of ["postgres", "10.0.0.1", "0.0.0.0", "ep-x.neon.tech", "localhost.example.com", "127.0.0.1.nip.io", ""]) {
      assert.equal(isLoopbackHost(h), false, h);
    }
  });

  it("passes a run whose databases are all loopback, or that has none", () => {
    assert.doesNotThrow(() => assertLocalE2eDatabases({}));
    assert.doesNotThrow(() => assertLocalE2eDatabases({ DATABASE_URL: "", DIRECT_URL: undefined }));
    assert.doesNotThrow(() =>
      assertLocalE2eDatabases({
        DATABASE_URL: LOCAL,
        DIRECT_URL: LOCAL,
        E2E_SOCKET_DATABASE_URL: LOCALHOST,
        E2E_WORKER_DATABASE_URL: "postgresql://w:p@[::1]:5432/replay",
        // Not a Postgres URL: never inspected.
        NEXT_PUBLIC_SITE_URL: "https://replay-chess-dev.example.vercel.app",
      }),
    );
  });

  it("refuses the incident's shape: .env.test's Neon URL in DATABASE_URL / DIRECT_URL", () => {
    assert.throws(
      () => assertLocalE2eDatabases({ DATABASE_URL: NEON, DIRECT_URL: NEON }),
      (e: unknown) => e instanceof RemoteDatabaseRefused && e.findings.map((f) => f.name).join() === "DATABASE_URL,DIRECT_URL",
    );
  });

  it("refuses a remote URL under any name, and one it cannot parse", () => {
    const findings = remoteDatabaseFindings({
      DATABASE_URL: LOCAL,
      E2E_SOCKET_DATABASE_URL: REMOTE,
      TEST_WORKER_DATABASE_URL: NEON,
      // A libpq host list cannot be parsed as one URL: refused as unparseable (fail closed).
      SOME_OTHER_PG: "postgresql://u:p@localhost:5432,ep-x.neon.tech:5432/db",
      // libpq's `host` query parameter overrides the authority.
      HOST_PARAM: "postgresql://u:p@localhost:5432/db?host=ep-x.neon.tech",
      // A socket directory is not a loopback host either (fail closed: e2e runs use TCP).
      SOCKET_DIR: "postgresql://u:p@localhost/db?host=/var/run/postgresql",
      WEIRD: "postgresql://",
    });
    assert.deepEqual(findings, [
      { name: "E2E_SOCKET_DATABASE_URL", reason: "remote host" },
      { name: "HOST_PARAM", reason: "remote host" },
      { name: "SOCKET_DIR", reason: "remote host" },
      { name: "SOME_OTHER_PG", reason: "unparseable" },
      { name: "TEST_WORKER_DATABASE_URL", reason: "remote host" },
      { name: "WEIRD", reason: "unparseable" },
    ]);
  });

  it("never puts a URL, host or password in the error", () => {
    try {
      assertLocalE2eDatabases({ DATABASE_URL: NEON });
      assert.fail("expected a refusal");
    } catch (e) {
      const msg = String((e as Error).message);
      assert.match(msg, /DATABASE_URL \(remote host\)/);
      assert.match(msg, new RegExp(REMOTE_DB_OPT_IN));
      for (const leak of ["neon.tech", "not-a-secret", "neondb_owner", "ep-example"]) assert.equal(msg.includes(leak), false, leak);
    }
  });

  it("lets a remote database through only with the explicit opt-in (exactly \"1\")", () => {
    assert.doesNotThrow(() => assertLocalE2eDatabases({ DATABASE_URL: NEON, [REMOTE_DB_OPT_IN]: "1" }));
    for (const v of ["", "0", "true", "yes"]) {
      assert.throws(() => assertLocalE2eDatabases({ DATABASE_URL: NEON, [REMOTE_DB_OPT_IN]: v }), RemoteDatabaseRefused, v);
    }
  });
});

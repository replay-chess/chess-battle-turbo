// The launch data libraries' pure parts (P13-D2): db-target, report, pg-tools, billing-reconcile.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { createUpstreamServer } from "../../../e2e/mocks/upstream-server";
import { databaseOf, ident, redactUrls, resolveTarget, withDatabase } from "./db-target";
import { assertNoRowValues, safeText, writeReport } from "./report";
import { assertOutsideRepo, baselineSchemaDir, driftBetween, hasDrift, pgEnvFromUrl, pgTools } from "./pg-tools";
import { isLocalBillingEnv, localBillingEnv, localBillingRequestProvider, loopbackOnlyFetch, openReconcileProvider, reconcileMode, seedLocalBilling, type BillingFixture } from "./billing-reconcile";
import { BASELINE_MIGRATIONS, REPO_ROOT } from "./variant";

const tmp = mkdtempSync(path.join(tmpdir(), "rc-launch-libs-"));
after(() => rmSync(tmp, { recursive: true, force: true }));

describe("db-target", () => {
  it("resolves a named env URL through the launch guard and never puts the URL in its label or errors", () => {
    const t = resolveTarget("new", { env: { PROD_DIRECT_URL: "postgresql://u:secretpw@127.0.0.1:5432/newprod" }, argv: [] });
    assert.equal(t.label, "127.0.0.1:5432/newprod");
    assert.equal(t.guard.kind, "loopback");
    assert.throws(() => resolveTarget("old", { env: {}, argv: [] }), /OLD_DIRECT_URL is not set/);
    assert.throws(() => resolveTarget("new", { env: { PROD_DIRECT_URL: "postgresql://u:secretpw@db.example.test/x" }, argv: [] }), (e: Error) => !e.message.includes("secretpw") && /not loopback/.test(e.message));
  });

  it("loopbackOnly refuses a listed host; lists restricts the allow-lists", () => {
    const env = { OLD_DIRECT_URL: "postgresql://u:p@db.example.test/x", BACKFILL_ALLOWED_HOSTS: "db.example.test", LAUNCH_ALLOWED_HOSTS: "db.example.test" };
    assert.equal(resolveTarget("old", { env, argv: [] }).guard.kind, "listed");
    assert.throws(() => resolveTarget("old", { env, argv: [], loopbackOnly: true }), /loopback only/);
    assert.throws(() => resolveTarget("old", { env: { ...env, BACKFILL_ALLOWED_HOSTS: "" }, argv: [], lists: ["BACKFILL_ALLOWED_HOSTS"] }), /BACKFILL_ALLOWED_HOSTS/);
  });

  it("helpers: database names, identifiers, URL redaction", () => {
    assert.equal(databaseOf(withDatabase("postgresql://u:p@127.0.0.1:1/a", "b_2")), "b_2");
    assert.throws(() => withDatabase("postgresql://u:p@h/a", "x; drop"), /bad database name/);
    assert.equal(ident('we"ird'), '"we""ird"');
    assert.equal(redactUrls("failed: postgresql://u:p@h:1/db?x=1 rest"), "failed: <database url> rest");
  });
});

describe("report", () => {
  it("accepts counts, statuses and table names; refuses anything shaped like a row value", () => {
    const ok = { label: "x", tables: { users: { old: 1, new: 1, digestOk: true } }, failures: ["count:games"], sequencesBehind: [] };
    assert.doesNotThrow(() => assertNoRowValues(ok));
    assert.throws(() => assertNoRowValues({ users: [{ email: "a@b.test" }] }), /not allowed/);
    assert.throws(() => assertNoRowValues({ reason: "user a@b.test" }), /unsafe shape/);
    assert.throws(() => assertNoRowValues({ detail: "see postgresql://x" }), /unsafe shape/);
    assert.throws(() => assertNoRowValues({ name: "Priya Sharma" }), /not allowed/);
    const file = writeReport("t-report", ok, tmp);
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), ok);
    assert.throws(() => writeReport("../escape", ok, tmp), /bad report label/);
    assert.equal(safeText("a ≠ b — c@d.test"), "a b c d.test");
  });
});

describe("pg-tools", () => {
  it("derives pg_dump / pg_restore from LAUNCH_PSQL's prefix, explicit names win", () => {
    const docker = "docker exec -i -e PGUSER rc-x psql";
    assert.deepEqual(pgTools({ LAUNCH_PSQL: docker }).dump, ["docker", "exec", "-i", "-e", "PGUSER", "rc-x", "pg_dump"]);
    assert.deepEqual(pgTools({ LAUNCH_PSQL: docker }).restore.at(-1), "pg_restore");
    assert.deepEqual(pgTools({}).dump, ["pg_dump"]);
    assert.deepEqual(pgTools({ LAUNCH_PG_DUMP: "/opt/pg17/bin/pg_dump" }).dump, ["/opt/pg17/bin/pg_dump"]);
  });

  it("passes the connection as libpq variables (sslmode, channel_binding), refuses unknown URL parameters", () => {
    const e = pgEnvFromUrl("postgresql://us%40r:p%2Fw@ep.example.test:5433/neondb?sslmode=require&channel_binding=require&connection_limit=1");
    assert.deepEqual([e.PGHOST, e.PGPORT, e.PGDATABASE, e.PGUSER, e.PGPASSWORD, e.PGSSLMODE, e.PGCHANNELBINDING], ["ep.example.test", "5433", "neondb", "us@r", "p/w", "require", "require"]);
    assert.throws(() => pgEnvFromUrl("postgresql://u:p@h/d?hostaddr=1.2.3.4"), /unsupported connection parameter hostaddr/);
  });

  it("keeps dumps out of the repository", () => {
    assert.throws(() => assertOutsideRepo(path.join(REPO_ROOT, "launch/old.dump")), /inside the repository/);
    assert.equal(assertOutsideRepo(path.join(tmp, "old.dump")), path.join(tmp, "old.dump"));
  });

  it("the baseline schema dir holds exactly the 17 folders production has", () => {
    const dir = baselineSchemaDir();
    try {
      const folders = readdirSync(path.join(dir, "migrations")).filter((f) => /^\d{14}_/.test(f)).sort();
      assert.deepEqual(folders, [...BASELINE_MIGRATIONS]);
      assert.ok(existsSync(path.join(dir, "schema.prisma")));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("driftBetween lists extra and missing objects against the reference catalogue", () => {
    const ref = { columns: new Set(["users.id", "users.email"]), tables: new Set(["users"]), indexes: new Set(["users_pkey"]) };
    const actual = { columns: new Set(["users.id", "users.email", "users.lastSeenAt"]), tables: new Set(["users"]), indexes: new Set(["users_pkey", "users_lastSeenAt_idx"]) };
    const d = driftBetween(actual, ref);
    assert.deepEqual(d.extraColumns, ["users.lastSeenAt"]);
    assert.deepEqual(d.extraIndexes, ["users_lastSeenAt_idx"]);
    assert.equal(hasDrift(d), true);
    assert.equal(hasDrift(driftBetween(ref, ref)), false);
  });
});

describe("billing-reconcile (the provider through the neutral billing registry)", () => {
  it("local mode needs the test app env; the window needs the production app env and the consent flag", async () => {
    assert.deepEqual(reconcileMode({ APP_ENV: "test" }, []).mode, "local");
    assert.equal(isLocalBillingEnv({ NEXT_PUBLIC_APP_ENV: "test" }), true);
    assert.throws(() => reconcileMode({}, []), /APP_ENV=production/);
    assert.throws(() => reconcileMode({ APP_ENV: "dev" }, []), /app env is dev/);
    assert.throws(() => reconcileMode({ APP_ENV: "production" }, []), /i-am-in-the-window/);
    assert.equal(reconcileMode({ APP_ENV: "production" }, ["--i-am-in-the-window"]).mode, "window");
    await assert.rejects(localBillingEnv("https://mock.example.test", {}), /loopback/);
    await assert.rejects(openReconcileProvider({ APP_ENV: "test" }, []), /not configured/);
  });

  it("the local mode's fetch refuses every non-loopback host", async () => {
    let calls = 0;
    const f = loopbackOnlyFetch((async () => {
      calls++;
      return new Response("{}");
    }) as typeof fetch);
    await assert.rejects(f("https://api.example.test/v1/x"), /loopback only/);
    assert.equal((await f("http://127.0.0.1:9/v1/x")).status, 200);
    assert.equal(calls, 1);
  });

  it("reads a seeded subscription through the web app's billing registry from the local fake", async () => {
    const up = createUpstreamServer();
    await new Promise<void>((r) => up.server.listen(0, "127.0.0.1", () => r()));
    const base = `http://127.0.0.1:${(up.server.address() as { port: number }).port}`;
    try {
      const fixture = path.join(tmp, "fixture.json");
      const sub: BillingFixture["subscriptions"][number] = {
        subscriptionId: "sub_synth_t1",
        customerRef: "cref_synth_t1",
        email: "t1@test.invalid",
        name: "T One",
        product: "monthly",
        state: "active",
        currentPeriodStart: "2026-12-05T00:00:00.000Z",
        currentPeriodEnd: "2027-01-05T00:00:00.000Z",
        cancelAtPeriodEnd: true,
        pastDueAt: null,
      };
      writeFileSync(fixture, JSON.stringify({ subscriptions: [sub] } satisfies BillingFixture));
      assert.equal(await seedLocalBilling(base, fixture), 1);
      await assert.rejects(seedLocalBilling("https://mock.example.test", fixture), /loopback/);
      const env = await localBillingEnv(base, {});
      const p = await openReconcileProvider(env, []);
      assert.equal(p.mode, "local");
      const got = await p.retrieve("sub_synth_t1");
      assert.equal(got.status, "active");
      assert.equal(got.customerRef, "cref_synth_t1");
      assert.equal(got.cancelAtPeriodEnd, true);
      assert.equal(got.currentPeriodEnd?.toISOString(), "2027-01-05T00:00:00.000Z");
      const name = await localBillingRequestProvider();
      assert.ok(up.state.requests.some((r) => r.provider === name && r.path.includes("sub_synth_t1")));
    } finally {
      up.server.close();
    }
  });
});

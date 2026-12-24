// Preflight's database parts against a real Postgres (P13-D3; plan §8.1 P3, P4, P6, P10, P26). Needs TEST_DATABASE_URL (a
// LOOPBACK database migrated with every migration, as the harness and CI provide) and a psql (`psql` on PATH or
// LAUNCH_PSQL: locally the container's psql through docker exec); skips without either (repo convention).
//
//   - a scratch "production branch at T-3 d": the 17 baseline migrations (the old site's schema) with their
//     _prisma_migrations rows, then the T-3 d role set of packages/db/sql/production (extension, roles asserted,
//     settings, default privileges) → P3 green except the owner ticks; one user row → P3's target check red;
//   - the same scratch database as the "old" one → P4's probe clean; a dropped column → drift → red until the tick;
//     P6's retired-billing count (security review H1): entitled rows with a subscription id → red until acknowledged;
//   - the fully migrated test database → P26 reads today's email budget, P10's AD-2 health reads the queue (and the
//     socket/worker /ready of the loopback fake) → green; `preflight.ts --health` prints the line and exits 0;
//   - a non-loopback, non-listed database host is never connected to (needs-owner).
// The scratch database is created and dropped by this test; nothing else is written.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import type { FakeApi } from "../../../../scripts/ops/lib/fake-api";
import { assertDbTargetAllowed } from "./lib/guard";
import { createContext } from "./lib/preflight/context";
import { pgEnvFromUrl, psqlCommand, runPsql } from "./lib/preflight/psql";
import { BASELINE_MIGRATIONS, REPO_ROOT } from "./lib/variant";
import { main, runPreflight, type PreflightReport } from "./preflight";

const { startFakeApi } = (await import("../../../../scripts/ops/lib/fake-api")) as typeof import("../../../../scripts/ops/lib/fake-api");

const BASE = process.env.TEST_DATABASE_URL;
const PSQL = psqlCommand(process.env);
function psqlAvailable(): boolean {
  if (!BASE) return false;
  return runPsql(PSQL, "SELECT 1 AS one;", pgEnvFromUrl(BASE)).status === 0;
}
const skip = !BASE ? "TEST_DATABASE_URL is not set" : !psqlAvailable() ? "no psql (install it or set LAUNCH_PSQL)" : false;
if (BASE) assert.equal(assertDbTargetAllowed(BASE, { env: {}, argv: [] }).kind, "loopback", "integration tests run on a loopback database only");

function withDb(url: string, db: string): string {
  const u = new URL(url);
  u.pathname = `/${db}`;
  return u.toString();
}
function sql(url: string, text: string): string {
  const r = runPsql(PSQL, text, pgEnvFromUrl(url));
  assert.equal(r.status, 0, `psql failed: ${r.stderr.split("\n").filter((l) => /ERROR/.test(l)).join(" | ")}`);
  return r.stdout;
}

const row = (r: PreflightReport, id: string) => r.rows.find((x) => x.id === id)!;
const part = (r: PreflightReport, id: string, name: string) => row(r, id).parts.find((p) => p.name === name);

describe("preflight database parts", { skip }, () => {
  const db = `p13_d3_pf_${process.pid}`;
  const scratch = BASE ? withDb(BASE, db) : "";
  const tmp = mkdtempSync(path.join(tmpdir(), "p13-d3-pf-int-"));
  const ticks = path.join(tmp, "ticks.json");
  const none = path.join(tmp, "none.json");
  let fake: FakeApi;
  const live = (extra: Record<string, string>) => ({ LAUNCH_LIVE_READS: "1", LAUNCH_ALLOWED_HOSTS: "ws-next.playchess.tech", ...(process.env.LAUNCH_PSQL ? { LAUNCH_PSQL: process.env.LAUNCH_PSQL } : {}), ...extra });
  const ctx = (env: Record<string, string>, ticksFile = none) => createContext({ env, argv: [], ticksFile, fakeBase: fake.url });

  before(async () => {
    fake = await startFakeApi();
    fake.on("GET", "/ws-next.playchess.tech/ready", () => ({ body: { ready: true } }));
    fake.on("GET", "/ws-next.playchess.tech/worker/ready", () => ({ body: { ready: true } }));
    sql(BASE!, `DROP DATABASE IF EXISTS "${db}" WITH (FORCE);\nCREATE DATABASE "${db}";`);
    for (const m of BASELINE_MIGRATIONS) sql(scratch, readFileSync(path.join(REPO_ROOT, "packages/db/prisma/migrations", m, "migration.sql"), "utf8"));
    sql(
      scratch,
      `CREATE TABLE "_prisma_migrations" (
         "id" VARCHAR(36) PRIMARY KEY NOT NULL, "checksum" VARCHAR(64) NOT NULL, "finished_at" TIMESTAMPTZ,
         "migration_name" VARCHAR(255) NOT NULL, "logs" TEXT, "rolled_back_at" TIMESTAMPTZ,
         "started_at" TIMESTAMPTZ NOT NULL DEFAULT now(), "applied_steps_count" INTEGER NOT NULL DEFAULT 0);
       INSERT INTO "_prisma_migrations" (id, checksum, finished_at, migration_name, applied_steps_count)
       SELECT gen_random_uuid()::text, md5(n), now(), n, 1 FROM unnest(ARRAY[${BASELINE_MIGRATIONS.map((m) => `'${m}'`).join(", ")}]) AS n;`,
    );
    // The T-3 d set (order.json stage t-3d), exactly as apply-roles runs it: the roles already exist on this server.
    for (const f of ["extensions.sql", "00_assert_roles.sql", "10_settings.sql", "20_default_privileges.sql"]) {
      const out = sql(scratch, readFileSync(path.join(REPO_ROOT, "packages/db/sql/production", f), "utf8"));
      assert.doesNotMatch(out, /\|f$/m, `${f} self-check`);
    }
    writeFileSync(none, JSON.stringify({ ticks: {} }));
    writeFileSync(ticks, JSON.stringify({ ticks: { "P4.drift-decided": { by: "owner", at: new Date().toISOString().slice(0, 10) } } }));
  });
  after(async () => {
    if (BASE) sql(BASE, `DROP DATABASE IF EXISTS "${db}" WITH (FORCE);`);
    await fake?.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  it("P3 on an empty T-3 d branch: target check, roles, settings, default privileges, pg_stat_statements green", async () => {
    const r = await runPreflight(ctx(live({ PROD_DIRECT_URL: scratch })), ["P3"]);
    for (const n of ["target check", "roles", "role settings", "default privileges", "pg_stat_statements"]) assert.equal(part(r, "P3", n)?.status, "pass", `${n}: ${part(r, "P3", n)?.detail}`);
    assert.equal(row(r, "P3").status, "needs-owner"); // the Neon plan ticks
  });

  it("P3: a row in a user table fails the target check", async () => {
    sql(scratch, `INSERT INTO users ("referenceId", code, "googleId", email, name, "updatedAt", role) VALUES ('d3-ref-1', 'D3C1', 'd3-g-1', 'd3@example.test', 'D3', now(), 'USER');`);
    try {
      const r = await runPreflight(ctx(live({ PROD_DIRECT_URL: scratch })), ["P3"]);
      assert.equal(part(r, "P3", "target check")?.status, "fail");
      assert.match(part(r, "P3", "target check")!.detail, /every table except _prisma_migrations is empty/);
    } finally {
      sql(scratch, `DELETE FROM users WHERE "referenceId" = 'd3-ref-1';`);
    }
  });

  it("P6 retired billing on the old schema (security review H1): entitled rows holding a subscription id fail until the exact count is acknowledged", async () => {
    const future = "now() + interval '20 days'";
    sql(
      scratch,
      `INSERT INTO users ("referenceId", code, "googleId", email, name, "updatedAt", role, "subscriptionId", "subscriptionStatus", "cancelAtPeriodEnd", "currentPeriodEnd") VALUES
         ('h1-ref-1', 'H1C1', 'h1-g-1', 'h1-1@example.test', 'H1', now(), 'USER', 'sub_old_1', 'active', false, ${future}),
         ('h1-ref-2', 'H1C2', 'h1-g-2', 'h1-2@example.test', 'H1', now(), 'USER', 'sub_old_2', 'cancelled', true, ${future}),
         ('h1-ref-3', 'H1C3', 'h1-g-3', 'h1-3@example.test', 'H1', now(), 'USER', 'sub_old_3', 'expired', false, now() - interval '5 days'),
         ('h1-ref-4', 'H1C4', 'h1-g-4', 'h1-4@example.test', 'H1', now(), 'USER', NULL, 'active', false, NULL);`,
    );
    try {
      const at = (argv: string[]) => createContext({ env: live({ OLD_DIRECT_URL: scratch }), argv, ticksFile: none, fakeBase: fake.url });
      const red = part(await runPreflight(at([]), ["P6"]), "P6", "retired billing")!;
      assert.equal(red.status, "fail", red.detail);
      assert.match(red.detail, /^2 entitled member\(s\)/, "the active one and the scheduled cancellation; not the expired one, not the one without a reference");
      assert.match(red.detail, /--ack-retired-billing=2/);
      assert.doesNotMatch(red.detail, /h1-|sub_old|example\.test/, "a count only, never a row");
      assert.equal(part(await runPreflight(at(["--ack-retired-billing=2"]), ["P6"]), "P6", "retired billing")?.status, "pass");
      const changed = part(await runPreflight(at(["--ack-retired-billing=1"]), ["P6"]), "P6", "retired billing")!;
      assert.equal(changed.status, "fail");
      assert.match(changed.detail, /acknowledged 1 but the count is now 2/);
    } finally {
      sql(scratch, `DELETE FROM users WHERE "referenceId" LIKE 'h1-ref-%';`);
    }
    assert.equal(part(await runPreflight(ctx(live({ OLD_DIRECT_URL: scratch })), ["P6"]), "P6", "retired billing")?.status, "pass");
  });

  it("P4 on the 17-migration schema: clean probe; a dropped column is drift, red until the owner's tick", async () => {
    const clean = await runPreflight(ctx(live({ OLD_DIRECT_URL: scratch })), ["P4"]);
    assert.equal(row(clean, "P4").status, "pass", row(clean, "P4").detail);
    assert.match(row(clean, "P4").detail, /17 migration rows \(0 not ok\)/);
    sql(scratch, `ALTER TABLE users DROP COLUMN "isActive";`);
    const drift = await runPreflight(ctx(live({ OLD_DIRECT_URL: scratch })), ["P4"]);
    assert.equal(row(drift, "P4").status, "fail");
    assert.match(row(drift, "P4").detail, /drift \(plan §8\.4\)/);
    assert.doesNotMatch(row(drift, "P4").detail, /@/, "no row data (admin references, emails) in the table");
    const decided = await runPreflight(ctx(live({ OLD_DIRECT_URL: scratch }), ticks), ["P4"]);
    assert.equal(row(decided, "P4").status, "pass");
  });

  it("P26 email budget and P10's AD-2 health read the migrated test database", async () => {
    const r = await runPreflight(ctx(live({ PROD_DIRECT_URL: BASE! })), ["P10", "P26"]);
    assert.equal(part(r, "P26", "email budget")?.status, "pass", part(r, "P26", "email budget")?.detail);
    assert.match(part(r, "P26", "email budget")!.detail, /today's count \d+/);
    const health = part(r, "P10", "health")!;
    assert.equal(health.status, "pass", health.detail);
    assert.match(health.detail, /^socket ready \d+ ms · worker ready \d+ ms · queue (normal|busy): \d+ due at priority >= 80/);
    const out: string[] = [];
    const code = await main(["--health", "--fake-base", fake.url], (s) => out.push(s), { env: live({ PROD_DIRECT_URL: BASE! }), ticksFile: none });
    assert.equal(code, 0, out.join("\n"));
    assert.match(out.join("\n"), /^health: pass · socket ready/m);
    assert.doesNotMatch(out.join("\n"), /postgres(ql)?:\/\//);
  });

  it("a database host that is neither loopback nor listed is never connected to", async () => {
    const r = await runPreflight(ctx(live({ PROD_DIRECT_URL: "postgresql://u:pw@db.example.test:5432/neondb" })), ["P3"]);
    assert.equal(part(r, "P3", "target check")?.status, "needs-owner");
    assert.match(part(r, "P3", "target check")!.detail, /not loopback and not listed/);
  });
});

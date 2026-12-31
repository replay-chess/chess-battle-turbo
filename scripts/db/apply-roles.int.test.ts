// apply-roles against a real Postgres (phase-13 plan §6.3, §6.4; P13-D1). Needs TEST_DATABASE_URL (a LOOPBACK
// database migrated with every migration, as CI and the harness provide) and a psql: `psql` on PATH, or LAUNCH_PSQL
// (locally: the container's psql through docker exec). Skips without either, the repo convention for DB-backed tests.
//
//  1. The whole ordered production set (`--stage all --apply`) on the test database: every step prints its self-checks
//     t (a listed re-run waiver aside), replay_backup exists, reads every table and writes none.
//  2. The probe and the target check on a scratch database built from the 17 baseline migrations (the old site's
//     schema): an empty target passes; rows, an orphan and a duplicate show in the probe and fail the target check;
//     a dropped column (drift) makes the probe exit 1. The scratch database is created and dropped by this test.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { assertDbTargetAllowed } from "../../apps/web/scripts/launch/lib/guard";
import { BASELINE_MIGRATIONS } from "../../apps/web/scripts/launch/lib/variant";
import { ROOT, main, parseSelfChecks, pgEnvFromUrl, psqlCommand, runPsql } from "./apply-roles";

const BASE = process.env.TEST_DATABASE_URL;
const PSQL = psqlCommand(undefined);

function psqlAvailable(): boolean {
  if (!BASE) return false;
  try {
    return runPsql(PSQL, "SELECT 1 AS one;", pgEnvFromUrl(BASE)).status === 0;
  } catch {
    return false;
  }
}
const skip = !BASE ? "TEST_DATABASE_URL is not set" : !psqlAvailable() ? "no psql (install it or set LAUNCH_PSQL)" : false;
if (BASE) assert.equal(assertDbTargetAllowed(BASE, { env: {}, argv: [] }).kind, "loopback", "integration tests run on a loopback database only");

function withDb(url: string, db: string): string {
  const u = new URL(url);
  u.pathname = `/${db}`;
  return u.toString();
}
function passwordOf(url: string | undefined): string | undefined {
  if (!url) return undefined;
  const p = new URL(url).password;
  return p ? decodeURIComponent(p) : undefined;
}
function sql(url: string, text: string): string {
  const r = runPsql(PSQL, text, pgEnvFromUrl(url));
  assert.equal(r.status, 0, `psql failed: ${r.stderr.split("\n").filter((l) => /ERROR/.test(l)).join(" | ")}`);
  return r.stdout;
}

async function cli(argv: string[], env: Record<string, string | undefined>): Promise<{ code: number; out: string }> {
  const saved: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(env)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  const lines: string[] = [];
  try {
    return { code: await main(argv, (s) => lines.push(s)), out: lines.join("\n") };
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

// An existing role keeps its password; a missing one is created with the harness/CI password of its test URL (so
// TEST_*_DATABASE_URL keep working), else a random one.
const rolePasswords = {
  APP_PASSWORD: passwordOf(process.env.TEST_APP_DATABASE_URL) ?? randomBytes(18).toString("hex"),
  RT_PASSWORD: passwordOf(process.env.TEST_REALTIME_DATABASE_URL) ?? randomBytes(18).toString("hex"),
  WK_PASSWORD: passwordOf(process.env.TEST_WORKER_DATABASE_URL) ?? randomBytes(18).toString("hex"),
  BK_PASSWORD: passwordOf(process.env.TEST_BACKUP_DATABASE_URL) ?? randomBytes(18).toString("hex"),
};

describe("apply-roles --apply on the test database", { skip }, () => {
  it("runs every step of order.json with every self-check t and leaves replay_backup read-only", async () => {
    const r = await cli(["--url-env", "D1_IT_URL", "--stage", "all", "--apply"], { D1_IT_URL: BASE, ...rolePasswords });
    assert.equal(r.code, 0, r.out);
    for (const id of ["extensions", "assert-roles", "settings", "default-privileges", "realtime", "app", "worker", "backup", "replay_app.p13"]) {
      assert.match(r.out, new RegExp(`^(ok ${id.replace(/\./g, "\\.")}: \\d+ self-check\\(s\\) t)$`, "m"), `step ${id}`);
    }
    assert.doesNotMatch(r.out, /FAILED/);
    // Only the listed waiver may show, and only for the worker file.
    for (const line of r.out.split("\n").filter((l) => l.startsWith("WAIVED"))) assert.match(line, /^WAIVED worker: "DELETE only on the queue/);

    const out = sql(
      BASE!,
      `SELECT 'backup reads users and _prisma_migrations, writes nothing' AS check_name,
              has_table_privilege('replay_backup', 'public.users', 'SELECT')
              AND has_table_privilege('replay_backup', 'public._prisma_migrations', 'SELECT')
              AND NOT has_table_privilege('replay_backup', 'public.users', 'INSERT, UPDATE, DELETE, TRUNCATE') AS ok
       UNION ALL
       SELECT 'backup sessions are read-only with no timeouts',
              (SELECT array_agg(c ORDER BY c) FROM pg_db_role_setting s JOIN pg_roles r ON r.oid = s.setrole, unnest(s.setconfig) c
                WHERE r.rolname = 'replay_backup' AND s.setdatabase = 0)
              = ARRAY['default_transaction_read_only=on', 'idle_in_transaction_session_timeout=0', 'statement_timeout=0']
       UNION ALL
       SELECT 'pg_stat_statements installed', EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_stat_statements');`,
    );
    const checks = parseSelfChecks(out);
    assert.deepEqual(checks.failed, []);
    assert.equal(checks.passed.length, 3);
  });

  it("a second run of the post-migrate stage is idempotent (same result, the worker waiver at most)", async () => {
    const r = await cli(["--url-env", "D1_IT_URL", "--stage", "post-migrate", "--apply"], { D1_IT_URL: BASE, ...rolePasswords });
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /^ok backup: 9 self-check\(s\) t$/m);
  });
});

describe("old-db probe and target check on a 17-migration scratch database", { skip }, () => {
  const db = `p13_d1_it_${process.pid}`;
  const url = BASE ? withDb(BASE, db) : "";
  const outDir = mkdtempSync(path.join(tmpdir(), "p13-d1-probe-"));

  before(() => {
    sql(BASE!, `DROP DATABASE IF EXISTS "${db}" WITH (FORCE);\nCREATE DATABASE "${db}";`);
    for (const m of BASELINE_MIGRATIONS) {
      sql(url, readFileSync(path.join(ROOT, "packages/db/prisma/migrations", m, "migration.sql"), "utf8"));
    }
    sql(
      url,
      `CREATE TABLE "_prisma_migrations" (
         "id" VARCHAR(36) PRIMARY KEY NOT NULL, "checksum" VARCHAR(64) NOT NULL, "finished_at" TIMESTAMPTZ,
         "migration_name" VARCHAR(255) NOT NULL, "logs" TEXT, "rolled_back_at" TIMESTAMPTZ,
         "started_at" TIMESTAMPTZ NOT NULL DEFAULT now(), "applied_steps_count" INTEGER NOT NULL DEFAULT 0);
       INSERT INTO "_prisma_migrations" (id, checksum, finished_at, migration_name, applied_steps_count)
       SELECT gen_random_uuid()::text, md5(n), now(), n, 1 FROM unnest(ARRAY[${BASELINE_MIGRATIONS.map((m) => `'${m}'`).join(", ")}]) AS n;`,
    );
  });
  after(() => {
    if (BASE) sql(BASE, `DROP DATABASE IF EXISTS "${db}" WITH (FORCE);`);
    rmSync(outDir, { recursive: true, force: true });
  });

  it("an empty 17-migration target passes the target check", async () => {
    const r = await cli(["--url-env", "D1_IT_OLD", "--read", "launch/sql/target-check.sql"], { D1_IT_OLD: url });
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /target check: ok/);
  });

  it("rows, an orphan and a duplicate: the probe shows them, the target check stops", async () => {
    sql(
      url,
      `INSERT INTO users ("referenceId", code, "googleId", email, name, "updatedAt", role)
       VALUES ('u-ref-1', 'C1', 'g-1', 'Same@Example.com', 'One', now(), 'ADMIN'),
              ('u-ref-2', 'C2', 'g-2', 'same@example.com', 'Two', now(), 'USER'),
              ('u-ref-3', 'DEMO_PLAYER_001', 'system:demo', 'demo@replaychess.local', 'Demo', now(), 'USER');
       ALTER TABLE games DROP CONSTRAINT "games_creatorId_fkey";
       INSERT INTO games ("referenceId", "creatorId", status, "initialTimeSeconds", "incrementSeconds", "creatorTimeRemaining",
                          "opponentTimeRemaining", "expiresAt", "updatedAt", "startingFen", "gameData")
       VALUES ('g-ref-1', 999999, 'COMPLETED', 300, 0, 300, 300, now(), now(),
               'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
               '{"gameMode": "friend", "method": "checkmate", "moveHistory": ["e4", "e5"]}');`,
    );
    const file = path.join(outDir, "probe.txt");
    const p = await cli(["--url-env", "D1_IT_OLD", "--read", "launch/sql/old-db-probe.sql", "--out", file], { D1_IT_OLD: url });
    assert.equal(p.code, 0, p.out);
    const probe = readFileSync(file, "utf8");
    assert.match(probe, /^orphans\|games\.creatorId\|1$/m);
    assert.match(probe, /^orphans\|games\.opponentId\|0$/m);
    assert.match(probe, /^duplicates\|users\.lower\(email\)\|1$/m);
    assert.match(probe, /^users_shape\|3\|3\|1\|/m);
    assert.match(probe, /^admins\|u-ref-1\|C1\|/m);
    assert.match(probe, /^system_users\|u-ref-3\|DEMO_PLAYER_001\|t\|active$/m);
    assert.match(probe, /^games_gamedata\|friend\|checkmate\|1\|1\|2\|/m);
    assert.match(probe, /^tables\|users\|3\|/m);
    assert.equal(probe.match(/^migrations_vs_baseline\|\d{14}_[a-z0-9_]+\|ok$/gm)?.length, 17);
    assert.match(probe, /^server\|PostgreSQL /m);
    assert.doesNotMatch(probe, /@example\.com|g-1\b/i, "no email or Google id of a real user in the probe output");

    const t = await cli(["--url-env", "D1_IT_OLD", "--read", "launch/sql/target-check.sql"], { D1_IT_OLD: url });
    assert.equal(t.code, 1);
    assert.match(t.out, /target check FAILED \(every table except _prisma_migrations is empty, target_ok\)/);
  });

  it("drift (a column of the baseline schema dropped) makes the probe exit 1 and keeps the other sections", async () => {
    sql(url, `ALTER TABLE users DROP COLUMN "trialStartedAt";`);
    const file = path.join(outDir, "probe-drift.txt");
    const p = await cli(["--url-env", "D1_IT_OLD", "--read", "launch/sql/old-db-probe.sql", "--out", file], { D1_IT_OLD: url });
    assert.equal(p.code, 1);
    assert.match(p.out, /column "trialStartedAt" does not exist/);
    assert.match(p.out, /drift \(plan §8\.4\)/);
    const probe = readFileSync(file, "utf8");
    assert.match(probe, /^orphans\|games\.creatorId\|1$/m, "later sections still ran");
  });
});

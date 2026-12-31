// check-grants against a real Postgres (phase-13 plan §6.3, §12.1 `check-grants` row; P13-D3). Needs TEST_DATABASE_URL
// (a LOOPBACK database; only its server is used) and a psql (`psql` on PATH, or LAUNCH_PSQL: locally the container's psql
// through docker exec). Skips without either, the repo convention for DB-backed tests.
//
// The test builds its OWN scratch database on that server, exactly as the window does: `prisma migrate deploy` of every
// migration in the tree, then the ordered production role set (`apply-roles --stage all --apply`). Then:
//   - the fresh database matches packages/db/sql/grants.matrix.json (green);
//   - one extra table privilege -> red ("extra"); one revoked table privilege -> red ("missing");
//   - an extra column grant and a revoked column grant -> red, both ways;
//   - a table owned by a runtime role, CREATE on schema public -> red whatever the matrix says;
//   - the CLI exits 0 / 1 accordingly and --json carries the findings.
// Only per-database objects of the scratch database are changed (never role attributes, memberships or settings:
// those are cluster-wide and shared with the rest of the harness). The scratch database is dropped at the end.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { assertDbTargetAllowed } from "../../apps/web/scripts/launch/lib/guard";
import { ROOT, main as applyRoles, pgEnvFromUrl, psqlCommand, runPsql } from "./apply-roles";
import { checkGrants, main } from "./check-grants";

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

async function withEnv<T>(env: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const saved: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(env)) {
    saved[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

// Roles exist on the harness/CI server already (an existing role keeps its password); a missing one is created with the
// password of its test URL, else a random one.
const rolePasswords = {
  APP_PASSWORD: passwordOf(process.env.TEST_APP_DATABASE_URL) ?? randomBytes(18).toString("hex"),
  RT_PASSWORD: passwordOf(process.env.TEST_REALTIME_DATABASE_URL) ?? randomBytes(18).toString("hex"),
  WK_PASSWORD: passwordOf(process.env.TEST_WORKER_DATABASE_URL) ?? randomBytes(18).toString("hex"),
  BK_PASSWORD: passwordOf(process.env.TEST_BACKUP_DATABASE_URL) ?? randomBytes(18).toString("hex"),
};

describe("check-grants on a fresh database built like the window (migrate deploy + the production role set)", { skip }, () => {
  const db = `p13_d3_it_${process.pid}`;
  const url = BASE ? withDb(BASE, db) : "";
  const check = () => checkGrants({ url, psql: PSQL, env: {}, argv: [], label: "D3_IT_URL" });
  const kinds = () => check().findings.map((f) => `${f.kind} ${f.section} ${f.object}${f.role ? ` ${f.role}` : ""}`);

  before(async () => {
    sql(BASE!, `DROP DATABASE IF EXISTS "${db}" WITH (FORCE);\nCREATE DATABASE "${db}";`);
    execFileSync("pnpm", ["exec", "prisma", "migrate", "deploy"], {
      cwd: path.join(ROOT, "packages/db"),
      env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", DATABASE_URL: url, DIRECT_URL: url, PRISMA_HIDE_UPDATE_MESSAGE: "1" },
      stdio: "ignore",
      timeout: 300_000,
    });
    const lines: string[] = [];
    const code = await withEnv({ D3_IT_URL: url, ...rolePasswords }, () => applyRoles(["--url-env", "D3_IT_URL", "--stage", "all", "--apply"], (s) => lines.push(s)));
    assert.equal(code, 0, lines.join("\n"));
  });
  after(() => {
    if (BASE) sql(BASE, `DROP DATABASE IF EXISTS "${db}" WITH (FORCE);`);
  });

  it("is green: no missing and no extra privilege, nothing owned by a runtime role", () => {
    const r = check();
    assert.deepEqual(r.findings, []);
    assert.equal(r.ok, true);
    assert.ok(r.counts.tables >= 50 && r.counts.columns >= 100, JSON.stringify(r.counts));
  });

  it("an EXTRA table privilege fails", () => {
    sql(url, "GRANT INSERT ON users TO replay_realtime;");
    try {
      assert.deepEqual(kinds(), ["extra tables users replay_realtime"]);
    } finally {
      sql(url, "REVOKE INSERT ON users FROM replay_realtime;");
    }
    assert.deepEqual(kinds(), []);
  });

  it("a MISSING table privilege fails", () => {
    sql(url, "REVOKE DELETE ON training_cards FROM replay_app;");
    try {
      assert.deepEqual(kinds(), ["missing tables training_cards replay_app"]);
    } finally {
      sql(url, "GRANT DELETE ON training_cards TO replay_app;");
    }
    assert.deepEqual(kinds(), []);
  });

  it("column grants: an extra column grant and a revoked one both fail", () => {
    sql(url, `GRANT SELECT (email) ON users TO replay_realtime;\nREVOKE UPDATE ("gamesVersion") ON users FROM replay_realtime;`);
    try {
      assert.deepEqual(kinds().sort(), ["extra columns users.email replay_realtime", "missing columns users.gamesVersion replay_realtime"]);
    } finally {
      sql(url, `REVOKE SELECT (email) ON users FROM replay_realtime;\nGRANT UPDATE ("gamesVersion") ON users TO replay_realtime;`);
    }
    assert.deepEqual(kinds(), []);
  });

  it("a sequence and a function privilege are compared too", () => {
    sql(url, "GRANT USAGE ON SEQUENCE users_id_seq TO replay_worker;\nREVOKE EXECUTE ON FUNCTION schema_head() FROM replay_app;");
    try {
      assert.deepEqual(kinds().sort(), ["extra sequences users_id_seq replay_worker", "missing functions schema_head() replay_app"]);
    } finally {
      sql(url, "REVOKE USAGE ON SEQUENCE users_id_seq FROM replay_worker;\nGRANT EXECUTE ON FUNCTION schema_head() TO replay_app;");
    }
    assert.deepEqual(kinds(), []);
  });

  it("a table owned by a runtime role and CREATE on schema public fail (hard rules)", () => {
    const owner = sql(url, "SELECT 'owner|' || tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'webhook_events';")
      .split("\n")
      .find((l) => l.startsWith("owner|"))!
      .split("|")[1]!;
    sql(url, "ALTER TABLE webhook_events OWNER TO replay_worker;\nGRANT CREATE ON SCHEMA public TO replay_app;");
    try {
      const msgs = check().findings.map((f) => f.message);
      assert.ok(msgs.some((m) => /relation webhook_events is owned by replay_worker/.test(m)), msgs.join("\n"));
      assert.ok(msgs.some((m) => /replay_app has CREATE on schema public/.test(m)), msgs.join("\n"));
    } finally {
      sql(url, `ALTER TABLE webhook_events OWNER TO "${owner}";\nREVOKE CREATE ON SCHEMA public FROM replay_app;`);
    }
    // The owner change moved the owner's own grant rows only; the runtime roles' privileges are back as they were.
    assert.deepEqual(kinds(), []);
  });

  it("the CLI exits 0 when green and 1 with the findings (also as --json)", async () => {
    const out: string[] = [];
    assert.equal(await main(["--url-env", "D3_IT_URL"], (s) => out.push(s), { D3_IT_URL: url, LAUNCH_PSQL: process.env.LAUNCH_PSQL }), 0, out.join("\n"));
    assert.match(out.join("\n"), /check-grants: ok/);
    assert.doesNotMatch(out.join("\n"), /postgres(ql)?:\/\//, "the URL is never printed");
    sql(url, "GRANT TRUNCATE ON jobs TO replay_worker;");
    try {
      const lines: string[] = [];
      assert.equal(await main(["--url-env", "D3_IT_URL", "--json"], (s) => lines.push(s), { D3_IT_URL: url, LAUNCH_PSQL: process.env.LAUNCH_PSQL }), 1);
      const parsed = JSON.parse(lines.join("\n")) as { ok: boolean; findings: { kind: string; object: string; role: string }[] };
      assert.equal(parsed.ok, false);
      assert.deepEqual(parsed.findings.map((f) => [f.kind, f.object, f.role]), [["extra", "jobs", "replay_worker"]]);
    } finally {
      sql(url, "REVOKE TRUNCATE ON jobs FROM replay_worker;");
    }
  });
});

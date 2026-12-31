// The ordered production role set and its runner (phase-13 plan §6.3; P13-D1). Unit level: no database, no psql.
// The database-backed run is apply-roles.int.test.ts.
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import {
  ApplyRolesError,
  ROOT,
  loadOrder,
  main,
  parseArgs,
  parseOrder,
  parseSelfChecks,
  pgEnvFromUrl,
  planSteps,
  preambleFor,
  psqlCommand,
  psqlQuote,
  redact,
  type OrderStep,
} from "./apply-roles";

const ROLE_DIR = "packages/db/scripts/roles";
const SECRET = "pw-s3cr3t-xyz";

/** The harness/CI order (db.sh roles): base files, then <role>.pNN.sql by phase, replay_app < replay_worker < socket < replay_backup. */
function expectedPostMigrateOrder(): string[] {
  const base = [
    "packages/db/sql/roles.sql",
    `${ROLE_DIR}/socket.p3.sql`,
    "scripts/db/replay-app-role.sql",
    `${ROLE_DIR}/replay_app.p3.sql`,
    `${ROLE_DIR}/replay_worker.sql`,
    `${ROLE_DIR}/replay_backup.sql`,
  ];
  const kinds = ["replay_app", "replay_worker", "socket", "replay_backup"];
  const phased = readdirSync(path.join(ROOT, ROLE_DIR))
    .map((f) => /^(replay_app|replay_worker|socket|replay_backup)\.p(\d+)\.sql$/.exec(f))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => ({ file: `${ROLE_DIR}/${m[0]}`, kind: kinds.indexOf(m[1]!), phase: Number(m[2]) }))
    .filter((f) => !base.includes(f.file))
    .sort((a, b) => a.phase - b.phase || a.kind - b.kind)
    .map((f) => f.file);
  return [...base, ...phased];
}

describe("order.json", () => {
  const order = loadOrder();

  it("t-3d steps are the extension, roles, settings and default privileges, in that order", () => {
    assert.deepEqual(
      order.steps.filter((s) => s.stage === "t-3d").map((s) => s.id),
      ["extensions", "assert-roles", "settings", "default-privileges"],
    );
  });

  it("post-migrate lists every role file of the tree exactly once, in the harness/CI order", () => {
    const listed = order.steps.filter((s) => s.stage === "post-migrate" && existsSync(path.join(ROOT, s.file))).map((s) => s.file);
    assert.deepEqual(listed, expectedPostMigrateOrder());
  });

  it("every listed file exists, except a later-phase file (P12) whose phase is not merged", () => {
    for (const s of order.steps) {
      if (existsSync(path.join(ROOT, s.file))) continue;
      assert.equal(s.laterPhase, "P12", `${s.file} is missing and not a later-phase file`);
    }
    // P12's two files (phase12 signatures) sit after P11 and before P13 once merged.
    const ids = order.steps.map((s) => s.id);
    assert.ok(ids.indexOf("replay_app.p11") < ids.indexOf("replay_worker.p12"));
    assert.ok(ids.indexOf("socket.p12") < ids.indexOf("replay_app.p13"));
  });

  it("passwords come from APP/RT/WK/BK_PASSWORD only, for the files that create roles", () => {
    const vars = Object.fromEntries(order.steps.filter((s) => s.vars).map((s) => [s.id, s.vars]));
    assert.deepEqual(vars, {
      "assert-roles": { app_password: "APP_PASSWORD", rt_password: "RT_PASSWORD", wk_password: "WK_PASSWORD", bk_password: "BK_PASSWORD" },
      realtime: { rt_password: "RT_PASSWORD" },
      app: { app_password: "APP_PASSWORD" },
      worker: { wk_password: "WK_PASSWORD" },
      backup: { bk_password: "BK_PASSWORD" },
    });
    for (const s of order.steps) {
      const sql = readFileSyncSafe(s.file);
      if (sql === null) continue;
      for (const v of sql.matchAll(/:'([a-z_]+_password)'/g)) assert.ok(s.vars?.[v[1]!], `${s.file} uses ${v[1]} but order.json does not pass it`);
    }
  });

  it("the only re-run waiver is the P3 worker DELETE check, with its reason", () => {
    const waived = order.steps.filter((s) => s.rerunWaivers);
    assert.deepEqual(waived.map((s) => s.id), ["worker"]);
    assert.deepEqual(Object.keys(waived[0]!.rerunWaivers!), ["DELETE only on the queue, analysis tables and the pruned tables"]);
    assert.ok(readFileSync(path.join(ROOT, waived[0]!.file), "utf8").includes("'DELETE only on the queue, analysis tables and the pruned tables'"));
  });

  it("10_settings.sql sets exactly the timeouts the per-role files set", () => {
    const settings = alterRoleSets(readFileSync(path.join(ROOT, "packages/db/sql/production/10_settings.sql"), "utf8"));
    const fromFiles = [
      "packages/db/sql/roles.sql",
      "scripts/db/replay-app-role.sql",
      `${ROLE_DIR}/replay_worker.sql`,
      `${ROLE_DIR}/replay_backup.sql`,
    ].flatMap((f) => alterRoleSets(readFileSync(path.join(ROOT, f), "utf8")));
    assert.equal(settings.length, 12, "three settings for each of the four roles");
    assert.deepEqual([...settings].sort(), [...fromFiles].sort());
  });

  it("parseOrder refuses unknown keys, duplicates, bad stages, unsafe paths and t-3d after post-migrate", () => {
    const base = { stages: { "t-3d": "a", "post-migrate": "b" } };
    const step = (o: Partial<OrderStep> & Record<string, unknown>) => ({ id: "x", stage: "t-3d", file: "a/b.sql", ...o });
    assert.throws(() => parseOrder({ ...base, steps: [step({ extra: 1 })] }), /unknown key extra/);
    assert.throws(() => parseOrder({ ...base, steps: [step({}), step({ file: "c.sql" })] }), /duplicate step id/);
    assert.throws(() => parseOrder({ ...base, steps: [step({}), step({ id: "y" })] }), /duplicate file/);
    assert.throws(() => parseOrder({ ...base, steps: [step({ stage: "later" as never })] }), /stage must be/);
    assert.throws(() => parseOrder({ ...base, steps: [step({ file: "../etc/x.sql" })] }), /file invalid/);
    assert.throws(() => parseOrder({ ...base, steps: [step({ vars: { pw: "lower" } })] }), /vars pw invalid/);
    assert.throws(() => parseOrder({ ...base, steps: [step({ rerunWaivers: { c: "short" } })] }), /needs a reason/);
    assert.throws(
      () => parseOrder({ ...base, steps: [step({ stage: "post-migrate" }), step({ id: "y", file: "c.sql" })] }),
      /t-3d step comes after a post-migrate step/,
    );
    assert.throws(() => parseOrder({ stages: { "t-3d": "a" }, steps: [step({})] }), /stages.post-migrate/);
  });
});

function readFileSyncSafe(rel: string): string | null {
  const abs = path.join(ROOT, rel);
  return existsSync(abs) ? readFileSync(abs, "utf8") : null;
}

/** "role setting=value" for every ALTER ROLE … SET in a file (quotes dropped). */
function alterRoleSets(sql: string): string[] {
  return [...sql.matchAll(/^ALTER ROLE (\w+) SET (\w+) = '?([^';]+)'?;/gm)].map((m) => `${m[1]} ${m[2]}=${m[3]}`);
}

describe("planSteps", () => {
  const order = loadOrder();

  it("skips missing P12 files under early/launch-a, reports them missing under full", () => {
    const early = planSteps(order, { stage: "post-migrate", variant: "early", env: {} });
    const p12 = early.filter((p) => p.step.laterPhase === "P12");
    for (const p of p12) assert.equal(p.status, existsSync(path.join(ROOT, p.step.file)) ? "run" : "skip-later-phase");
    const full = planSteps(order, { stage: "post-migrate", variant: "full", env: {} });
    for (const p of full.filter((x) => x.step.laterPhase === "P12")) assert.equal(p.status, existsSync(path.join(ROOT, p.step.file)) ? "run" : "missing");
  });

  it("filters by stage and reports whether each password variable is set, never its value", () => {
    const plan = planSteps(order, { stage: "t-3d", variant: "early", env: { BK_PASSWORD: SECRET } });
    assert.deepEqual(plan.map((p) => p.step.stage), ["t-3d", "t-3d", "t-3d", "t-3d"]);
    const roles = plan.find((p) => p.step.id === "assert-roles")!;
    assert.deepEqual(roles.vars.find((v) => v.name === "bk_password"), { name: "bk_password", env: "BK_PASSWORD", set: true });
    assert.ok(!JSON.stringify(plan).includes(SECRET));
    for (const p of plan) assert.match(p.sha256 ?? "", /^[0-9a-f]{12}$/);
  });
});

describe("psql plumbing", () => {
  it("psqlQuote doubles quotes, escapes backslashes and refuses control characters", () => {
    assert.equal(psqlQuote("abc"), "'abc'");
    assert.equal(psqlQuote("a'b"), "'a''b'");
    assert.equal(psqlQuote("a\\nb"), "'a\\\\nb'");
    assert.throws(() => psqlQuote("a\nb"), ApplyRolesError);
  });

  it("preambleFor sets only the variables whose environment value exists", () => {
    const step: OrderStep = { id: "x", stage: "t-3d", file: "x.sql", vars: { bk_password: "BK_PASSWORD", wk_password: "WK_PASSWORD" } };
    assert.equal(preambleFor(step, { BK_PASSWORD: "p'w" }), "\\set bk_password 'p''w'\n");
    assert.equal(preambleFor(step, {}), "");
  });

  it("pgEnvFromUrl maps the URL to libpq variables, ignores Prisma-only parameters, refuses unknown ones", () => {
    const env = pgEnvFromUrl(`postgresql://owner%40x:${SECRET}@ep-x.neon.tech:5433/neondb?sslmode=require&channel_binding=require&connection_limit=5&pgbouncer=true`);
    assert.deepEqual(env, {
      PGHOST: "ep-x.neon.tech",
      PGPORT: "5433",
      PGDATABASE: "neondb",
      PGUSER: "owner@x",
      PGPASSWORD: SECRET,
      PGSSLMODE: "require",
      PGCHANNELBINDING: "require",
      PGAPPNAME: "replay-apply-roles",
    });
    assert.equal(pgEnvFromUrl("postgresql://u@[::1]/d").PGHOST, "::1");
    assert.throws(() => pgEnvFromUrl(`postgresql://u:${SECRET}@h/d?options=-c%20x`), (e: unknown) => {
      assert.ok(e instanceof ApplyRolesError && /unsupported connection parameter options/.test(e.message) && !e.message.includes(SECRET));
      return true;
    });
  });

  it("parseSelfChecks reads `name|t` / `name|f` rows only", () => {
    const out = "target database:|x\ncheck_name|ok\nrole can log in|t\nno CREATE on schema public|f\nusers|12\n";
    assert.deepEqual(parseSelfChecks(out), { passed: ["role can log in"], failed: ["no CREATE on schema public"] });
  });

  it("redact removes any connection string", () => {
    assert.equal(redact(`x postgresql://u:${SECRET}@h/d y`), "x <db-url> y");
  });

  it("psqlCommand: flag, then LAUNCH_PSQL, then psql", () => {
    assert.deepEqual(psqlCommand("docker exec -i c psql", {}), ["docker", "exec", "-i", "c", "psql"]);
    assert.deepEqual(psqlCommand(undefined, { LAUNCH_PSQL: " psql17 " }), ["psql17"]);
    assert.deepEqual(psqlCommand(undefined, {}), ["psql"]);
  });
});

describe("CLI", () => {
  it("parseArgs: --apply needs a stage, --read excludes --apply/--stage, --out needs --read, NAME only for --url-env", () => {
    assert.throws(() => parseArgs(["--apply"]), /explicit --stage/);
    assert.throws(() => parseArgs(["--read", "launch/sql/target-check.sql", "--apply", "--stage", "all"]), /cannot be combined/);
    assert.throws(() => parseArgs(["--out", "/tmp/x"]), /only for --read/);
    assert.throws(() => parseArgs(["--url-env", "postgresql://u:p@h/d"]), /NAME/);
    assert.throws(() => parseArgs(["--stage", "later"]), /--stage must be/);
    assert.throws(() => parseArgs(["--bogus"]), /unknown argument/);
    assert.deepEqual(parseArgs(["--stage", "t-3d", "--apply", "--i-am-in-the-window"]), { apply: true, urlEnv: "PROD_DIRECT_URL", stage: "t-3d" });
  });

  async function run(argv: string[], env: Record<string, string | undefined>): Promise<{ code: number; out: string }> {
    const saved: Record<string, string | undefined> = {};
    for (const k of Object.keys(env)) {
      saved[k] = process.env[k];
      if (env[k] === undefined) delete process.env[k];
      else process.env[k] = env[k];
    }
    const lines: string[] = [];
    try {
      const code = await main(argv, (s) => lines.push(s));
      return { code, out: lines.join("\n") };
    } finally {
      for (const k of Object.keys(saved)) {
        if (saved[k] === undefined) delete process.env[k];
        else process.env[k] = saved[k];
      }
    }
  }

  it("dry run prints the plan with host/db only and executes nothing (no psql needed)", async () => {
    const r = await run(["--url-env", "D1_TEST_URL", "--psql", "/nonexistent/psql"], {
      D1_TEST_URL: `postgresql://postgres:${SECRET}@127.0.0.1:56999/p13d1dry`,
      BK_PASSWORD: SECRET,
    });
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /DRY RUN/);
    assert.match(r.out, /target: 127\.0\.0\.1:56999\/p13d1dry \(loopback\)/);
    assert.match(r.out, /bk_password<-BK_PASSWORD\(set\)/);
    assert.ok(!r.out.includes(SECRET), "no secret in the output");
  });

  it("refuses a Neon host without the consent flag, and an unlisted remote host, before anything runs", async () => {
    const neon = await run(["--url-env", "D1_TEST_URL", "--stage", "t-3d", "--apply", "--psql", "/nonexistent/psql"], {
      D1_TEST_URL: `postgresql://o:${SECRET}@ep-shiny-shape-b8lvr0f5.c-14.us-east-1.aws.neon.tech/neondb`,
      LAUNCH_ALLOWED_HOSTS: "ep-shiny-shape-b8lvr0f5.c-14.us-east-1.aws.neon.tech",
    });
    assert.equal(neon.code, 1);
    assert.match(neon.out, /Neon host.*--i-am-in-the-window/);
    const remote = await run(["--url-env", "D1_TEST_URL", "--stage", "t-3d", "--apply"], {
      D1_TEST_URL: `postgresql://o:${SECRET}@db.example.com/x`,
      LAUNCH_ALLOWED_HOSTS: undefined,
      BACKFILL_ALLOWED_HOSTS: undefined,
    });
    assert.equal(remote.code, 1);
    assert.match(remote.out, /db\.example\.com is not loopback and not listed/);
    for (const o of [neon.out, remote.out]) assert.ok(!o.includes(SECRET));
  });

  it("--apply without the URL variable set is refused; read mode accepts only the two launch files and an --out outside the repo", async () => {
    const noUrl = await run(["--url-env", "D1_UNSET_URL", "--stage", "all", "--apply"], { D1_UNSET_URL: undefined });
    assert.equal(noUrl.code, 1);
    assert.match(noUrl.out, /D1_UNSET_URL is not set/);
    const other = await run(["--url-env", "D1_TEST_URL", "--read", "packages/db/sql/production/00_assert_roles.sql"], { D1_TEST_URL: "postgresql://u@127.0.0.1/x" });
    assert.equal(other.code, 1);
    assert.match(other.out, /--read accepts only/);
    const inside = await run(["--url-env", "D1_TEST_URL", "--read", "launch/sql/old-db-probe.sql", "--out", path.join(ROOT, "launch/probe.txt")], {
      D1_TEST_URL: "postgresql://u@127.0.0.1/x",
    });
    assert.equal(inside.code, 1);
    assert.match(inside.out, /--out must be outside the repository/);
    assert.equal((await run(["--bogus"], {})).code, 2);
  });
});

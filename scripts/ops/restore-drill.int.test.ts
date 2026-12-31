// scripts/ops/restore-drill.sh end to end on the local Postgres 17 (phase-13 plan §7.6 restore drill, §15 item 8): a
// source database holding the int database's real rows, its backup made the way the worker makes it (pg_dump
// --format=custom --compress=6 --no-owner --no-privileges --schema=public, then age to a recipient), and a `drill…`
// database the script restores into. Checks: the guards (a target that is not a drill database, the source itself, a
// remote host without the allow-list) refuse before anything runs; the dry run stops after the TOC; `--apply`
// decrypts, restores, runs P13-D2's verify-counts --mode drill (every table: counts + digests) and writes the
// `backup.restore_drill` audit row; a source that pruned and churned after the dump (jobs past the 14-day retention,
// swept rate-limit windows) still passes, because the drill compares exactly against the archive's own row counts and
// only one-sided against the live source (verify-1 correctness F1); a restore that silently lost rows fails with exit 1,
// "drill FAILED" and a `{ ok: false, tablesDiffer }` audit row (verify-1 tests F1); a wrong key fails with nothing
// restored. The whole worker path (the object the BACKUP job stored) is the acceptance run in the P13-E2 hand-back.
//
// Needs TEST_DATABASE_URL (owner) and LAUNCH_PSQL (the harness' `docker exec … psql` wrapper; pg_dump / pg_restore
// run through the same prefix). Skipped otherwise. Loopback only.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { Encrypter, generateX25519Identity, identityToRecipient } from "age-encryption";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const SCRIPT = path.join(REPO, "scripts/ops/restore-drill.sh");
const OWNER = process.env.TEST_DATABASE_URL;
const PSQL = process.env.LAUNCH_PSQL;
const skip = !OWNER ? "TEST_DATABASE_URL not set" : !PSQL || !/(^|\s)psql$/.test(PSQL) ? "LAUNCH_PSQL (a psql wrapper) not set" : false;

const run = `${Date.now().toString(36)}${process.pid}`;
const SOURCE_DB = `p13e2src_${run}`;
const DRILL_DB = `drill_e2_${run}`;
const DATE = "2027-01-03";

function urlOf(db: string): string {
  const u = new URL(OWNER!);
  u.pathname = `/${db}`;
  return u.toString();
}

/** libpq variables of a URL (the wrapper passes them with `docker exec -e NAME`). */
function pgEnv(url: string): Record<string, string> {
  const u = new URL(url);
  return { PGHOST: u.hostname, PGPORT: u.port || "5432", PGUSER: decodeURIComponent(u.username), PGPASSWORD: decodeURIComponent(u.password), PGDATABASE: u.pathname.slice(1), PGAPPNAME: "drill-test" };
}

const tool = (name: string) => PSQL!.replace(/psql$/, name).split(/\s+/);
const baseEnv = { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" };

function sql(db: string, statement: string): string {
  const [cmd, ...args] = tool("psql");
  const r = spawnSync(cmd!, [...args, "-v", "ON_ERROR_STOP=1", "-Atc", statement], { env: { ...baseEnv, ...pgEnv(urlOf(db)) }, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`psql failed (${r.status}): ${r.stderr.slice(0, 200)}`);
  return r.stdout.trim();
}

/** Runs `name` with the libpq variables of `db`, stdin from a buffer, stdout to a buffer. */
function pgTool(name: string, args: string[], db: string, input?: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const [cmd, ...pre] = tool(name);
    const p = spawn(cmd!, [...pre, ...args], { env: { ...baseEnv, ...pgEnv(urlOf(db)) }, stdio: ["pipe", "pipe", "pipe"] });
    const out: Buffer[] = [];
    let err = "";
    p.stdout.on("data", (c: Buffer) => out.push(c));
    p.stderr.on("data", (c: Buffer) => (err += c.toString()));
    p.on("error", reject);
    p.on("close", (code) => (code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`${name} exited ${code}: ${err.slice(0, 300)}`))));
    p.stdin.on("error", () => undefined);
    p.stdin.end(input ?? Buffer.alloc(0));
  });
}

async function encrypt(plain: Buffer, recipient: string): Promise<Buffer> {
  const e = new Encrypter();
  e.addRecipient(recipient);
  return Buffer.from(await e.encrypt(new Uint8Array(plain)));
}

function drill(args: string[], env: Record<string, string>): { code: number; out: string } {
  const r = spawnSync("bash", [SCRIPT, ...args], { env: { ...baseEnv, LAUNCH_PSQL: PSQL!, TMPDIR: tmpdir(), ...env }, encoding: "utf8", timeout: 300_000 });
  return { code: r.status ?? -1, out: `${r.stdout}\n${r.stderr}` };
}

describe("restore-drill.sh (Postgres 17, real rows)", { skip, timeout: 600_000 }, () => {
  let dir: string;
  let identityFile: string;
  let objectFile: string;
  let env: Record<string, string>;

  before(async () => {
    const host = new URL(OWNER!).hostname;
    if (!["localhost", "127.0.0.1", "::1"].includes(host)) throw new Error(`refusing ${host}: local Postgres only`);
    dir = mkdtempSync(path.join(tmpdir(), "restore-drill-test-"));
    const intDb = new URL(OWNER!).pathname.slice(1);
    sql(intDb, `CREATE DATABASE ${SOURCE_DB}`);
    sql(intDb, `CREATE DATABASE ${DRILL_DB}`);
    // the source: the int database's real rows (its own dump restored)
    const seed = await pgTool("pg_dump", ["--format=custom", "--no-owner", "--no-privileges", "--schema=public"], intDb);
    await pgTool("pg_restore", ["--clean", "--if-exists", "--no-owner", "--no-privileges", "--exit-on-error", `--dbname=${SOURCE_DB}`], SOURCE_DB, seed);
    // Live rate-limit windows as the web app keeps them (the int database has next to none): 1,000 open windows.
    sql(SOURCE_DB, `INSERT INTO rate_limit_windows (key, count, "resetAt") SELECT 'drill-test:' || g, 1, now() + interval '1 minute' FROM generate_series(1, 1000) g`);
    // the backup object, made as the worker makes it
    const dump = await pgTool("pg_dump", ["--format=custom", "--compress=6", "--no-owner", "--no-privileges", "--schema=public"], SOURCE_DB);
    const identity = await generateX25519Identity();
    identityFile = path.join(dir, "replay-backups.key");
    writeFileSync(identityFile, `${identity}\n`, { mode: 0o600 });
    objectFile = path.join(dir, `${DATE}.dump.age`);
    writeFileSync(objectFile, await encrypt(dump, await identityToRecipient(identity)));
    env = { PROD_DIRECT_URL: urlOf(SOURCE_DB), DRILL_DIRECT_URL: urlOf(DRILL_DB) };
  });
  after(() => {
    const intDb = new URL(OWNER!).pathname.slice(1);
    for (const db of [SOURCE_DB, DRILL_DB]) {
      try {
        sql(intDb, `DROP DATABASE IF EXISTS ${db} WITH (FORCE)`);
      } catch {
        // best effort
      }
    }
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  it("refuses a target that is not a drill database, the source itself, and an unlisted remote host", () => {
    const base = ["--in", objectFile, "--identity", identityFile];
    const notDrill = drill(base, { ...env, DRILL_DIRECT_URL: urlOf(SOURCE_DB.replace("src", "other")) });
    assert.equal(notDrill.code, 2, notDrill.out);
    assert.match(notDrill.out, /must name a drill database/);
    const same = drill(base, { ...env, PROD_DIRECT_URL: urlOf(DRILL_DB) });
    assert.equal(same.code, 2, same.out);
    const remote = drill(base, { ...env, DRILL_DIRECT_URL: "postgresql://replay@ep-calm-1.us-east-1.aws.neon.tech/drill_x" });
    assert.equal(remote.code, 2, remote.out);
    assert.match(remote.out, /refused/);
    for (const r of [notDrill, same, remote]) assert.ok(!r.out.includes(new URL(OWNER!).password || "\u0000"), "no password in the output");
  });

  it("dry run: decrypts and checks the TOC, restores nothing", () => {
    const r = drill(["--in", objectFile, "--identity", identityFile], env);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /archive: \d+ TOC entries, \d+ tables with data/);
    assert.match(r.out, /dry run: nothing restored/);
    assert.equal(sql(DRILL_DB, `SELECT count(*) FROM pg_tables WHERE schemaname = 'public'`), "0");
  });

  it("--apply: restores, verify-counts --mode drill passes, the audit row is written", () => {
    const reports = path.join(dir, "reports");
    const r = drill(["--in", objectFile, "--identity", identityFile, "--report-dir", reports, "--apply"], env);
    assert.equal(r.code, 0, r.out);
    const tables = Number(/drill passed: (\d+) tables match/.exec(r.out)?.[1]);
    assert.ok(tables >= 50, r.out);
    assert.equal(sql(DRILL_DB, `SELECT count(*) FROM users`), sql(SOURCE_DB, `SELECT count(*) FROM users`));
    assert.ok(Number(sql(DRILL_DB, `SELECT count(*) FROM users`)) > 0);
    const audit = sql(SOURCE_DB, `SELECT meta::text FROM audit_logs WHERE action = 'backup.restore_drill' AND "targetId" = 'drill-${DATE}' ORDER BY id DESC LIMIT 1`);
    assert.deepEqual(JSON.parse(audit), { ok: true, tables });
  });

  it("the source pruned and churned after the dump: the drill still passes (jobs past retention, swept rate-limit windows)", () => {
    const jobsBefore = Number(sql(SOURCE_DB, `SELECT count(*) FROM jobs`));
    assert.ok(jobsBefore >= 1000, `the int database holds real jobs (${jobsBefore})`);
    // After the nightly dump: housekeeping prunes 10 % of the jobs (the oldest finished ones, as prune-jobs does at the
    // BACKUP minute), and the web cron sweeps 300 expired rate-limit windows while 250 new ones open.
    sql(SOURCE_DB, `DELETE FROM jobs WHERE id IN (SELECT id FROM jobs ORDER BY id LIMIT ${Math.ceil(jobsBefore / 10)})`);
    sql(SOURCE_DB, `DELETE FROM rate_limit_windows WHERE key IN (SELECT key FROM rate_limit_windows WHERE key LIKE 'drill-test:%' ORDER BY key LIMIT 300)`);
    sql(SOURCE_DB, `INSERT INTO rate_limit_windows (key, count, "resetAt") SELECT 'drill-new:' || g, 1, now() + interval '1 minute' FROM generate_series(1, 250) g`);
    const reports = path.join(dir, "reports-churn");
    const r = drill(["--in", objectFile, "--identity", identityFile, "--report-dir", reports, "--apply"], env);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /taken \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z/, "the dump time is read from the TOC");
    const report = JSON.parse(readFileSync(path.join(reports, `restore-drill-${DATE}.json`), "utf8")) as {
      ok: boolean;
      tables: Record<string, { old: number; new: number; dumpRows?: number; growing?: { rule: string; basis: string } }>;
    };
    assert.equal(report.ok, true);
    assert.equal(report.tables.jobs!.new, jobsBefore, "the drill holds every job of the dump");
    assert.equal(report.tables.jobs!.dumpRows, jobsBefore);
    assert.deepEqual([report.tables.jobs!.growing!.basis, report.tables.jobs!.growing!.rule], ["rows-up-to-drill-max-id", "one-sided"]);
    assert.equal(report.tables.rate_limit_windows!.growing!.rule, "listed");
    assert.equal(report.tables.rate_limit_windows!.dumpRows, report.tables.rate_limit_windows!.new);
  });

  it("a restore that silently loses rows fails: exit 1, 'drill FAILED', and a failed audit row", () => {
    // A pg_restore that "succeeds" but leaves a table short (the failure the drill exists to catch): the real tool,
    // then 1 in 7 training attempts removed from the drill copy.
    const wrapper = path.join(dir, "lossy-restore.sh");
    writeFileSync(
      wrapper,
      [
        "#!/usr/bin/env bash",
        "set -euo pipefail",
        'real="${LAUNCH_PSQL%psql}pg_restore"',
        "# shellcheck disable=SC2086 # the wrapper prefix is a word list",
        '$real "$@"',
        '# only the restore into the drill database (not --list, not the --data-only count) loses rows',
        'case " $* " in *" --data-only "*) exit 0 ;; *" --dbname="*) ;; *) exit 0 ;; esac',
        "# shellcheck disable=SC2086",
        '${LAUNCH_PSQL} -v ON_ERROR_STOP=1 -qc "DELETE FROM training_attempts WHERE id % 7 = 0" >/dev/null',
        "",
      ].join("\n"),
      { mode: 0o700 },
    );
    const reports = path.join(dir, "reports-lossy");
    const r = drill(["--in", objectFile, "--identity", identityFile, "--report-dir", reports, "--apply"], { ...env, BACKUP_PG_RESTORE_CMD: `bash ${wrapper}` });
    assert.equal(r.code, 1, r.out);
    const m = /drill FAILED: (\d+) of (\d+) tables differ/.exec(r.out);
    assert.ok(m, r.out);
    const report = JSON.parse(readFileSync(path.join(reports, `restore-drill-${DATE}.json`), "utf8")) as { failures: string[] };
    assert.ok(report.failures.includes("dump_rows:training_attempts"), JSON.stringify(report.failures));
    assert.ok(report.failures.includes("count:training_attempts"), JSON.stringify(report.failures));
    const differ = new Set(report.failures.map((f) => f.split(":")[1]).filter(Boolean)).size;
    assert.equal(Number(m[1]), differ);
    const audit = sql(SOURCE_DB, `SELECT meta::text FROM audit_logs WHERE action = 'backup.restore_drill' AND "targetId" = 'drill-${DATE}' ORDER BY id DESC LIMIT 1`);
    assert.deepEqual(JSON.parse(audit), { ok: false, tables: Number(m[2]), tablesDiffer: differ });
    assert.doesNotMatch(r.out, /drill passed/);
  });

  // verify-1 re-run CD-1 / tests N3: pg_restore prints the archive's wall clock with the zone label of its own TZ. The
  // owner's laptop is not UTC, so the script lists the TOC with TZ=UTC, and refuses --apply when it still cannot read
  // a UTC time (unless --dumped-at gives the object's created-at).
  function tzWrapper(name: string, tz: "caller" | string): string {
    const container = PSQL!.trim().split(/\s+/).at(-2)!;
    const wrapper = path.join(dir, name);
    const tzArg = tz === "caller" ? '-e TZ="${TZ:-}"' : `-e TZ=${tz}`;
    writeFileSync(
      wrapper,
      ["#!/usr/bin/env bash", "set -euo pipefail", `exec docker exec -i ${tzArg} -e PGUSER -e PGPASSWORD -e PGDATABASE -e PGAPPNAME -e PGHOST=127.0.0.1 -e PGPORT=5432 ${container} pg_restore "$@"`, ""].join("\n"),
      { mode: 0o700 },
    );
    return `bash ${wrapper}`;
  }

  it("a caller in another zone (TZ=Asia/Kolkata): the TOC is listed in UTC and the dump time is still read", () => {
    const reports = path.join(dir, "reports-tz");
    const r = drill(["--in", objectFile, "--identity", identityFile, "--report-dir", reports, "--apply"], {
      ...env,
      TZ: "Asia/Kolkata",
      BACKUP_PG_RESTORE_CMD: tzWrapper("tz-restore.sh", "caller"),
    });
    assert.equal(r.code, 0, r.out);
    const m = /taken (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z)/.exec(r.out);
    assert.ok(m, r.out);
    // The object was made minutes ago by the test's before(): its UTC time is within the last hour, not 5.5 h off.
    const age = Date.now() - Date.parse(m[1]!);
    assert.ok(age >= -60_000 && age < 3_600_000, `dump time ${m[1]} is ${Math.round(age / 60_000)} min from now`);
    const report = JSON.parse(readFileSync(path.join(reports, `restore-drill-${DATE}.json`), "utf8")) as { ok: boolean; dumpedAt: string | null };
    assert.equal(report.ok, true);
    assert.equal(Date.parse(report.dumpedAt ?? ""), Date.parse(m[1]!), "the report carries the dump time");
  });

  it("a pg_restore that prints another zone whatever TZ says: --apply refuses without --dumped-at, passes with it", () => {
    const cmd = tzWrapper("ist-restore.sh", "Asia/Kolkata");
    const dry = drill(["--in", objectFile, "--identity", identityFile], { ...env, BACKUP_PG_RESTORE_CMD: cmd });
    assert.equal(dry.code, 0, dry.out);
    assert.match(dry.out, /warning: the archive's time is unknown in UTC \(pg_restore printed zone 'IST'\)/);
    assert.doesNotMatch(dry.out, /taken /);
    const refused = drill(["--in", objectFile, "--identity", identityFile, "--report-dir", path.join(dir, "reports-ist-refused"), "--apply"], { ...env, BACKUP_PG_RESTORE_CMD: cmd });
    assert.equal(refused.code, 1, refused.out);
    assert.match(refused.out, /pass --dumped-at with the object's created-at metadata/);
    assert.doesNotMatch(refused.out, /restored in/, "nothing was restored");
    const bad = drill(["--in", objectFile, "--identity", identityFile, "--dumped-at", "2026-12-18 02:16:07", "--apply"], { ...env, BACKUP_PG_RESTORE_CMD: cmd });
    assert.equal(bad.code, 2, bad.out);
    const createdAt = new Date(Date.now() - 60_000).toISOString();
    const reports = path.join(dir, "reports-ist");
    const r = drill(["--in", objectFile, "--identity", identityFile, "--dumped-at", createdAt, "--report-dir", reports, "--apply"], { ...env, BACKUP_PG_RESTORE_CMD: cmd });
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, new RegExp(`taken ${createdAt.replace(/\./g, "\\.")}`));
    const report = JSON.parse(readFileSync(path.join(reports, `restore-drill-${DATE}.json`), "utf8")) as { ok: boolean; dumpedAt: string | null };
    assert.equal(report.ok, true);
    assert.equal(Date.parse(report.dumpedAt ?? ""), Date.parse(createdAt), "the report carries --dumped-at");
  });

  it("a wrong key fails before anything is restored", async () => {
    const other = path.join(dir, "other.key");
    writeFileSync(other, `${await generateX25519Identity()}\n`, { mode: 0o600 });
    const r = drill(["--in", objectFile, "--identity", other, "--apply"], env);
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /decryption failed/);
  });
});

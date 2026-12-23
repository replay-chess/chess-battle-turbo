/**
 * pg_dump / pg_restore / psql / prisma migrate deploy for the launch data path (phase-13 plan §6.4, §8.3 steps 2-8,
 * §8.4 transit path, §11.4; P13-D2).
 *
 * The binaries are configurable so the same code runs in the owner's launch shell (the real 17.x binaries from
 * `brew install postgresql@17`) and locally, where this machine has none and the tools run inside the throwaway
 * Docker Postgres:
 *
 *   LAUNCH_PG_DUMP     default `pg_dump`     locally `docker exec -i -e PGUSER -e PGPASSWORD -e PGDATABASE
 *   LAUNCH_PG_RESTORE  default `pg_restore`             -e PGHOST=127.0.0.1 -e PGPORT=5432 rc-p13-dev-pg pg_dump`
 *   LAUNCH_PSQL        default `psql`        (P13-D1's name; the harness exports it in `p10db`)
 *
 * When only LAUNCH_PSQL is set and its last word is `psql`, the dump and restore commands are derived from it (same
 * prefix, last word replaced). Connections go to the tools as libpq variables (PGHOST, PGPORT, PGUSER, PGPASSWORD,
 * PGDATABASE, PGSSLMODE, PGCHANNELBINDING) in a minimal child environment: never on argv, never printed. Archives
 * stream through stdin/stdout, so a `docker exec -i` prefix needs no shared volume.
 *
 * Dump and restore files must live OUTSIDE the repository (production dumps hold PII; plan §11.4: the encrypted disk
 * image `~/replay-launch`). Every write to a database goes through the launch guard (lib/db-target.ts).
 *
 * CLI (dry run unless the write flag is given; every write to a non-loopback database also asks `apply? (yes)`):
 *
 *   tsx scripts/launch/lib/pg-tools.ts dump-full    --from old|transit --out <file>
 *   tsx scripts/launch/lib/pg-tools.ts dump-data    --from old|transit --out <file>     (excludes _prisma_migrations, matchmaking_queue data)
 *   tsx scripts/launch/lib/pg-tools.ts list         --in <file>
 *   tsx scripts/launch/lib/pg-tools.ts restore-data --to new  --in <file> --apply     (data-only, one transaction, exit on error)
 *   tsx scripts/launch/lib/pg-tools.ts restore-full --to transit --in <file> --apply  (transit: loopback only)
 *   tsx scripts/launch/lib/pg-tools.ts run-sql      --to transit --file launch/sql/transit-fixups.sql --apply (loopback only)
 *   tsx scripts/launch/lib/pg-tools.ts migrate      --to new|old|transit --upto baseline|all --apply
 *   tsx scripts/launch/lib/pg-tools.ts drift        --from old|transit   (columns, tables, indexes differing from the 17-migration schema)
 *
 * `--yes` answers the prompt only on loopback targets (the scripted local rehearsal); add `--i-am-in-the-window` for a
 * Neon host (stage B). Exit 0 done (or a dry run), 1 a failure, drift found, or a write whose prompt was not answered
 * `yes` (nothing written).
 */
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, createReadStream, createWriteStream, existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { LaunchGuardError } from "./guard";
import { BASELINE_MIGRATIONS, REPO_ROOT } from "./variant";
import { databaseOf, openDb, redactUrls, resolveTarget, rows, withDatabase, type DbRole, type DbTarget } from "./db-target";
import { askYes } from "./report";

type Env = Record<string, string | undefined>;

/** Data the window never copies (plan §6.4): Prisma's history (the target has its own 17 rows) and the live queue. */
export const EXCLUDED_TABLE_DATA = ["_prisma_migrations", "matchmaking_queue"] as const;

export const MIGRATIONS_DIR = path.join(REPO_ROOT, "packages/db/prisma/migrations");
export const SCHEMA_FILE = path.join(REPO_ROOT, "packages/db/prisma/schema.prisma");
const DB_PACKAGE = path.join(REPO_ROOT, "packages/db");

export class PgToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PgToolError";
  }
}

export interface PgTools {
  dump: string[];
  restore: string[];
  psql: string[];
}

function words(raw: string): string[] {
  return raw.trim().split(/\s+/).filter(Boolean);
}

/** The three commands (see the header). */
export function pgTools(env: Env = process.env): PgTools {
  const psql = words(env.LAUNCH_PSQL?.trim() || "psql");
  const derive = (tool: "pg_dump" | "pg_restore") => (psql.length > 1 && psql.at(-1) === "psql" ? [...psql.slice(0, -1), tool] : [tool]);
  return {
    dump: env.LAUNCH_PG_DUMP?.trim() ? words(env.LAUNCH_PG_DUMP) : derive("pg_dump"),
    restore: env.LAUNCH_PG_RESTORE?.trim() ? words(env.LAUNCH_PG_RESTORE) : derive("pg_restore"),
    psql,
  };
}

const PARAM_ENV: Record<string, string> = {
  sslmode: "PGSSLMODE",
  channel_binding: "PGCHANNELBINDING",
  connect_timeout: "PGCONNECT_TIMEOUT",
  application_name: "PGAPPNAME",
  options: "PGOPTIONS",
};
/** Prisma-only URL parameters libpq does not know. */
const IGNORED_PARAMS = new Set(["schema", "connection_limit", "pool_timeout", "pgbouncer", "statement_cache_size", "socket_timeout"]);

/** libpq variables for a URL (host overrides in the query are refused by the guard before this runs). */
export function pgEnvFromUrl(url: string): Record<string, string> {
  const u = new URL(url.trim());
  const out: Record<string, string> = {
    PGHOST: u.hostname.replace(/^\[|\]$/g, ""),
    PGPORT: u.port || "5432",
    PGDATABASE: databaseOf(url),
  };
  if (u.username) out.PGUSER = decodeURIComponent(u.username);
  if (u.password) out.PGPASSWORD = decodeURIComponent(u.password);
  for (const [k, v] of u.searchParams) {
    if (PARAM_ENV[k]) out[PARAM_ENV[k]!] = v;
    else if (!IGNORED_PARAMS.has(k)) throw new PgToolError(`unsupported connection parameter ${k} in the URL (value not printed)`);
  }
  out.PGAPPNAME ??= "replay-launch";
  return out;
}

const PASS_ENV = ["PATH", "HOME", "USER", "LANG", "LC_ALL", "TMPDIR", "DOCKER_HOST", "DOCKER_CONFIG", "DOCKER_CONTEXT"];

function childEnv(pgEnv: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const k of PASS_ENV) if (process.env[k]) env[k] = process.env[k]!;
  return Object.assign(env, pgEnv);
}

export interface ToolRun {
  status: number;
  /** stderr with URLs removed, last 40 lines. */
  stderr: string;
}

/** Runs one tool, optionally streaming a file into stdin and/or stdout into a file. */
export function runTool(cmd: readonly string[], args: readonly string[], pgEnv: Record<string, string>, io: { stdinFile?: string; stdoutFile?: string } = {}): Promise<ToolRun> {
  if (cmd.length === 0) throw new PgToolError("empty command");
  return new Promise((resolve, reject) => {
    const child = spawn(cmd[0]!, [...cmd.slice(1), ...args], {
      env: childEnv(pgEnv) as NodeJS.ProcessEnv,
      stdio: [io.stdinFile ? "pipe" : "ignore", io.stdoutFile ? "pipe" : "ignore", "pipe"],
    });
    let err = "";
    child.stderr!.on("data", (d: Buffer) => {
      err += d.toString("utf8");
      if (err.length > 200_000) err = err.slice(-100_000);
    });
    let out: ReturnType<typeof createWriteStream> | null = null;
    if (io.stdoutFile) {
      out = createWriteStream(io.stdoutFile, { mode: 0o600 });
      child.stdout!.pipe(out);
    }
    if (io.stdinFile) {
      // A tool may stop reading early (pg_restore --list exits after the TOC): EPIPE on its stdin is not a failure,
      // the child's exit status decides (P13-K defect D-K2).
      child.stdin!.on("error", (e: NodeJS.ErrnoException) => {
        if (e.code !== "EPIPE") reject(new PgToolError(`stdin of ${cmd[0]}: ${e.message}`));
      });
      createReadStream(io.stdinFile).on("error", (e) => reject(new PgToolError(`cannot read ${path.basename(io.stdinFile!)}: ${e.message}`))).pipe(child.stdin!);
    }
    child.on("error", (e) => reject(new PgToolError(`cannot run ${cmd[0]}: ${e.message}`)));
    child.on("close", (code) => {
      const finish = () =>
        resolve({ status: code ?? 1, stderr: redactUrls(err).split("\n").filter(Boolean).slice(-40).join("\n") });
      if (out) out.close(finish);
      else finish();
    });
  });
}

/** Refuses an archive path inside the repository (dumps hold PII and never enter git). */
export function assertOutsideRepo(file: string, root: string = REPO_ROOT): string {
  const abs = path.resolve(file);
  const rel = path.relative(root, abs);
  if (rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))) {
    throw new PgToolError(`refusing: ${path.basename(abs)} is inside the repository; dumps live outside it (plan §11.4)`);
  }
  return abs;
}

export function sha256File(file: string): string {
  return createHash("sha256").update(readFileSync(file)).digest("hex");
}

function check(run: ToolRun, what: string): void {
  if (run.status !== 0) throw new PgToolError(`${what} failed (exit ${run.status}):\n${run.stderr}`);
}

/** Full custom-format archive (schema + data), the archive copy of the window (plan §6.4 "Full dump"). */
export async function dumpFull(target: DbTarget, file: string, env: Env = process.env): Promise<{ bytes: number; sha256: string }> {
  const out = assertOutsideRepo(file);
  check(await runTool(pgTools(env).dump, ["-Fc", "--no-owner", "--no-privileges"], pgEnvFromUrl(target.url), { stdoutFile: out }), "pg_dump (full)");
  return { bytes: statSync(out).size, sha256: sha256File(out) };
}

/** Data-only archive without the excluded tables' data (plan §6.4 "Data-only dump"). */
export async function dumpDataOnly(target: DbTarget, file: string, env: Env = process.env): Promise<{ bytes: number; sha256: string }> {
  const out = assertOutsideRepo(file);
  const excl = EXCLUDED_TABLE_DATA.map((t) => `--exclude-table-data=${t}`);
  check(await runTool(pgTools(env).dump, ["-Fc", "--data-only", "--no-owner", "--no-privileges", ...excl], pgEnvFromUrl(target.url), { stdoutFile: out }), "pg_dump (data-only)");
  return { bytes: statSync(out).size, sha256: sha256File(out) };
}

/** `pg_restore --list` of an archive: entry counts (no row data). */
export async function archiveList(file: string, env: Env = process.env): Promise<{ entries: number; tableData: number; sequenceSets: number; tables: string[] }> {
  const tmp = mkdtempSync(path.join(tmpdir(), "rc-launch-list-"));
  const listFile = path.join(tmp, "list.txt");
  try {
    check(await runTool(pgTools(env).restore, ["--list"], {}, { stdinFile: path.resolve(file), stdoutFile: listFile }), "pg_restore --list");
    const lines = readFileSync(listFile, "utf8").split("\n").filter((l) => /^\d+;/.test(l));
    const tables = lines.filter((l) => / TABLE DATA public /.test(l)).map((l) => l.split(" TABLE DATA public ")[1]!.split(" ")[0]!);
    return { entries: lines.length, tableData: tables.length, sequenceSets: lines.filter((l) => / SEQUENCE SET /.test(l)).length, tables: tables.sort() };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Data-only restore into a target already at the right schema (plan §6.4 "Restore"). One transaction, stop at the first error. */
export async function restoreDataOnly(target: DbTarget, file: string, env: Env = process.env): Promise<void> {
  check(
    await runTool(pgTools(env).restore, ["--data-only", "--no-owner", "--no-privileges", "--single-transaction", "--exit-on-error", "-d", pgEnvFromUrl(target.url).PGDATABASE!], pgEnvFromUrl(target.url), { stdinFile: path.resolve(file) }),
    "pg_restore (data-only)",
  );
}

/** Schema + data restore into an EMPTY database (the transit copy of plan §8.4, a drill database). */
export async function restoreFull(target: DbTarget, file: string, env: Env = process.env): Promise<void> {
  check(
    await runTool(pgTools(env).restore, ["--no-owner", "--no-privileges", "--single-transaction", "--exit-on-error", "-d", pgEnvFromUrl(target.url).PGDATABASE!], pgEnvFromUrl(target.url), { stdinFile: path.resolve(file) }),
    "pg_restore (full)",
  );
}

/** Runs one SQL file through psql with ON_ERROR_STOP (the reviewed transit fix-ups). Returns psql's stdout. */
export function runSqlFile(target: DbTarget, file: string, env: Env = process.env): string {
  const cmd = pgTools(env).psql;
  const r = spawnSync(cmd[0]!, [...cmd.slice(1), "-X", "-A", "-F", "|", "-P", "footer=off", "-v", "ON_ERROR_STOP=1", "-f", "-"], {
    input: readFileSync(file, "utf8"),
    env: childEnv(pgEnvFromUrl(target.url)) as NodeJS.ProcessEnv,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (r.error) throw new PgToolError(`cannot run ${cmd[0]}: ${r.error.message}`);
  if (r.status !== 0) throw new PgToolError(`psql ${path.basename(file)} failed (exit ${r.status}):\n${redactUrls(r.stderr ?? "").split("\n").slice(-20).join("\n")}`);
  return r.stdout ?? "";
}

/**
 * A temporary Prisma schema directory holding only the 17 baseline folders (production's history): `migrate deploy`
 * against it brings an empty database to exactly the old site's schema, with the same `_prisma_migrations` rows
 * (names and checksums) production has. The caller removes the directory.
 */
export function baselineSchemaDir(migrationsDir: string = MIGRATIONS_DIR, schemaFile: string = SCHEMA_FILE): string {
  const dir = mkdtempSync(path.join(tmpdir(), "rc-launch-m17-"));
  mkdirSync(path.join(dir, "migrations"));
  cpSync(schemaFile, path.join(dir, "schema.prisma"));
  const lock = path.join(migrationsDir, "migration_lock.toml");
  if (existsSync(lock)) cpSync(lock, path.join(dir, "migrations/migration_lock.toml"));
  for (const m of BASELINE_MIGRATIONS) {
    const src = path.join(migrationsDir, m);
    if (!existsSync(path.join(src, "migration.sql"))) throw new PgToolError(`baseline migration ${m} is missing`);
    cpSync(src, path.join(dir, "migrations", m), { recursive: true });
  }
  return dir;
}

/**
 * `prisma migrate deploy` on the target: `baseline` = the 17 folders only (a new production branch, the synthetic old
 * database, the transit check), `all` = every folder in the tree (the window's step 7). Never `migrate dev`, never
 * `db push` (CLAUDE.md). Returns the last lines of Prisma's output, URLs removed.
 */
export function migrateDeploy(target: DbTarget, upto: "baseline" | "all"): string {
  const tmp = upto === "baseline" ? baselineSchemaDir() : null;
  try {
    const schema = tmp ? path.join(tmp, "schema.prisma") : SCHEMA_FILE;
    const env: Record<string, string> = {};
    for (const k of PASS_ENV) if (process.env[k]) env[k] = process.env[k]!;
    env.DATABASE_URL = target.url;
    env.DIRECT_URL = target.url;
    const r = spawnSync("pnpm", ["exec", "prisma", "migrate", "deploy", "--schema", schema], { cwd: DB_PACKAGE, env: env as NodeJS.ProcessEnv, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
    const text = redactUrls(`${r.stdout ?? ""}\n${r.stderr ?? ""}`);
    if (r.status !== 0) throw new PgToolError(`prisma migrate deploy (${upto}) failed:\n${text.split("\n").filter(Boolean).slice(-25).join("\n")}`);
    return text.split("\n").filter(Boolean).slice(-3).join("\n");
  } finally {
    if (tmp) rmSync(tmp, { recursive: true, force: true });
  }
}

export interface DriftReport {
  /** `table.column` present in the database but not in the 17-migration schema. */
  extraColumns: string[];
  missingColumns: string[];
  extraTables: string[];
  missingTables: string[];
  /** Index names present but not created by the 17 migrations. */
  extraIndexes: string[];
}

type RawDb = Parameters<typeof rows>[0];

async function catalog(db: RawDb): Promise<{ columns: Set<string>; tables: Set<string>; indexes: Set<string> }> {
  const cols = await rows<{ c: string }>(
    db,
    `SELECT c.relname || '.' || a.attname AS c FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped`,
  );
  const tabs = await rows<{ t: string }>(db, `SELECT tablename AS t FROM pg_tables WHERE schemaname = 'public'`);
  const idx = await rows<{ i: string }>(db, `SELECT indexname AS i FROM pg_indexes WHERE schemaname = 'public'`);
  return { columns: new Set(cols.map((r) => r.c)), tables: new Set(tabs.map((r) => r.t)), indexes: new Set(idx.map((r) => r.i)) };
}

/** Pure: the drift between a database's catalogue and the reference catalogue (both from `catalog`). */
export function driftBetween(
  actual: { columns: Set<string>; tables: Set<string>; indexes: Set<string> },
  reference: { columns: Set<string>; tables: Set<string>; indexes: Set<string> },
): DriftReport {
  const minus = (a: Set<string>, b: Set<string>) => [...a].filter((x) => !b.has(x)).sort();
  return {
    extraColumns: minus(actual.columns, reference.columns).filter((c) => reference.tables.has(c.split(".")[0]!)),
    missingColumns: minus(reference.columns, actual.columns).filter((c) => actual.tables.has(c.split(".")[0]!)),
    extraTables: minus(actual.tables, reference.tables),
    missingTables: minus(reference.tables, actual.tables),
    extraIndexes: minus(actual.indexes, reference.indexes),
  };
}

export function hasDrift(d: DriftReport): boolean {
  return d.extraColumns.length + d.missingColumns.length + d.extraTables.length + d.missingTables.length + d.extraIndexes.length > 0;
}

/**
 * The local drift check (plan §6.4 "Drift check" without `prisma migrate diff`, which needs a shadow URL): builds a
 * scratch reference database at the 17 migrations on the SAME local server as `scratchBase` (loopback only), compares
 * catalogues, drops the scratch database. Read-only on `target`.
 */
export async function driftAgainstBaseline(target: DbTarget, scratchBase: DbTarget): Promise<DriftReport> {
  if (scratchBase.guard.kind !== "loopback") throw new LaunchGuardError("refusing: the drift reference database must be loopback");
  const name = `rc_launch_ref17_${process.pid}`;
  // CREATE / DROP DATABASE run from the server's maintenance database, so the scratch role's own database need not exist.
  const admin = openDb({ url: withDatabase(scratchBase.url, "postgres") });
  const refUrl = withDatabase(scratchBase.url, name);
  try {
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin.$executeRawUnsafe(`CREATE DATABASE ${name}`);
    const ref: DbTarget = { ...scratchBase, url: refUrl, label: `${scratchBase.guard.host}/${name}` };
    migrateDeploy(ref, "baseline");
    const a = openDb(target);
    const r = openDb(ref);
    try {
      return driftBetween(await catalog(a), await catalog(r));
    } finally {
      await a.$disconnect();
      await r.$disconnect();
    }
  } finally {
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch(() => undefined);
    await admin.$disconnect();
  }
}

// ── CLI ────────────────────────────────────────────────────────────────────────────────────────────────────────────

interface Cli {
  cmd: string;
  values: Map<string, string>;
  flags: Set<string>;
}

function parseCli(argv: readonly string[]): Cli {
  const [cmd, ...rest] = argv;
  if (!cmd) throw new PgToolError("usage: pg-tools.ts <dump-full|dump-data|list|restore-data|restore-full|run-sql|migrate|drift> …");
  const values = new Map<string, string>();
  const flags = new Set<string>();
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (["--apply", "--yes", "--i-am-in-the-window"].includes(a)) flags.add(a);
    else if (["--from", "--to", "--out", "--in", "--file", "--upto", "--scratch"].includes(a)) {
      const v = rest[++i];
      if (v === undefined) throw new PgToolError(`${a} needs a value`);
      values.set(a, v);
    } else throw new PgToolError(`unknown argument ${a}`);
  }
  return { cmd, values, flags };
}

function roleOf(v: string | undefined, allowed: readonly DbRole[]): DbRole {
  if (!v || !(allowed as readonly string[]).includes(v)) throw new PgToolError(`expected one of ${allowed.join("|")}`);
  return v as DbRole;
}

/**
 * "apply" = write; "dry" = no --apply (exit 0, nothing to do); "declined" = --apply but the prompt was not answered `yes`
 * (or there is no terminal): the caller exits 1 so a runbook step or a script checking `$?` stops (P13-K defect D-K1).
 */
async function confirmWrite(cli: Cli, target: DbTarget, what: string, log: (s: string) => void): Promise<"apply" | "dry" | "declined"> {
  log(`target   ${target.label} (${target.guard.kind})`);
  if (!cli.flags.has("--apply")) {
    log(`dry run: would ${what}; pass --apply to run it`);
    return "dry";
  }
  if (cli.flags.has("--yes")) {
    if (target.guard.kind !== "loopback") throw new LaunchGuardError("refusing: --yes is for loopback rehearsals only; answer the prompt");
    return "apply";
  }
  if (await askYes(`${what} on ${target.label}. apply? (yes) `)) return "apply";
  log(`declined: nothing written (${what})`);
  return "declined";
}

/** Exit code for a confirmation that did not end in a write: 0 for a dry run, 1 for a declined write. */
const notApplied = (c: "dry" | "declined"): number => (c === "dry" ? 0 : 1);

export async function main(argv: readonly string[], log: (s: string) => void = (s) => console.log(s)): Promise<number> {
  const cli = parseCli(argv);
  const file = (k: "--out" | "--in" | "--file") => {
    const v = cli.values.get(k);
    if (!v) throw new PgToolError(`${k} is required`);
    return v;
  };
  switch (cli.cmd) {
    case "dump-full":
    case "dump-data": {
      const from = resolveTarget(roleOf(cli.values.get("--from"), ["old", "transit"]));
      const t0 = Date.now();
      const r = cli.cmd === "dump-full" ? await dumpFull(from, file("--out")) : await dumpDataOnly(from, file("--out"));
      log(`${cli.cmd}: ${from.label} → ${path.basename(file("--out"))} ${r.bytes} bytes sha256 ${r.sha256} (${Date.now() - t0} ms)`);
      return 0;
    }
    case "list": {
      const r = await archiveList(file("--in"));
      log(`list: ${r.entries} entries, ${r.tableData} TABLE DATA, ${r.sequenceSets} SEQUENCE SET`);
      return 0;
    }
    case "restore-data": {
      const to = resolveTarget(roleOf(cli.values.get("--to"), ["new", "drill"]));
      const c = await confirmWrite(cli, to, `data-only restore of ${path.basename(file("--in"))}`, log);
      if (c !== "apply") return notApplied(c);
      const t0 = Date.now();
      await restoreDataOnly(to, file("--in"));
      log(`restore-data: done (${Date.now() - t0} ms)`);
      return 0;
    }
    case "restore-full": {
      const to = resolveTarget(roleOf(cli.values.get("--to"), ["transit", "drill"]), { loopbackOnly: cli.values.get("--to") === "transit" });
      const c = await confirmWrite(cli, to, `full restore of ${path.basename(file("--in"))} into an empty database`, log);
      if (c !== "apply") return notApplied(c);
      const t0 = Date.now();
      await restoreFull(to, file("--in"));
      log(`restore-full: done (${Date.now() - t0} ms)`);
      return 0;
    }
    case "run-sql": {
      const to = resolveTarget(roleOf(cli.values.get("--to"), ["transit"]), { loopbackOnly: true });
      const c = await confirmWrite(cli, to, `psql -f ${path.basename(file("--file"))}`, log);
      if (c !== "apply") return notApplied(c);
      const out = runSqlFile(to, path.resolve(REPO_ROOT, file("--file")));
      for (const l of out.split("\n").filter((x) => /\|/.test(x)).slice(0, 40)) log(`  ${l}`);
      return 0;
    }
    case "migrate": {
      const role = roleOf(cli.values.get("--to"), ["new", "old", "transit", "drill"]);
      const upto = cli.values.get("--upto");
      if (upto !== "baseline" && upto !== "all") throw new PgToolError("--upto must be baseline or all");
      const to = resolveTarget(role, { loopbackOnly: role === "old" || role === "transit" });
      const c = await confirmWrite(cli, to, `prisma migrate deploy (${upto})`, log);
      if (c !== "apply") return notApplied(c);
      const t0 = Date.now();
      log(migrateDeploy(to, upto));
      log(`migrate: done (${Date.now() - t0} ms)`);
      return 0;
    }
    case "drift": {
      const from = resolveTarget(roleOf(cli.values.get("--from"), ["old", "transit"]));
      const scratch = resolveTarget(roleOf(cli.values.get("--scratch") ?? "transit", ["transit", "new", "old", "drill"]), { loopbackOnly: true });
      const d = await driftAgainstBaseline(from, scratch);
      log(`drift: ${hasDrift(d) ? "DRIFT" : "none"}`);
      for (const [k, v] of Object.entries(d)) if (v.length) log(`  ${k}: ${v.join(", ")}`);
      return hasDrift(d) ? 1 : 0;
    }
    default:
      throw new PgToolError(`unknown command ${cli.cmd}`);
  }
}

/** Writes a small text file outside the repository (the drift report, a manifest). */
export function writeOutside(file: string, text: string): void {
  writeFileSync(assertOutsideRepo(file), text, { mode: 0o600 });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err: unknown) => {
      console.error(`pg-tools failed: ${redactUrls(err instanceof Error ? `${err.name}: ${err.message}` : String(err))}`);
      process.exit(1);
    },
  );
}

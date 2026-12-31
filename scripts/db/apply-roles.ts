/**
 * Runs the ordered production role set (packages/db/sql/production/order.json; phase-13 plan §6.3; P13-D1) against
 * ONE database, through psql, behind the launch host guard (apps/web/scripts/launch/lib/guard.ts).
 *
 *   pnpm tsx scripts/db/apply-roles.ts --url-env PROD_DIRECT_URL --stage t-3d            # dry run: prints the plan
 *   pnpm tsx scripts/db/apply-roles.ts --url-env PROD_DIRECT_URL --stage t-3d --apply    # executes
 *   pnpm tsx scripts/db/apply-roles.ts --url-env PROD_DIRECT_URL --stage post-migrate --apply   (after migrate deploy)
 *   pnpm tsx scripts/db/apply-roles.ts --url-env OLD_DIRECT_URL --read launch/sql/old-db-probe.sql --out <file outside the repo>
 *   pnpm tsx scripts/db/apply-roles.ts --url-env PROD_DIRECT_URL --read launch/sql/target-check.sql
 *
 * Options: --stage t-3d|post-migrate|all (required with --apply), --apply, --url-env <NAME> (default PROD_DIRECT_URL;
 * the URL is read from that environment variable, never from the command line, and never printed), --psql "<command>"
 * (default $LAUNCH_PSQL, else `psql`; split on spaces), --i-am-in-the-window (the guard's consent for a Neon host,
 * stage B only), --read <launch/sql file> (read-only mode, see below), --out <file> (read mode only; must be outside
 * the repository).
 *
 * Safety:
 *   - the guard runs before anything else: loopback, or a host listed in LAUNCH_ALLOWED_HOSTS / BACKFILL_ALLOWED_HOSTS;
 *     a *.neon.tech host also needs --i-am-in-the-window;
 *   - the connection reaches psql as PGHOST/PGPORT/PGUSER/PGPASSWORD/PGDATABASE (+ PGSSLMODE, PGCHANNELBINDING,
 *     PGCONNECT_TIMEOUT) in a minimal child environment; role passwords (order.json `vars`, read from APP_PASSWORD,
 *     RT_PASSWORD, WK_PASSWORD, BK_PASSWORD) reach psql as `\set` lines on stdin. Nothing secret is on argv or printed;
 *   - every role file ends in a `check_name | ok` self-check: a step that prints an `f`, prints no check at all, or
 *     exits non-zero stops the run (exit 1). The one exception is a check order.json lists under the step's
 *     `rerunWaivers` (an older file's check that later phase files turn false on a re-run): printed as WAIVED;
 *   - a file of a later phase (order.json `laterPhase`, e.g. P12) is skipped while it is missing unless the selected
 *     launch variant is `full`; any other missing file stops the run;
 *   - read mode accepts only launch/sql/old-db-probe.sql and launch/sql/target-check.sql and forces a read-only session.
 *
 * Locally (stage A) psql is not installed: the harness passes the container's psql, e.g.
 *   LAUNCH_PSQL="docker exec -i -e PGUSER -e PGPASSWORD -e PGDATABASE -e PGHOST=127.0.0.1 -e PGPORT=5432 rc-p13-dev-pg psql"
 *
 * Exit 0 = ok (or dry run), 1 = refused or failed, 2 = usage.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  LaunchGuardError,
  WINDOW_CONSENT_FLAG,
  assertDbTargetAllowed,
  describeDbTarget,
  type GuardResult,
} from "../../apps/web/scripts/launch/lib/guard";
import { VariantError, selectedVariantId, type VariantId } from "../../apps/web/scripts/launch/lib/variant";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
export const ORDER_FILE = "packages/db/sql/production/order.json";
export const STAGES = ["t-3d", "post-migrate"] as const;
export type Stage = (typeof STAGES)[number];
export const READ_FILES = ["launch/sql/old-db-probe.sql", "launch/sql/target-check.sql"] as const;

export interface OrderStep {
  id: string;
  stage: Stage;
  file: string;
  vars?: Record<string, string>;
  laterPhase?: string;
  /** Self-check name → why a re-run may print f for it (later phase files widen the grant); reported, never silent. */
  rerunWaivers?: Record<string, string>;
}
export interface OrderManifest {
  stages: Record<Stage, string>;
  steps: OrderStep[];
}

export class ApplyRolesError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ApplyRolesError";
  }
}

const STEP_KEYS = new Set(["id", "stage", "file", "vars", "laterPhase", "rerunWaivers"]);

/** Parses and validates order.json (shape, unique ids and files, psql/env variable names). */
export function parseOrder(raw: unknown): OrderManifest {
  const fail = (m: string): never => {
    throw new ApplyRolesError(`${ORDER_FILE}: ${m}`);
  };
  if (!raw || typeof raw !== "object") fail("not an object");
  const o = raw as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!["$comment", "stages", "steps"].includes(k)) fail(`unknown key ${k}`);
  const stages = o.stages as Record<string, unknown> | undefined;
  if (!stages || typeof stages !== "object") fail("stages missing");
  for (const s of STAGES) if (typeof stages![s] !== "string") fail(`stages.${s} must describe the stage`);
  if (!Array.isArray(o.steps) || o.steps.length === 0) fail("steps must be a non-empty array");
  const ids = new Set<string>();
  const files = new Set<string>();
  const steps = (o.steps as unknown[]).map((s, i): OrderStep => {
    if (!s || typeof s !== "object") fail(`steps[${i}] is not an object`);
    const st = s as Record<string, unknown>;
    for (const k of Object.keys(st)) if (!STEP_KEYS.has(k)) fail(`steps[${i}]: unknown key ${k}`);
    if (typeof st.id !== "string" || !/^[a-z0-9._-]+$/.test(st.id)) fail(`steps[${i}].id invalid`);
    if (!STAGES.includes(st.stage as Stage)) fail(`steps[${i}].stage must be one of ${STAGES.join(", ")}`);
    if (typeof st.file !== "string" || !/^[a-zA-Z0-9_./-]+\.sql$/.test(st.file) || st.file.includes("..")) fail(`steps[${i}].file invalid`);
    if (ids.has(st.id as string)) fail(`duplicate step id ${st.id}`);
    if (files.has(st.file as string)) fail(`duplicate file ${st.file}`);
    ids.add(st.id as string);
    files.add(st.file as string);
    if (st.vars !== undefined) {
      if (!st.vars || typeof st.vars !== "object") fail(`steps[${i}].vars must be an object`);
      for (const [k, v] of Object.entries(st.vars as Record<string, unknown>)) {
        if (!/^[a-z][a-z0-9_]*$/.test(k) || typeof v !== "string" || !/^[A-Z][A-Z0-9_]*$/.test(v)) fail(`steps[${i}].vars ${k} invalid`);
      }
    }
    if (st.laterPhase !== undefined && (typeof st.laterPhase !== "string" || !/^P\d+$/.test(st.laterPhase))) fail(`steps[${i}].laterPhase invalid`);
    if (st.rerunWaivers !== undefined) {
      if (!st.rerunWaivers || typeof st.rerunWaivers !== "object") fail(`steps[${i}].rerunWaivers must be an object`);
      for (const [k, v] of Object.entries(st.rerunWaivers as Record<string, unknown>)) {
        if (k.trim() === "" || typeof v !== "string" || v.length < 40) fail(`steps[${i}].rerunWaivers "${k}" needs a reason`);
      }
    }
    return {
      id: st.id as string,
      stage: st.stage as Stage,
      file: st.file as string,
      ...(st.vars ? { vars: st.vars as Record<string, string> } : {}),
      ...(st.laterPhase ? { laterPhase: st.laterPhase as string } : {}),
      ...(st.rerunWaivers ? { rerunWaivers: st.rerunWaivers as Record<string, string> } : {}),
    };
  });
  // Stages run in order: every t-3d step before every post-migrate step.
  const firstPost = steps.findIndex((s) => s.stage === "post-migrate");
  if (firstPost >= 0 && steps.slice(firstPost).some((s) => s.stage === "t-3d")) fail("a t-3d step comes after a post-migrate step");
  return { stages: stages as Record<Stage, string>, steps };
}

export function loadOrder(root: string = ROOT): OrderManifest {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path.join(root, ORDER_FILE), "utf8"));
  } catch (err) {
    throw new ApplyRolesError(`${ORDER_FILE}: cannot read or parse (${err instanceof Error ? err.message : String(err)})`);
  }
  return parseOrder(raw);
}

export type PlanStatus = "run" | "skip-later-phase" | "missing";
export interface PlannedStep {
  step: OrderStep;
  status: PlanStatus;
  sha256?: string;
  /** psql variable → whether its environment variable is set (values never leave this module). */
  vars: { name: string; env: string; set: boolean }[];
}

export function planSteps(
  order: OrderManifest,
  opts: { stage: Stage | "all"; root?: string; variant: VariantId; env?: Record<string, string | undefined> },
): PlannedStep[] {
  const root = opts.root ?? ROOT;
  const env = opts.env ?? process.env;
  return order.steps
    .filter((s) => opts.stage === "all" || s.stage === opts.stage)
    .map((step) => {
      const vars = Object.entries(step.vars ?? {}).map(([name, e]) => ({ name, env: e, set: Boolean(env[e]) }));
      const abs = path.join(root, step.file);
      if (!existsSync(abs)) {
        const status: PlanStatus = step.laterPhase && opts.variant !== "full" ? "skip-later-phase" : "missing";
        return { step, status, vars };
      }
      const sha256 = createHash("sha256").update(readFileSync(abs)).digest("hex").slice(0, 12);
      return { step, status: "run" as const, sha256, vars };
    });
}

/** A psql `\set` value: single-quoted, quotes doubled, backslashes escaped; control characters refused. */
export function psqlQuote(value: string): string {
  // eslint-disable-next-line no-control-regex -- refusing control characters is the point of this check
  if (/[\u0000-\u001f\u007f]/.test(value)) throw new ApplyRolesError("a psql variable value contains a control character (refused)");
  return `'${value.replace(/\\/g, "\\\\").replace(/'/g, "''")}'`;
}

/** The `\set` preamble for one step (values from the environment; unset variables are simply not set). */
export function preambleFor(step: OrderStep, env: Record<string, string | undefined> = process.env): string {
  return Object.entries(step.vars ?? {})
    .filter(([, e]) => Boolean(env[e]))
    .map(([name, e]) => `\\set ${name} ${psqlQuote(env[e]!)}\n`)
    .join("");
}

const IGNORED_URL_PARAMS = new Set(["pgbouncer", "connection_limit", "pool_timeout", "schema", "socket_timeout", "statement_cache_size", "max_idle_connection_lifetime"]);
const PARAM_ENV: Record<string, string> = {
  sslmode: "PGSSLMODE",
  channel_binding: "PGCHANNELBINDING",
  connect_timeout: "PGCONNECT_TIMEOUT",
  application_name: "PGAPPNAME",
};

/** libpq environment for a Postgres URL (the URL itself is never passed to the child). */
export function pgEnvFromUrl(url: string): Record<string, string> {
  const u = new URL(url.trim());
  const out: Record<string, string> = {
    PGHOST: u.hostname.replace(/^\[|\]$/g, ""),
    PGPORT: u.port || "5432",
    PGDATABASE: decodeURIComponent(u.pathname.replace(/^\//, "")) || "postgres",
  };
  if (u.username) out.PGUSER = decodeURIComponent(u.username);
  if (u.password) out.PGPASSWORD = decodeURIComponent(u.password);
  for (const [k, v] of u.searchParams) {
    if (PARAM_ENV[k]) out[PARAM_ENV[k]!] = v;
    else if (!IGNORED_URL_PARAMS.has(k)) throw new ApplyRolesError(`unsupported connection parameter ${k} in the URL (value not printed)`);
  }
  out.PGAPPNAME ??= "replay-apply-roles";
  return out;
}

const PASS_ENV = ["PATH", "HOME", "USER", "LANG", "LC_ALL", "TMPDIR", "DOCKER_HOST", "DOCKER_CONFIG", "DOCKER_CONTEXT"];

export interface PsqlRun {
  status: number;
  stdout: string;
  stderr: string;
}

/** Runs psql (`cmd`) with `sql` on stdin, unaligned output, in a minimal environment holding only the libpq values. */
export function runPsql(cmd: readonly string[], sql: string, pgEnv: Record<string, string>, opts: { stopOnError?: boolean } = {}): PsqlRun {
  if (cmd.length === 0) throw new ApplyRolesError("empty psql command");
  const env: Record<string, string> = {};
  for (const k of PASS_ENV) if (process.env[k]) env[k] = process.env[k]!;
  Object.assign(env, pgEnv);
  const args = [...cmd.slice(1), "-X", "-A", "-F", "|", "-P", "footer=off", "-v", `ON_ERROR_STOP=${opts.stopOnError === false ? 0 : 1}`, "-f", "-"];
  const r = spawnSync(cmd[0]!, args, { input: sql, env, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (r.error) throw new ApplyRolesError(`cannot run ${cmd[0]}: ${r.error.message}`);
  return { status: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

export interface SelfChecks {
  passed: string[];
  failed: string[];
}

/** `check_name|t` / `check_name|f` rows of a step's output. */
export function parseSelfChecks(stdout: string): SelfChecks {
  const passed: string[] = [];
  const failed: string[] = [];
  for (const line of stdout.split("\n")) {
    const m = /^(.+)\|([tf])$/.exec(line.trim());
    if (!m) continue;
    (m[2] === "t" ? passed : failed).push(m[1]!);
  }
  return { passed, failed };
}

/** Strips anything URL-like from psql's stderr before it is printed. */
export function redact(text: string): string {
  return text.replace(/postgres(ql)?:\/\/\S+/gi, "<db-url>");
}

export function psqlCommand(flag: string | undefined, env: Record<string, string | undefined> = process.env): string[] {
  const raw = (flag ?? env.LAUNCH_PSQL ?? "psql").trim();
  return raw.split(/\s+/).filter(Boolean);
}

interface Args {
  apply: boolean;
  stage?: Stage | "all";
  urlEnv: string;
  psql?: string;
  read?: string;
  out?: string;
}

export function parseArgs(argv: readonly string[]): Args {
  const a: Args = { apply: false, urlEnv: "PROD_DIRECT_URL" };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]!;
    const val = () => {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new ApplyRolesError(`${k} needs a value`);
      return v;
    };
    if (k === "--apply") a.apply = true;
    else if (k === WINDOW_CONSENT_FLAG) continue;
    else if (k === "--stage") {
      const s = val();
      if (s !== "all" && !STAGES.includes(s as Stage)) throw new ApplyRolesError(`--stage must be t-3d, post-migrate or all`);
      a.stage = s as Stage | "all";
    } else if (k === "--url-env") {
      a.urlEnv = val();
      if (!/^[A-Z][A-Z0-9_]*$/.test(a.urlEnv)) throw new ApplyRolesError("--url-env takes an environment variable NAME");
    } else if (k === "--psql") a.psql = val();
    else if (k === "--read") a.read = val();
    else if (k === "--out") a.out = val();
    else throw new ApplyRolesError(`unknown argument ${k}`);
  }
  if (a.read && (a.apply || a.stage)) throw new ApplyRolesError("--read cannot be combined with --apply or --stage");
  if (a.out && !a.read) throw new ApplyRolesError("--out is only for --read");
  if (a.apply && !a.stage) throw new ApplyRolesError("--apply needs an explicit --stage t-3d|post-migrate|all");
  return a;
}

function guardTarget(urlEnv: string, argv: readonly string[]): { url: string; guard: GuardResult } {
  const url = process.env[urlEnv];
  const guard = assertDbTargetAllowed(url, { label: urlEnv, argv });
  return { url: url!, guard };
}

/** Read mode: one of the two launch SQL files, read-only session. Returns the exit code. */
function runRead(a: Args, argv: readonly string[], log: (s: string) => void): number {
  const rel = path.normalize(a.read!).replace(/\\/g, "/");
  if (!(READ_FILES as readonly string[]).includes(rel)) {
    throw new ApplyRolesError(`--read accepts only ${READ_FILES.join(", ")}`);
  }
  if (a.out) {
    const outAbs = path.resolve(a.out);
    if (outAbs === ROOT || outAbs.startsWith(ROOT + path.sep)) throw new ApplyRolesError("--out must be outside the repository (probe output never lands in git)");
  }
  const { url, guard } = guardTarget(a.urlEnv, argv);
  log(`apply-roles --read ${rel}: target ${describeDbTarget(url, a.urlEnv)} (${guard.kind})`);
  const sql = "SET default_transaction_read_only = on;\n" + readFileSync(path.join(ROOT, rel), "utf8");
  const probe = rel.endsWith("old-db-probe.sql");
  const r = runPsql(psqlCommand(a.psql), sql, pgEnvFromUrl(url), { stopOnError: !probe });
  if (a.out) writeFileSync(path.resolve(a.out), r.stdout);
  else process.stdout.write(r.stdout);
  const errors = r.stderr.split("\n").filter((l) => /ERROR:/.test(l));
  if (errors.length) log(`psql reported ${errors.length} error(s):\n${redact(errors.slice(0, 20).join("\n"))}`);
  if (probe) {
    if (r.status !== 0 || errors.length > 0) {
      log(`probe finished with ${errors.length} error(s) (exit ${r.status}): a missing table or column is drift (plan §8.4)`);
      return 1;
    }
    log(`probe ok${a.out ? `: written to ${path.resolve(a.out)}` : ""}`);
    return 0;
  }
  const verdict = parseSelfChecks(r.stdout);
  const ok = r.status === 0 && verdict.failed.length === 0 && verdict.passed.includes("target_ok");
  log(ok ? "target check: ok" : `target check FAILED (${verdict.failed.join(", ") || "no verdict"}): stop and ask the owner`);
  return ok ? 0 : 1;
}

export async function main(argv: readonly string[], log: (s: string) => void = (s) => console.log(s)): Promise<number> {
  let a: Args;
  try {
    a = parseArgs(argv);
  } catch (err) {
    log(`apply-roles: ${err instanceof Error ? err.message : String(err)}`);
    return 2;
  }
  try {
    if (a.read) return runRead(a, argv, log);
    const order = loadOrder();
    const variant = selectedVariantId();
    const stage = a.stage ?? "all";
    const target = process.env[a.urlEnv] ? guardTarget(a.urlEnv, argv) : undefined;
    if (a.apply && !target) throw new ApplyRolesError(`${a.urlEnv} is not set`);
    const plan = planSteps(order, { stage, variant });
    log(`apply-roles: ${a.apply ? "APPLY" : "DRY RUN (nothing is executed)"} · stage ${stage} · launch variant ${variant}`);
    log(`target: ${target ? `${describeDbTarget(target.url, a.urlEnv)} (${target.guard.kind}${target.guard.via ? ` via ${target.guard.via}` : ""})` : `(${a.urlEnv} not set)`}`);
    plan.forEach((p, i) => {
      const vars = p.vars.length ? ` vars: ${p.vars.map((v) => `${v.name}<-${v.env}(${v.set ? "set" : "unset"})`).join(", ")}` : "";
      const what = p.status === "run" ? `sha256:${p.sha256}` : p.status === "skip-later-phase" ? `SKIP (${p.step.laterPhase} file not in this tree; variant ${variant})` : "MISSING";
      log(`  ${String(i + 1).padStart(2)}. [${p.step.stage}] ${p.step.id.padEnd(20)} ${p.step.file}  ${what}${vars}`);
    });
    const missing = plan.filter((p) => p.status === "missing");
    if (missing.length) throw new ApplyRolesError(`missing file(s): ${missing.map((m) => m.step.file).join(", ")}`);
    if (!a.apply) {
      log("dry run: re-run with --apply to execute (as the branch owner, direct host)");
      return 0;
    }
    const cmd = psqlCommand(a.psql);
    const pgEnv = pgEnvFromUrl(target!.url);
    for (const p of plan) {
      if (p.status !== "run") {
        log(`skip ${p.step.id}`);
        continue;
      }
      const sql = preambleFor(p.step) + readFileSync(path.join(ROOT, p.step.file), "utf8");
      const r = runPsql(cmd, sql, pgEnv);
      const checks = parseSelfChecks(r.stdout);
      if (r.status !== 0) {
        log(`FAILED ${p.step.id} (psql exit ${r.status}):\n${redact(r.stderr.trim())}`);
        return 1;
      }
      const waived = checks.failed.filter((c) => p.step.rerunWaivers?.[c] !== undefined);
      const failed = checks.failed.filter((c) => p.step.rerunWaivers?.[c] === undefined);
      if (failed.length > 0) {
        log(`FAILED ${p.step.id}: self-check(s) false: ${failed.join("; ")}`);
        return 1;
      }
      for (const c of waived) log(`WAIVED ${p.step.id}: "${c}" is f (re-run waiver in order.json; check-grants.ts asserts the final state)`);
      if (checks.passed.length === 0) {
        log(`FAILED ${p.step.id}: printed no self-check (does the role exist?):\n${redact(r.stdout.trim())}`);
        return 1;
      }
      log(`ok ${p.step.id}: ${checks.passed.length} self-check(s) t`);
    }
    log(stage === "t-3d" ? "t-3d set applied" : "role set applied; next: pnpm tsx scripts/db/check-grants.ts against the same URL");
    return 0;
  } catch (err) {
    if (err instanceof LaunchGuardError || err instanceof ApplyRolesError || err instanceof VariantError) {
      log(`apply-roles: ${err.message}`);
      return 1;
    }
    throw err;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (err) => {
      console.error(redact(err instanceof Error ? (err.stack ?? err.message) : String(err)));
      process.exit(1);
    },
  );
}

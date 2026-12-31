/**
 * The preflight context (phase-13 plan §8.1; P13-D3): the tree, the env, the owner's inputs and ticks, and the ONLY
 * ways a check may reach outside the process — each one guarded:
 *
 *   http(url)        live HTTP read: refused (→ needs-owner) unless LAUNCH_LIVE_READS=1 and the URL's host is listed in
 *                    LAUNCH_ALLOWED_HOSTS (assertLiveReadsAllowed of the launch guard); with `fakeBase` (tests and the
 *                    harness: a LOOPBACK fake such as scripts/ops/lib/fake-api.ts) the request goes to
 *                    `<fakeBase>/<host><path>` instead, after the same allow-list check on the real host
 *   sql(urlEnv, …)   a read-only psql session on the database named by an env variable: refused unless live reads are
 *                    on and the launch guard admits the host (loopback, or listed; Neon also needs --i-am-in-the-window)
 *   exec(cmd, args)  a local tool (gitleaks, pnpm, node) with a minimal environment
 *   opsMain(file)    an in-process `main(argv, env, io)` of a scripts/ops tool (I's and H's `--check`/`get` modes)
 *
 * No secret value is ever printed: tokens are read from the env into request headers only; database URLs reach psql as
 * PG* variables (scripts/db/apply-roles.ts helpers).
 */
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { LaunchGuardError, assertDbTargetAllowed, assertLiveReadsAllowed, isLoopbackHost } from "../guard";
import { REPO_ROOT } from "../variant";
import { pgEnvFromUrl, psqlCommand, redactUrls as redact, runPsql } from "./psql";
import { owner, type Part, type TickSpec } from "./types";

export type Env = Readonly<Record<string, string | undefined>>;

export const TICKS_FILE = "launch/preflight-ticks.local.json";
/** A tick older than this is stale (re-confirm it before the next run). */
export const TICK_MAX_AGE_DAYS = 30;
export const HTTP_TIMEOUT_MS = 10_000;

const TickEntry = z.strictObject({
  by: z.string().min(1).max(80),
  at: z.string().regex(/^\d{4}-\d{2}-\d{2}(T[\d:.]+Z)?$/),
  note: z.string().max(500).optional(),
});
export const TicksFile = z.strictObject({
  $comment: z.string().optional(),
  ticks: z.record(z.string().regex(/^P\d{1,2}\.[a-z0-9-]+$/), TickEntry),
});
export type TicksFile = z.infer<typeof TicksFile>;

export interface PreflightInputs {
  /** Names-only export of the Vercel production env (`vercel env ls`, `cut -d= -f1`, or the API's JSON). */
  vercelNames?: string;
  /** The same for the `launch` Preview (preview-launch environment). */
  previewNames?: string;
  /** Names of the rendered OCI env files (`cut -d= -f1 .env.socket`), or the files themselves on the owner's laptop. */
  socketEnv?: string;
  workerEnv?: string;
  /** P22: the git rev of the previous production release (the enum two-release gate runs from it). */
  enumSince?: string;
  /** P0: the planned launch day (RDAP expiry must be ≥ this + 730 d, D21). */
  launchDate: Date;
  /** P7: media keys to HEAD (default: the puzzle manifest and four shards). */
  mediaSamples?: string[];
}

export interface HttpResult {
  status: number;
  headers: Headers;
  text: string;
  json: unknown;
}

export interface ExecResult {
  status: number;
  stdout: string;
  stderr: string;
}

export interface OpsIo {
  out(line: string): void;
  err(line: string): void;
}
export type OpsMain = (argv: string[], env: NodeJS.ProcessEnv, io: OpsIo) => Promise<number>;

export interface PreflightContext {
  root: string;
  env: Env;
  argv: readonly string[];
  now: Date;
  inputs: PreflightInputs;
  /** LAUNCH_LIVE_READS=1. */
  live: boolean;
  /** A loopback base every live HTTP read is rewritten to (tests, harness). */
  fakeBase: string | null;
  ticks: TicksState;
  http(url: string, init?: { method?: "GET" | "HEAD" | "POST"; headers?: Record<string, string>; body?: string; label?: string }): Promise<HttpResult>;
  sql(urlEnv: string, sql: string, opts?: { stopOnError?: boolean }): ExecResult;
  exec(cmd: string, args: readonly string[], opts?: { cwd?: string; env?: Record<string, string>; timeoutMs?: number }): ExecResult;
  /** Imports a repository module by its path relative to the repo root; null when the file does not exist. */
  importRepo<T = unknown>(rel: string): Promise<T | null>;
  /** The env an in-process scripts/ops tool gets (the fake bases set when `fakeBase` is set). */
  opsEnv(): NodeJS.ProcessEnv;
}

export interface TicksState {
  file: string;
  present: boolean;
  /** A problem with the file itself (malformed, tracked by git): every tick then needs the owner. */
  problem: string | null;
  entries: TicksFile["ticks"];
}

const LIVE_OFF = "live reads are off (the owner sets LAUNCH_LIVE_READS=1 and LAUNCH_ALLOWED_HOSTS)";

/** A live part could not run: not an error of the checked system. */
export class NotLiveError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotLiveError";
  }
}

// ── ticks ────────────────────────────────────────────────────────────────────────────────────────────────────────

export function loadTicks(root: string, file = path.join(root, TICKS_FILE), git: (args: string[]) => ExecResult = (a) => gitIn(root, a)): TicksState {
  const rel = path.relative(root, file);
  if (!existsSync(file)) return { file: rel, present: false, problem: null, entries: {} };
  const tracked = git(["ls-files", "--error-unmatch", "--", rel]).status === 0;
  if (tracked) return { file: rel, present: true, problem: `${rel} is tracked by git (owner ticks must stay in a gitignored file)`, entries: {} };
  let parsed: TicksFile;
  try {
    parsed = TicksFile.parse(JSON.parse(readFileSync(file, "utf8")));
  } catch (err) {
    return { file: rel, present: true, problem: `${rel} is malformed: ${err instanceof Error ? err.message.split("\n")[0] : String(err)}`, entries: {} };
  }
  return { file: rel, present: true, problem: null, entries: parsed.ticks };
}

function gitIn(root: string, args: string[]): ExecResult {
  const r = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  return { status: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}

/** The part for one owner tick (pass when present, dated, not in the future and not older than TICK_MAX_AGE_DAYS). */
export function tickPart(ctx: Pick<PreflightContext, "ticks" | "now">, id: string, what: string): Part {
  const t = ctx.ticks;
  if (t.problem) return owner(id, `${what} — ${t.problem}`);
  const e = t.entries[id];
  if (!e) return { ...owner(id, `${what} — add tick "${id}" to ${t.file}`), group: "tick" };
  const at = new Date(e.at.length === 10 ? `${e.at}T00:00:00Z` : e.at);
  const ageDays = (ctx.now.getTime() - at.getTime()) / 86_400_000;
  if (Number.isNaN(ageDays) || ageDays < -1) return owner(id, `${what} — tick "${id}" has a date in the future`);
  if (ageDays > TICK_MAX_AGE_DAYS) return owner(id, `tick "${id}" is ${Math.floor(ageDays)} days old (max ${TICK_MAX_AGE_DAYS}); re-confirm`);
  return { name: id, status: "pass", detail: `${what} (ticked ${e.at} by ${e.by})` };
}

/** One part per declared tick. */
export function tickParts(ctx: Pick<PreflightContext, "ticks" | "now">, specs: readonly TickSpec[]): Part[] {
  return specs.map((s) => tickPart(ctx, s.id, s.what));
}

// ── live HTTP ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** `https://api.vercel.com/v2/teams/x?y` → `<fake>/api.vercel.com/v2/teams/x?y`. */
export function fakeUrlFor(fakeBase: string, url: string): string {
  const u = new URL(url);
  return `${fakeBase.replace(/\/+$/, "")}/${u.host}${u.pathname}${u.search}`;
}

export function assertLoopbackBase(base: string): string {
  let u: URL;
  try {
    u = new URL(base);
  } catch {
    throw new LaunchGuardError("--fake-base is not a URL");
  }
  if (!isLoopbackHost(u.hostname) || (u.protocol !== "http:" && u.protocol !== "https:")) {
    throw new LaunchGuardError("--fake-base must be a loopback http(s) URL (a local fake, never a real host)");
  }
  return `${u.origin}${u.pathname.replace(/\/+$/, "")}`;
}

function makeHttp(env: Env, live: boolean, fakeBase: string | null): PreflightContext["http"] {
  return async (url, init = {}) => {
    if (!live) throw new NotLiveError(LIVE_OFF);
    try {
      assertLiveReadsAllowed(url, { env, label: init.label });
    } catch (err) {
      if (err instanceof LaunchGuardError) throw new NotLiveError(err.message);
      throw err;
    }
    const target = fakeBase ? fakeUrlFor(fakeBase, url) : url;
    const res = await fetch(target, {
      method: init.method ?? "GET",
      headers: init.headers,
      body: init.body,
      redirect: "manual",
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
      cache: "no-store",
    });
    const text = init.method === "HEAD" ? "" : await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return { status: res.status, headers: res.headers, text, json };
  };
}

// ── database (read-only psql) ─────────────────────────────────────────────────────────────────────────────────────

function makeSql(env: Env, argv: readonly string[], live: boolean): PreflightContext["sql"] {
  return (urlEnv, sql, opts = {}) => {
    if (!live) throw new NotLiveError(LIVE_OFF);
    const url = env[urlEnv];
    if (!url) throw new NotLiveError(`${urlEnv} is not set`);
    try {
      assertDbTargetAllowed(url, { env, argv, label: urlEnv });
    } catch (err) {
      if (err instanceof LaunchGuardError) throw new NotLiveError(err.message);
      throw err;
    }
    const r = runPsql(psqlCommand(env), `SET default_transaction_read_only = on;\n${sql}`, { ...pgEnvFromUrl(url), PGAPPNAME: "replay-preflight" }, opts);
    return { status: r.status, stdout: r.stdout, stderr: redact(r.stderr) };
  };
}

// ── build ─────────────────────────────────────────────────────────────────────────────────────────────────────────

const EXEC_ENV = ["PATH", "HOME", "USER", "LANG", "LC_ALL", "TMPDIR", "DOCKER_HOST", "DOCKER_CONFIG", "DOCKER_CONTEXT"];

export interface ContextOptions {
  root?: string;
  env?: Env;
  argv?: readonly string[];
  now?: Date;
  inputs?: Partial<PreflightInputs>;
  fakeBase?: string | null;
  ticksFile?: string;
  /** Tests replace slow local tools (gitleaks, pnpm licenses) here; the CLI never does. */
  exec?: PreflightContext["exec"];
}

export function createContext(o: ContextOptions = {}): PreflightContext {
  const root = o.root ?? REPO_ROOT;
  const env = o.env ?? process.env;
  const argv = o.argv ?? process.argv;
  const now = o.now ?? new Date();
  const fakeBase = o.fakeBase ? assertLoopbackBase(o.fakeBase) : null;
  const live = env.LAUNCH_LIVE_READS === "1";
  const exec: PreflightContext["exec"] =
    o.exec ??
    ((cmd, args, eo = {}) => {
      const childEnv: Record<string, string> = {};
      for (const k of EXEC_ENV) if (process.env[k]) childEnv[k] = process.env[k]!;
      Object.assign(childEnv, eo.env ?? {});
      const r = spawnSync(cmd, [...args], { cwd: eo.cwd ?? root, env: childEnv as NodeJS.ProcessEnv, encoding: "utf8", timeout: eo.timeoutMs ?? 600_000, maxBuffer: 128 * 1024 * 1024 });
      if (r.error) return { status: 127, stdout: "", stderr: `${cmd}: ${r.error.message}` };
      return { status: r.status ?? 1, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
    });
  return {
    root,
    env,
    argv,
    now,
    inputs: { launchDate: o.inputs?.launchDate ?? now, ...o.inputs },
    live,
    fakeBase,
    ticks: loadTicks(root, o.ticksFile ? path.resolve(o.ticksFile) : undefined),
    http: makeHttp(env, live, fakeBase),
    sql: makeSql(env, argv, live),
    exec,
    async importRepo<T>(rel: string): Promise<T | null> {
      const file = path.join(root, rel);
      if (!existsSync(file)) return null;
      return (await import(pathToFileURL(file).href)) as T;
    },
    opsEnv() {
      const e = { ...env } as NodeJS.ProcessEnv;
      if (fakeBase) {
        e.SENTRY_API_BASE ??= fakeBase;
        e.UPTIMEROBOT_API_BASE ??= fakeBase;
        e.BETTERSTACK_API_BASE ??= fakeBase;
        e.CLOUDFLARE_API_BASE ??= `${fakeBase}/client/v4`;
      }
      return e;
    },
  };
}

/**
 * Runs `fn` as a live part: a NotLiveError (live reads off, a host not allow-listed, a missing env) becomes a
 * needs-owner part naming why; a network error becomes a failure of the checked system.
 */
export async function livePart(name: string, fn: () => Promise<Part | Part[]>): Promise<Part[]> {
  try {
    const r = await fn();
    return Array.isArray(r) ? r : [r];
  } catch (err) {
    if (err instanceof NotLiveError) return [{ ...owner(name, `not checked: ${err.message}`), group: "not-live" }];
    const msg = err instanceof Error ? `${err.name === "TimeoutError" ? "timeout" : err.message}` : String(err);
    return [{ name, status: "fail", detail: `live read failed: ${redact(msg).slice(0, 200)}` }];
  }
}

/** Throws NotLiveError unless live reads are on and `url`'s host is allow-listed (for tools that swallow errors). */
export function assertLive(ctx: Pick<PreflightContext, "env" | "live">, url: string, label?: string): void {
  if (!ctx.live) throw new NotLiveError(LIVE_OFF);
  try {
    assertLiveReadsAllowed(url, { env: ctx.env, label });
  } catch (err) {
    if (err instanceof LaunchGuardError) throw new NotLiveError(err.message);
    throw err;
  }
}

/** A required env value for a live part (NotLiveError when live reads are off or the value is absent). */
export function needEnv(ctx: Pick<PreflightContext, "env" | "live">, name: string): string {
  if (!ctx.live) throw new NotLiveError(LIVE_OFF);
  const v = ctx.env[name];
  if (!v) throw new NotLiveError(`${name} is not set`);
  return v;
}

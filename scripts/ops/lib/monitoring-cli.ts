/**
 * Shared plumbing of the P13 monitoring scripts (`sentry-alerts.ts`, `uptimerobot.ts`, `betterstack.ts`; phase-13 plan
 * §10, build plan P13-I): modes, the API host guard, the guarded fetch, the desired-vs-actual diff and the result table.
 *
 * Modes (the same in every script):
 *   --print   offline: print the desired definitions; no token, no network.
 *   --check   (default) read-only: list what exists, compare with the desired list, print one table.
 *             Exit 0 in sync, 1 drift (missing, different or extra managed items).
 *   --apply   create what is missing and update what drifted, then check again. Requires OPS_APPLY=1, the vendor's
 *             token env and an allow-listed API host. `--prune` also deletes extra managed items.
 *   --json    print the rows as JSON instead of the table.
 * Exit codes: 0 ok, 1 drift (check) or still drifted after apply, 2 refused (usage, guard, missing token), 3 API error.
 *
 * Host guard: the API base is the vendor's default unless `<VENDOR>_API_BASE` overrides it. It must be https on one of
 * the vendor's allow-listed hosts, or http(s) on loopback (the local fake, `fake-api.ts`). Every request goes through
 * `guardedFetch`, which refuses any URL outside that base. Tokens are read from the environment and never printed.
 */

export type Mode = "print" | "check" | "apply";

export interface CliOptions {
  mode: Mode;
  json: boolean;
  prune: boolean;
  /** Which environments' definitions to manage (`all` = dev and production). */
  env: "dev" | "production" | "all";
}

export interface Io {
  out(line: string): void;
  err(line: string): void;
}

export const processIo: Io = {
  out: (l) => process.stdout.write(`${l}\n`),
  err: (l) => process.stderr.write(`${l}\n`),
};

export class RefusedError extends Error {}
export class ApiCallError extends Error {}

export const EXIT = { ok: 0, drift: 1, refused: 2, api: 3 } as const;

export function parseCli(argv: string[]): CliOptions {
  const known = new Set(["--print", "--check", "--apply", "--json", "--prune", "--env"]);
  let mode: Mode | null = null;
  let env: CliOptions["env"] = "all";
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (!known.has(a)) throw new RefusedError(`unknown argument ${a} (use --print, --check, --apply [--prune], --json, --env dev|production|all)`);
    if (a === "--env") {
      const v = argv[++i];
      if (v !== "dev" && v !== "production" && v !== "all") throw new RefusedError("--env takes dev, production or all");
      env = v;
      continue;
    }
    const m = a === "--print" ? "print" : a === "--check" ? "check" : a === "--apply" ? "apply" : null;
    if (m) {
      if (mode && mode !== m) throw new RefusedError("choose one of --print, --check, --apply");
      mode = m;
    }
  }
  const prune = argv.includes("--prune");
  if (prune && mode !== "apply") throw new RefusedError("--prune only goes with --apply");
  return { mode: mode ?? "check", json: argv.includes("--json"), prune, env };
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export interface ApiTarget {
  /** Normalised base URL without a trailing slash. */
  base: string;
  loopback: boolean;
}

/**
 * Resolves the vendor's API base: the default, or `<VENDOR>_API_BASE` if set. Refuses anything that is neither https on
 * an allow-listed host nor loopback.
 */
export function resolveApiBase(vendor: { name: string; baseEnv: string; defaultBase: string; allowedHosts: readonly string[] }, env: NodeJS.ProcessEnv): ApiTarget {
  const raw = env[vendor.baseEnv]?.trim() || vendor.defaultBase;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new RefusedError(`${vendor.baseEnv} is not a URL`);
  }
  const host = u.hostname.toLowerCase();
  const loopback = LOOPBACK.has(host);
  if (loopback) {
    if (u.protocol !== "http:" && u.protocol !== "https:") throw new RefusedError(`${vendor.baseEnv}: http(s) only`);
  } else {
    if (u.protocol !== "https:") throw new RefusedError(`${vendor.name}: API base must be https (got ${u.protocol})`);
    if (!vendor.allowedHosts.includes(host)) {
      throw new RefusedError(`${vendor.name}: API host ${host} is not allow-listed (${vendor.allowedHosts.join(", ")} or loopback)`);
    }
    if (u.username || u.password) throw new RefusedError(`${vendor.baseEnv} must not carry credentials`);
  }
  return { base: `${u.origin}${u.pathname.replace(/\/+$/, "")}`, loopback };
}

/** Throws unless the mode may write: OPS_APPLY=1 and the token are present. */
export function requireApply(vendorName: string, env: NodeJS.ProcessEnv, tokenEnv: string): void {
  if (env.OPS_APPLY !== "1") throw new RefusedError(`${vendorName}: --apply needs OPS_APPLY=1 in the environment (refused, nothing sent)`);
  if (!env[tokenEnv]) throw new RefusedError(`${vendorName}: --apply needs ${tokenEnv} (refused, nothing sent)`);
}

export function requireToken(vendorName: string, env: NodeJS.ProcessEnv, tokenEnv: string): string {
  const t = env[tokenEnv];
  if (!t) throw new RefusedError(`${vendorName}: ${tokenEnv} is not set (use --print for an offline listing)`);
  return t;
}

export interface GuardedFetchOptions {
  target: ApiTarget;
  /** In check mode only reads may be sent; `isRead` decides for RPC-style APIs where every call is a POST. */
  readOnly: boolean;
  isRead?: (method: string, url: URL) => boolean;
  fetchImpl?: typeof fetch;
}

export type GuardedFetch = (url: string, init?: RequestInit) => Promise<Response>;

export function guardedFetch(opts: GuardedFetchOptions): GuardedFetch {
  const baseUrl = new URL(opts.target.base);
  const isRead = opts.isRead ?? ((method: string) => method === "GET" || method === "HEAD");
  return async (url, init = {}) => {
    const u = new URL(url);
    if (u.origin !== baseUrl.origin || !u.pathname.startsWith(baseUrl.pathname === "/" ? "/" : `${baseUrl.pathname}/`)) {
      throw new RefusedError(`request outside the API base refused: ${u.origin}${u.pathname}`);
    }
    const method = (init.method ?? "GET").toUpperCase();
    if (opts.readOnly && !isRead(method, u)) throw new RefusedError(`read-only mode: ${method} ${u.pathname} refused`);
    const f = opts.fetchImpl ?? globalThis.fetch;
    return f(u.href, { ...init, redirect: "error", signal: init.signal ?? AbortSignal.timeout(20_000) });
  };
}

// ── Desired vs actual ───────────────────────────────────────────────────────────────────────────────────────────────

export type RowStatus = "ok" | "missing" | "drift" | "extra" | "created" | "updated" | "deleted" | "planned" | "info" | "skipped";

export interface Row {
  vendor: string;
  kind: string;
  name: string;
  env: string;
  status: RowStatus;
  detail: string;
}

function numericLike(a: unknown, b: unknown): boolean {
  return (typeof a === "number" || typeof a === "string") && (typeof b === "number" || typeof b === "string") && a !== "" && b !== "" && Number(a) === Number(b) && !Number.isNaN(Number(a));
}

/**
 * The fields of `desired` that `actual` does not match. Objects compare as subsets (the server may add fields we do not
 * own); arrays compare by length and position; numbers and numeric strings compare by value (APIs echo `"50"` for 50).
 */
export function diffSubset(desired: unknown, actual: unknown, at = ""): string[] {
  if (desired === undefined) return [];
  if (desired === null) return actual === null || actual === undefined || actual === "" ? [] : [at || "value"];
  if (Array.isArray(desired)) {
    if (!Array.isArray(actual)) return [at || "value"];
    if (desired.length !== actual.length) return [`${at || "value"}.length`];
    return desired.flatMap((d, i) => diffSubset(d, actual[i], `${at}[${i}]`));
  }
  if (typeof desired === "object") {
    if (!actual || typeof actual !== "object" || Array.isArray(actual)) return [at || "value"];
    const a = actual as Record<string, unknown>;
    return Object.entries(desired as Record<string, unknown>).flatMap(([k, v]) => diffSubset(v, a[k], at ? `${at}.${k}` : k));
  }
  if (desired === actual || numericLike(desired, actual)) return [];
  return [at || "value"];
}

/** Orders rows for the table: by kind, then env, then name. */
export function sortRows(rows: Row[]): Row[] {
  return [...rows].sort((a, b) => a.vendor.localeCompare(b.vendor) || a.kind.localeCompare(b.kind) || a.env.localeCompare(b.env) || a.name.localeCompare(b.name));
}

export function renderTable(rows: Row[]): string {
  const head = ["VENDOR", "KIND", "ENV", "NAME", "STATUS", "DETAIL"];
  const cells = rows.map((r) => [r.vendor, r.kind, r.env, r.name, r.status, r.detail]);
  const widths = head.map((h, i) => Math.min(i === 5 ? 80 : i === 3 ? 72 : 60, Math.max(h.length, ...cells.map((c) => c[i]!.length))));
  const line = (c: string[]) =>
    c
      .map((v, i) => (v.length > widths[i]! ? `${v.slice(0, widths[i]! - 1)}…` : v.padEnd(widths[i]!)))
      .join("  ")
      .trimEnd();
  return [line(head), line(widths.map((w) => "-".repeat(w))), ...cells.map(line)].join("\n");
}

export function summarise(rows: Row[]): { drift: number; text: string } {
  const count = (s: RowStatus) => rows.filter((r) => r.status === s).length;
  const drift = count("missing") + count("drift") + count("extra");
  const parts = (["ok", "created", "updated", "deleted", "missing", "drift", "extra", "planned", "info", "skipped"] as const)
    .map((s) => [s, count(s)] as const)
    .filter(([, n]) => n > 0)
    .map(([s, n]) => `${n} ${s}`);
  return { drift, text: parts.join(", ") || "nothing to do" };
}

export function printRows(io: Io, rows: Row[], opts: { json: boolean; title: string }): void {
  const sorted = sortRows(rows);
  if (opts.json) {
    io.out(JSON.stringify(sorted, null, 2));
    return;
  }
  io.out(opts.title);
  io.out(renderTable(sorted));
  io.out(`summary: ${summarise(sorted).text}`);
}

/** Parses a JSON response; throws ApiCallError with the status (never the request headers) on failure. */
export async function readJson(res: Response, what: string): Promise<unknown> {
  const text = await res.text();
  if (!res.ok) throw new ApiCallError(`${what}: HTTP ${res.status} ${text.slice(0, 300)}`);
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ApiCallError(`${what}: response is not JSON`);
  }
}

/** Runs a script body with the shared error-to-exit-code mapping. */
export async function runCli(io: Io, body: () => Promise<number>): Promise<number> {
  try {
    return await body();
  } catch (err) {
    if (err instanceof RefusedError) {
      io.err(`refused: ${err.message}`);
      return EXIT.refused;
    }
    if (err instanceof ApiCallError) {
      io.err(`api error: ${err.message}`);
      return EXIT.api;
    }
    io.err(`error: ${err instanceof Error ? err.message : String(err)}`);
    return EXIT.api;
  }
}

export function envsOf(opt: CliOptions["env"]): ("dev" | "production")[] {
  return opt === "all" ? ["dev", "production"] : [opt];
}

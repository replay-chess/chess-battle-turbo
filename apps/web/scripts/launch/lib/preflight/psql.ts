// psql for preflight's read-only database parts. The same rules as scripts/db/apply-roles.ts (P13-D1): the URL reaches
// psql only as libpq PG* variables in a minimal child environment, never on argv, never printed. A copy rather than an
// import: the repository root is a CommonJS package, so the web's ESM scripts cannot import apply-roles.ts by name.
import { spawnSync } from "node:child_process";

const IGNORED_URL_PARAMS = new Set(["pgbouncer", "connection_limit", "pool_timeout", "schema", "socket_timeout", "statement_cache_size", "max_idle_connection_lifetime"]);
const PARAM_ENV: Record<string, string> = {
  sslmode: "PGSSLMODE",
  channel_binding: "PGCHANNELBINDING",
  connect_timeout: "PGCONNECT_TIMEOUT",
  application_name: "PGAPPNAME",
};
const PASS_ENV = ["PATH", "HOME", "USER", "LANG", "LC_ALL", "TMPDIR", "DOCKER_HOST", "DOCKER_CONFIG", "DOCKER_CONTEXT"];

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
    else if (!IGNORED_URL_PARAMS.has(k)) throw new Error(`unsupported connection parameter ${k} in the URL (value not printed)`);
  }
  return out;
}

/** `LAUNCH_PSQL` (the harness: the container's psql through docker exec) or `psql`. */
export function psqlCommand(env: Readonly<Record<string, string | undefined>>): string[] {
  return (env.LAUNCH_PSQL ?? "psql").trim().split(/\s+/).filter(Boolean);
}

export function redactUrls(text: string): string {
  return text.replace(/postgres(ql)?:\/\/\S+/gi, "<db-url>");
}

export function runPsql(cmd: readonly string[], sql: string, pgEnv: Record<string, string>, opts: { stopOnError?: boolean } = {}): { status: number; stdout: string; stderr: string } {
  if (cmd.length === 0) throw new Error("empty psql command");
  const env: Record<string, string> = {};
  for (const k of PASS_ENV) if (process.env[k]) env[k] = process.env[k]!;
  Object.assign(env, pgEnv);
  const args = [...cmd.slice(1), "-X", "-A", "-F", "|", "-P", "footer=off", "-v", `ON_ERROR_STOP=${opts.stopOnError === false ? 0 : 1}`, "-f", "-"];
  const r = spawnSync(cmd[0]!, args, { input: sql, env: env as NodeJS.ProcessEnv, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, timeout: 300_000 });
  if (r.error) return { status: 127, stdout: "", stderr: `cannot run ${cmd[0]}: ${r.error.message}` };
  return { status: r.status ?? 1, stdout: r.stdout ?? "", stderr: redactUrls(r.stderr ?? "") };
}

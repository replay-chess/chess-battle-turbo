// The e2e remote-database guard (Phase 9 review round 3; incident in WP-D / WP-L, 2026-11-18): a hand-run
// `npx playwright test` without E2E_ENV_FILE loaded apps/web/.env.test with override, whose DATABASE_URL named the Neon
// dev branch, and global-setup.ts took the run lock, re-entitled A–P and restored Q/R (rows and Clerk claims) there.
//
// Every Playwright config (playwright.config.ts, playwright.devices.config.ts) and the global setup call
// `assertLocalE2eDatabases()` right after the env file is loaded, before any server, client or script starts. It refuses
// the run when ANY environment value that is a Postgres URL (whatever its name: DATABASE_URL, DIRECT_URL,
// E2E_SOCKET_DATABASE_URL, E2E_WORKER_DATABASE_URL, TEST_*_DATABASE_URL, …) names a host that is not a loopback address,
// or cannot be parsed. Unset or empty values are fine (no database).
//
// Opt-in: E2E_ALLOW_REMOTE_DB=1 lets a run use a remote database ON PURPOSE: the workflows that test the deployed dev
// site (post-deploy-dev.yml, nightly.yml neon-suspend / dev-smoke / provider-hosted) and an owner's deliberate run against
// the Neon dev branch. It is never set by an env file of the repo or by a local harness. The error never prints a URL,
// a host or a password: only the variable names.
export const REMOTE_DB_OPT_IN = "E2E_ALLOW_REMOTE_DB";

const POSTGRES_URL = /^\s*postgres(ql)?:\/\//i;

/** Loopback hosts only: localhost, 127.0.0.0/8, ::1. */
export function isLoopbackHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h === "::1") return true;
  return /^127(\.\d{1,3}){3}$/.test(h);
}

/**
 * The hosts a Postgres URL connects to (the authority and libpq's `host` / `hostaddr` query overrides), or null when
 * it cannot be parsed (a host list, garbage, an empty host).
 */
function hostsOf(url: string): string[] | null {
  try {
    const u = new URL(url.trim());
    if (!u.hostname) return null;
    const hosts = [u.hostname];
    for (const key of ["host", "hostaddr"]) for (const v of u.searchParams.getAll(key)) hosts.push(...v.split(","));
    return hosts;
  } catch {
    return null;
  }
}

export interface RemoteDbFinding {
  /** The variable name (never its value). */
  name: string;
  reason: "remote host" | "unparseable";
}

/** Every environment variable holding a Postgres URL whose host is not loopback (or that cannot be parsed). */
export function remoteDatabaseFindings(env: Readonly<Record<string, string | undefined>>): RemoteDbFinding[] {
  const out: RemoteDbFinding[] = [];
  for (const name of Object.keys(env).sort()) {
    const value = env[name];
    if (!value || !POSTGRES_URL.test(value)) continue;
    const hosts = hostsOf(value);
    if (hosts === null) out.push({ name, reason: "unparseable" });
    else if (!hosts.every(isLoopbackHost)) out.push({ name, reason: "remote host" });
  }
  return out;
}

export class RemoteDatabaseRefused extends Error {
  constructor(readonly findings: readonly RemoteDbFinding[]) {
    super(
      `e2e refuses to start: ${findings.map((f) => `${f.name} (${f.reason})`).join(", ")}. ` +
        "Every database of an e2e run must be on a loopback host (the local Docker Postgres or CI's service container). " +
        "Point the run at a local env file with E2E_ENV_FILE=/abs/path, or, only when you mean to test against a remote " +
        `database such as the Neon dev branch, set ${REMOTE_DB_OPT_IN}=1 (see e2e/README.md). Never production.`,
    );
    this.name = "RemoteDatabaseRefused";
  }
}

/** Throws RemoteDatabaseRefused unless every Postgres URL in `env` is loopback or the opt-in is set. */
export function assertLocalE2eDatabases(env: Readonly<Record<string, string | undefined>> = process.env): void {
  if (env[REMOTE_DB_OPT_IN] === "1") return;
  const findings = remoteDatabaseFindings(env);
  if (findings.length > 0) throw new RemoteDatabaseRefused(findings);
}

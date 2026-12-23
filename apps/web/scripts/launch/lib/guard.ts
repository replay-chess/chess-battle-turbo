/**
 * Launch host guard (phase-13 plan §6.5, §7.12, §11.4; interface check §7; P13-D1). Every launch and ops script calls
 * this before it opens a database connection or makes a non-loopback HTTP read. Dependency-free (node:url only), so
 * repo-root scripts (scripts/db/apply-roles.ts, scripts/ops/*) import it too.
 *
 * Databases — `assertDbTargetAllowed(url, opts)`:
 *   - the URL is parsed for its host only; the URL itself (credentials) is never printed or put in an error;
 *   - loopback (localhost, 127.0.0.1, ::1) is always allowed: the throwaway Docker Postgres of stage A;
 *   - any other host must be listed EXACTLY (comma-separated, case-insensitive, no wildcards) in LAUNCH_ALLOWED_HOSTS
 *     or BACKFILL_ALLOWED_HOSTS (which lists count is the caller's choice);
 *   - a `*.neon.tech` host additionally needs the explicit window consent flag `--i-am-in-the-window` on the command
 *     line (stage B only: the owner runs the launch shell). Without it the host is refused even when listed.
 *
 * HTTP — `assertLiveReadsAllowed(url, opts)`: http(s) only; loopback always; any other host needs LAUNCH_LIVE_READS=1
 * AND the host listed in LAUNCH_ALLOWED_HOSTS (stage A has no live reads at all: R5).
 */

/** The consent flag for a Neon connection (stage B, the owner's launch shell only). */
export const WINDOW_CONSENT_FLAG = "--i-am-in-the-window";

export type AllowList = "LAUNCH_ALLOWED_HOSTS" | "BACKFILL_ALLOWED_HOSTS";
export type TargetKind = "loopback" | "listed" | "neon-window";

export interface GuardResult {
  host: string;
  kind: TargetKind;
  /** The allow-list that admitted the host (absent for loopback). */
  via?: AllowList;
}

export interface GuardOptions {
  env?: Record<string, string | undefined>;
  /** argv to look for WINDOW_CONSENT_FLAG in (default process.argv). */
  argv?: readonly string[];
  /** Which allow-lists may admit a non-loopback host (default both). */
  lists?: readonly AllowList[];
  /** What the URL is, for messages ("PROD_DIRECT_URL", "old database", …). Never the value. */
  label?: string;
}

export class LaunchGuardError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LaunchGuardError";
  }
}

const LOOPBACK = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
const DB_PROTOCOLS = new Set(["postgres:", "postgresql:"]);
const HTTP_PROTOCOLS = new Set(["http:", "https:"]);

export function isLoopbackHost(host: string): boolean {
  return LOOPBACK.has(host.toLowerCase());
}

export function isNeonHost(host: string): boolean {
  const h = host.toLowerCase();
  return h === "neon.tech" || h.endsWith(".neon.tech");
}

/** Exact, lower-cased host names of one allow-list variable (blank entries ignored, the same format as P4's backfills). */
export function allowedHosts(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter((h) => h !== "");
}

/** The host of a URL with one of `protocols`; throws without ever echoing the URL. */
export function hostOfUrl(url: string | undefined | null, protocols: ReadonlySet<string>, label = "URL"): string {
  if (!url || url.trim() === "") throw new LaunchGuardError(`${label} is empty`);
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    throw new LaunchGuardError(`${label} does not parse (value not printed)`);
  }
  if (!protocols.has(parsed.protocol)) {
    throw new LaunchGuardError(`${label} has protocol ${parsed.protocol}, expected ${[...protocols].join(" or ")}`);
  }
  const host = parsed.hostname.toLowerCase();
  if (!host) throw new LaunchGuardError(`${label} has no host`);
  // libpq honours ?host= over the authority part: a second host would bypass this check.
  if (parsed.searchParams.has("host") || parsed.searchParams.has("hostaddr")) {
    throw new LaunchGuardError(`${label} sets a host/hostaddr query parameter (refused: the checked host must be the one used)`);
  }
  return host;
}

function listedIn(host: string, env: Record<string, string | undefined>, lists: readonly AllowList[]): AllowList | undefined {
  return lists.find((name) => allowedHosts(env[name]).includes(host));
}

/**
 * The database host check. Returns the host and why it is allowed; throws LaunchGuardError (host and reason only)
 * otherwise. Call it before any connection.
 */
export function assertDbTargetAllowed(url: string | undefined | null, opts: GuardOptions = {}): GuardResult {
  const env = opts.env ?? process.env;
  const argv = opts.argv ?? process.argv;
  const lists = opts.lists ?? ["LAUNCH_ALLOWED_HOSTS", "BACKFILL_ALLOWED_HOSTS"];
  const label = opts.label ?? "database URL";
  const host = hostOfUrl(url, DB_PROTOCOLS, label);
  if (isLoopbackHost(host)) return { host, kind: "loopback" };
  const via = listedIn(host, env, lists);
  if (!via) {
    throw new LaunchGuardError(`refusing: ${label} host ${host} is not loopback and not listed in ${lists.join(" or ")}`);
  }
  if (isNeonHost(host)) {
    if (!argv.includes(WINDOW_CONSENT_FLAG)) {
      throw new LaunchGuardError(
        `refusing: ${label} host ${host} is a Neon host; it is listed in ${via}, but a Neon connection also needs ${WINDOW_CONSENT_FLAG} (stage B, the owner's launch shell only)`,
      );
    }
    return { host, kind: "neon-window", via };
  }
  return { host, kind: "listed", via };
}

/**
 * The HTTP read check for any request a launch script makes. Loopback is always allowed (local fakes); anything else
 * needs LAUNCH_LIVE_READS=1 and the host listed in LAUNCH_ALLOWED_HOSTS.
 */
export function assertLiveReadsAllowed(url: string | undefined | null, opts: Omit<GuardOptions, "lists" | "argv"> = {}): GuardResult {
  const env = opts.env ?? process.env;
  const label = opts.label ?? "URL";
  const host = hostOfUrl(url, HTTP_PROTOCOLS, label);
  if (isLoopbackHost(host)) return { host, kind: "loopback" };
  if (env.LAUNCH_LIVE_READS !== "1") {
    throw new LaunchGuardError(`refusing: a live read of ${host} needs LAUNCH_LIVE_READS=1 (owner only; stage A uses local fakes)`);
  }
  if (!allowedHosts(env.LAUNCH_ALLOWED_HOSTS).includes(host)) {
    throw new LaunchGuardError(`refusing: ${host} is not listed in LAUNCH_ALLOWED_HOSTS`);
  }
  return { host, kind: "listed", via: "LAUNCH_ALLOWED_HOSTS" };
}

/**
 * Two URLs must not name the same database (the old source and the new target of a copy or a comparison). Compares
 * host, port and database name; prints neither URL.
 */
export function assertDistinctDatabases(a: string, b: string, labels: [string, string] = ["source", "target"]): void {
  const key = (u: string, label: string) => {
    hostOfUrl(u, DB_PROTOCOLS, label);
    const p = new URL(u.trim());
    return `${p.hostname.toLowerCase()}:${p.port || "5432"}/${decodeURIComponent(p.pathname.replace(/^\//, "")) || "postgres"}`;
  };
  if (key(a, labels[0]) === key(b, labels[1])) {
    throw new LaunchGuardError(`refusing: ${labels[0]} and ${labels[1]} name the same database`);
  }
}

/** "host/db" for logs: never credentials or query parameters. */
export function describeDbTarget(url: string, label = "database URL"): string {
  const host = hostOfUrl(url, DB_PROTOCOLS, label);
  const p = new URL(url.trim());
  const db = decodeURIComponent(p.pathname.replace(/^\//, "")) || "postgres";
  return `${host}${p.port ? `:${p.port}` : ""}/${db}`;
}

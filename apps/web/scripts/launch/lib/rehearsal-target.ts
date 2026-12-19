// The rehearsal target of the pre-launch capacity runs (phase-13 plan §9.5, §8.9 R#1/R#2; verify-1 plan-completeness
// F4). The production OCI boxes serve the Neon branch `rehearsal-<n>` (a child of `production`) through the lane
// `next.playchess.tech` / `ws-next.playchess.tech` before launch; the k6 socket ramp (perf/k6/setup/v2-manifest.ts) and
// the worker throughput run (perf/analysis/enqueue.ts) write fixture games there. These guards are what lets a tool
// write to that branch and to nothing else:
//   - the database: loopback always (local runs); anything else only with `--rehearsal` AND the launch guard (host listed
//     exactly in LAUNCH_ALLOWED_HOSTS, and `--i-am-in-the-window` for a Neon host);
//   - and never live production: a database that holds the `launch.opened` audit row (open.ts writes it when the site
//     opens; a rehearsal stops before that step) is refused, whatever the flags say;
//   - the socket: loopback, or exactly the rehearsal lane's host (never ws-chess.playchess.tech, the live one).
import { LAUNCH_OPENED_ACTION } from "./audit-actions";
import { assertDbTargetAllowed, isLoopbackHost, LaunchGuardError, type GuardResult } from "./guard";

type Env = Readonly<Record<string, string | undefined>>;

export const REHEARSAL_FLAG = "--rehearsal";
/** The rehearsal lane's socket host (plan §8.9: `ws-next`); the live socket host is never a rehearsal target. */
export const REHEARSAL_WS_HOSTS: readonly string[] = ["ws-next.playchess.tech"];
/** The audit row open.ts writes when the site opens (one constant, lib/audit-actions.ts). */
export const LIVE_MARKER_ACTION = LAUNCH_OPENED_ACTION;

/** The database of a capacity run: loopback, or a listed rehearsal host with `--rehearsal` (and the window flag on Neon). */
export function assertRehearsalDb(url: string | undefined | null, opts: { env?: Env; argv?: readonly string[]; label?: string } = {}): GuardResult {
  const argv = opts.argv ?? process.argv;
  const label = opts.label ?? "database URL";
  const g = assertDbTargetAllowed(url, { env: opts.env, argv, label, lists: ["LAUNCH_ALLOWED_HOSTS"] });
  if (g.kind !== "loopback" && !argv.includes(REHEARSAL_FLAG)) {
    throw new LaunchGuardError(`refusing: ${label} host ${g.host} is not loopback; a capacity run writes fixture games, so a remote target needs ${REHEARSAL_FLAG} (the rehearsal branch only)`);
  }
  return g;
}

/** Refuses live production: the `launch.opened` audit row exists only after the site opened. */
export async function assertNotLive(db: { $queryRawUnsafe<T = unknown>(sql: string, ...values: unknown[]): Promise<T> }): Promise<void> {
  const rows = await db.$queryRawUnsafe<{ n: number }[]>(`SELECT count(*)::int AS n FROM audit_logs WHERE action = $1`, LIVE_MARKER_ACTION);
  if ((rows[0]?.n ?? 0) > 0) throw new LaunchGuardError("refusing: this database has opened (audit row launch.opened): it is live production, never a capacity target");
}

/** The socket of a capacity run: loopback or the rehearsal lane's host. */
export function assertRehearsalSocket(wsUrl: string): string {
  let u: URL;
  try {
    u = new URL(wsUrl);
  } catch {
    throw new LaunchGuardError("refusing: the socket URL does not parse");
  }
  if (!["ws:", "wss:", "http:", "https:"].includes(u.protocol)) throw new LaunchGuardError("refusing: the socket URL is not ws(s)");
  const host = u.hostname.toLowerCase();
  if (isLoopbackHost(host)) return host;
  if (!REHEARSAL_WS_HOSTS.includes(host)) throw new LaunchGuardError(`refusing: ${host} is not the rehearsal lane's socket (${REHEARSAL_WS_HOSTS.join(", ")}) or loopback`);
  if (u.protocol !== "wss:" && u.protocol !== "https:") throw new LaunchGuardError("refusing: the rehearsal socket is TLS only");
  return host;
}

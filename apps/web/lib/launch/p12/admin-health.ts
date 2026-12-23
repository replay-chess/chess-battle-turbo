// AD-2 (phase-13 interface check §3): the launch's read of "is production healthy", until Phase 12's ADM-11
// `GET /api/admin/health` exists in this tree.
//
//   readLaunchHealth(opts) → { socket, worker, queue, ok }
//     socket  GET <socket origin>/ready        (P2: 200 { ready: true, … } or 503 while draining / restoring / stuck)
//     worker  GET <socket origin>/worker/ready (P13-C's Caddy route to the worker VM's /ready; locally the worker's own
//             /ready) — 200 { ready: true } or 503
//     queue   the oldest due QUEUED job at priority >= JOB_PRIORITY.GAME_ENDED (80) in `jobs` — the same expression as
//             the worker's `worker.queue.oldest_s{band:"80+"}` gauge (WK src/queue/summary.ts) — read with ONE statement
//             through the caller's SQL runner (preflight: psql on PROD_DIRECT_URL; a route: Prisma's $queryRawUnsafe)
//
// Status rules: socket/worker `ready` on HTTP 200 with `ready: true`; `not_ready` on 503 or `ready: false`; `down` on
// any other HTTP status or a refused connection; `unknown` on a timeout (the request is aborted at `timeoutMs`). Queue
// (P12 §8.9's analysis rule, oldest-job half): `normal` < 5 min, `busy` < 15 min, `backed_up` otherwise, `unknown` when
// the read failed. `ok` = socket and worker ready and the queue normal or busy.
//
// Pure: no import of the Prisma client or the env; every input is passed in, so preflight (a tsx script) and a route
// handler share it. Never throws for an unhealthy service.
//
// Exact swap after the Phase 12 merge (no merge edit needed): when WEB/app/api/admin/health/route.ts exists, the
// hypercare runbook reads ADM-11 (`GET /api/admin/health` as a signed-in admin, `AdminHealth` of P12's contracts)
// instead of `preflight.ts --health`; this module stays for preflight P10, which must work without a signed-in admin
// session. P12's own route may call readLaunchHealth() for the worker half if it wants the same rule (optional).

/** JOB_PRIORITY.GAME_ENDED (packages/contracts/src/internal/jobs.ts); kept literal so this module has no imports. */
export const LAUNCH_HEALTH_MIN_PRIORITY = 80;
export const LAUNCH_HEALTH_TIMEOUT_MS = 4_000;
export const QUEUE_NORMAL_MAX_SEC = 5 * 60;
export const QUEUE_BUSY_MAX_SEC = 15 * 60;

/**
 * One statement; `$1` = the minimum priority. Mirrors WK src/queue/summary.ts: the job columns are UTC wall-clock
 * `timestamp`s, so "now" is `now() AT TIME ZONE 'UTC'` (the worker's NOW), whatever the session's TimeZone.
 */
export const LAUNCH_QUEUE_SQL =
  `SELECT count(*)::int AS queued, ` +
  `COALESCE(extract(epoch FROM (now() AT TIME ZONE 'UTC') - min(GREATEST("createdAt", "runAt"))), 0)::float8 AS "oldestSec" ` +
  `FROM jobs WHERE status = 'QUEUED' AND "runAt" <= (now() AT TIME ZONE 'UTC') AND priority >= $1::int`;

export type ServiceStatus = "ready" | "not_ready" | "down" | "unknown";
export type QueueStatus = "normal" | "busy" | "backed_up" | "unknown";

export interface ServiceHealth {
  status: ServiceStatus;
  httpStatus: number | null;
  ms: number | null;
  /** A short reason for anything but `ready` (never a URL with credentials, never a body). */
  detail: string | null;
  checkedAt: string;
}

export interface QueueHealth {
  status: QueueStatus;
  queued: number | null;
  oldestSec: number | null;
  minPriority: number;
  detail: string | null;
  checkedAt: string;
}

export interface LaunchHealth {
  socket: ServiceHealth;
  worker: ServiceHealth;
  queue: QueueHealth;
  ok: boolean;
}

export interface QueueSample {
  queued: number;
  oldestSec: number;
}

/** Runs LAUNCH_QUEUE_SQL with `[minPriority]` and returns its single row. */
export type QueueReader = (sql: string, params: readonly [number]) => Promise<QueueSample>;

export interface LaunchHealthOptions {
  /** e.g. `https://ws-chess.playchess.tech/ready` (prod) or the local socket's `/ready`. */
  socketReadyUrl: string;
  /** e.g. `https://ws-chess.playchess.tech/worker/ready` (prod, Caddy) or the local worker's `/ready`. */
  workerReadyUrl: string;
  readQueue: QueueReader;
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  timeoutMs?: number;
  now?: () => Date;
}

/** The socket and worker `/ready` origin URLs for a socket origin (prod: the Caddy site serves both). */
export function readyUrlsFor(socketOrigin: string): { socketReadyUrl: string; workerReadyUrl: string } {
  const base = socketOrigin.replace(/\/+$/, "");
  return { socketReadyUrl: `${base}/ready`, workerReadyUrl: `${base}/worker/ready` };
}

function safeTarget(url: string): string {
  try {
    const u = new URL(url);
    return `${u.host}${u.pathname}`;
  } catch {
    return "(unparsable URL)";
  }
}

export async function probeReady(url: string, opts: { fetch: (url: string, init: RequestInit) => Promise<Response>; timeoutMs: number; now: () => Date }): Promise<ServiceHealth> {
  const started = performance.now();
  const checkedAt = opts.now().toISOString();
  const ms = () => Math.round(performance.now() - started);
  let res: Response;
  try {
    res = await opts.fetch(url, { method: "GET", signal: AbortSignal.timeout(opts.timeoutMs), headers: { accept: "application/json" }, cache: "no-store" });
  } catch (err) {
    const name = err instanceof Error ? err.name : "";
    if (name === "TimeoutError" || name === "AbortError") return { status: "unknown", httpStatus: null, ms: ms(), detail: `timeout after ${opts.timeoutMs} ms (${safeTarget(url)})`, checkedAt };
    return { status: "down", httpStatus: null, ms: ms(), detail: `unreachable (${safeTarget(url)})`, checkedAt };
  }
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  const ready = typeof body === "object" && body !== null && (body as { ready?: unknown }).ready === true;
  if (res.status === 200 && ready) return { status: "ready", httpStatus: 200, ms: ms(), detail: null, checkedAt };
  if (res.status === 200 || res.status === 503) {
    const b = (body ?? {}) as { draining?: unknown; restored?: unknown };
    const why = b.draining === true ? "draining" : b.restored === false ? "restoring" : "not ready";
    return { status: "not_ready", httpStatus: res.status, ms: ms(), detail: `${why} (${safeTarget(url)})`, checkedAt };
  }
  return { status: "down", httpStatus: res.status, ms: ms(), detail: `HTTP ${res.status} (${safeTarget(url)})`, checkedAt };
}

export function queueStatusOf(oldestSec: number): QueueStatus {
  if (oldestSec < QUEUE_NORMAL_MAX_SEC) return "normal";
  if (oldestSec < QUEUE_BUSY_MAX_SEC) return "busy";
  return "backed_up";
}

export async function readQueueHealth(readQueue: QueueReader, now: () => Date): Promise<QueueHealth> {
  const checkedAt = now().toISOString();
  try {
    const row = await readQueue(LAUNCH_QUEUE_SQL, [LAUNCH_HEALTH_MIN_PRIORITY]);
    const queued = Number(row.queued);
    const oldestSec = Math.round(Number(row.oldestSec));
    if (!Number.isFinite(queued) || !Number.isFinite(oldestSec)) throw new Error("unreadable row");
    return { status: queueStatusOf(oldestSec), queued, oldestSec, minPriority: LAUNCH_HEALTH_MIN_PRIORITY, detail: null, checkedAt };
  } catch (err) {
    const msg = err instanceof Error ? err.message.split("\n")[0]!.slice(0, 160) : "read failed";
    return { status: "unknown", queued: null, oldestSec: null, minPriority: LAUNCH_HEALTH_MIN_PRIORITY, detail: `queue read failed: ${msg.replace(/postgres(ql)?:\/\/\S+/gi, "<db-url>")}`, checkedAt };
  }
}

/** The three reads in parallel; never throws for an unhealthy service. */
export async function readLaunchHealth(opts: LaunchHealthOptions): Promise<LaunchHealth> {
  const fetchFn = opts.fetch ?? ((url: string, init: RequestInit) => fetch(url, init));
  const now = opts.now ?? (() => new Date());
  const timeoutMs = opts.timeoutMs ?? LAUNCH_HEALTH_TIMEOUT_MS;
  const [socket, worker, queue] = await Promise.all([
    probeReady(opts.socketReadyUrl, { fetch: fetchFn, timeoutMs, now }),
    probeReady(opts.workerReadyUrl, { fetch: fetchFn, timeoutMs, now }),
    readQueueHealth(opts.readQueue, now),
  ]);
  const ok = socket.status === "ready" && worker.status === "ready" && (queue.status === "normal" || queue.status === "busy");
  return { socket, worker, queue, ok };
}

/** One line per part, for preflight's table and the runbook ("socket ready 42 ms · worker ready 51 ms · queue normal 0 queued"). */
export function describeLaunchHealth(h: LaunchHealth): string {
  const svc = (name: string, s: ServiceHealth) => `${name} ${s.status}${s.ms !== null ? ` ${s.ms} ms` : ""}${s.detail ? ` (${s.detail})` : ""}`;
  const q = h.queue;
  const queue = q.status === "unknown" ? `queue unknown (${q.detail})` : `queue ${q.status}: ${q.queued} due at priority >= ${q.minPriority}, oldest ${q.oldestSec} s`;
  return `${svc("socket", h.socket)} · ${svc("worker", h.worker)} · ${queue}`;
}

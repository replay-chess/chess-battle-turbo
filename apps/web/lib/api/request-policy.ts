// The lost-request policy of api() (fix-r3, staging 2026-12-04 stalls: a share of requests from a real client reach no
// function at all after the connection is up — a curl from the test machine completed TLS and then got no byte in 40 s
// while the same 180 requests from Mumbai never stalled — and the app waited 8–25 s, then failed or showed nothing).
//
// One table for every route class. A request the table opts in gets a first-byte deadline; when no response headers
// have arrived by then, a second attempt starts on its own (a HEDGE: the first is not cancelled, the first answer wins
// and the loser is aborted). At most two attempts; a first attempt that fails at once (a network error) starts the
// second straight away. The second attempt carries `cache: "no-store"` (a GET must not queue behind the first one's
// HTTP-cache entry) and `x-rc-attempt: 2` (the server's `api` log line says which attempt reached it).
//
// Only requests that cannot apply twice are opted in, each verified against its handler:
//   - GET through api(), apart from the deny-list below: reads (GET purity is enforced by route(); the declared GET side
//     effects are idempotent: provision_user, daily_plan's COALESCE upsert, kick_cas / legend_facts compare-and-set);
//   - CHL-1 POST /api/challenges with its Idempotency-Key (required by the route; withIdempotency replays a finished
//     request, a running one answers 409 in_flight, which createChallengeRequest re-sends with the same key);
//   - CHL-3 POST /api/challenges/{code}/accept (natural: the accepter's repeat answers 200 with the same gameRef, a
//     concurrent one waits on the row lock), CHL-4 POST …/decline (a repeat is 204), CHL-5 DELETE /api/challenges/{code}
//     (the conditional UPDATE; cancelled again → 204).
// Everything else (every other POST/PATCH/PUT/DELETE, keepalive beacons) is never retried by this layer.

export type RequestClassName = "read" | "search" | "health" | "challenge-write" | "upstream-read" | "none";

export type RequestPolicy = {
  /** The route class (diagnostics). */
  cls: RequestClassName;
  /** No response headers by then → the hedged second attempt (null: no hedge). */
  firstByteMs: number | null;
};

/** The table (fix-r3). First-byte deadlines sit well above the healthy p99 (≈ 1 s with a cold database) and well below
 * the 8–15 s budgets callers keep. */
export const REQUEST_CLASSES: Readonly<Record<RequestClassName, RequestPolicy>> = {
  read: { cls: "read", firstByteMs: 3_500 },
  search: { cls: "search", firstByteMs: 2_500 },
  health: { cls: "health", firstByteMs: 2_500 },
  "challenge-write": { cls: "challenge-write", firstByteMs: 4_000 },
  // Reads that call a payment or chess-site API on the way: slow by nature, never doubled.
  "upstream-read": { cls: "upstream-read", firstByteMs: null },
  none: { cls: "none", firstByteMs: null },
};

/** GETs that are never hedged: streams and downloads, redirects to a provider, cron, and upstream-bound reads. */
const GET_DENY: readonly RegExp[] = [
  /^\/api\/me\/games\/export/,
  /^\/api\/customer-portal/,
  /^\/api\/cron\//,
  /^\/api\/billing\//,
  /^\/api\/coach\//,
];

const CODE = "[A-Za-z0-9]{4,32}";
/** Mutations verified as safe to send twice (see the header). */
const IDEMPOTENT_WRITES: readonly { method: string; path: RegExp; needsKey: boolean }[] = [
  { method: "POST", path: /^\/api\/challenges$/, needsKey: true },
  { method: "POST", path: new RegExp(`^/api/challenges/${CODE}/accept$`), needsKey: false },
  { method: "POST", path: new RegExp(`^/api/challenges/${CODE}/decline$`), needsKey: false },
  { method: "DELETE", path: new RegExp(`^/api/challenges/${CODE}$`), needsKey: false },
];

/** The policy of one request (`path` without its query). Pure. */
export function requestPolicy(method: string, path: string, opts: { idempotencyKey?: string; keepalive?: boolean } = {}): RequestPolicy {
  const bare = path.split("?")[0] ?? path;
  if (opts.keepalive || !bare.startsWith("/api/")) return REQUEST_CLASSES.none;
  if (method === "GET") {
    if (GET_DENY.some((re) => re.test(bare))) return REQUEST_CLASSES["upstream-read"];
    if (bare === "/api/health") return REQUEST_CLASSES.health;
    if (bare === "/api/me/search" || bare === "/api/search" || bare.startsWith("/api/search/")) return REQUEST_CLASSES.search;
    return REQUEST_CLASSES.read;
  }
  const write = IDEMPOTENT_WRITES.find((w) => w.method === method && w.path.test(bare));
  if (write && (!write.needsKey || opts.idempotencyKey)) return REQUEST_CLASSES["challenge-write"];
  return REQUEST_CLASSES.none;
}

/** The hedge wait with ±10 % jitter, so a burst of stalled requests does not re-fire in lockstep. */
export function hedgeDelayMs(firstByteMs: number, random: () => number = Math.random): number {
  return Math.round(firstByteMs * (0.9 + random() * 0.2));
}

/** A request slower than this is reported (`slow_request`). */
export const SLOW_REQUEST_MS = 5_000;

/**
 * Milliseconds from `sentAtMs` (epoch, when the attempt left the browser) to the middleware's `mwt` (epoch, Server-Timing
 * outside production; middleware.ts), or null when absent. Clock skew between the device and the platform is in it, so
 * only multi-second values mean something: a request that reached the platform seconds late was lost or queued on the
 * way, one that reached it at once but answered late was slow on the server.
 */
export function reachMsOf(serverTiming: string | null | undefined, sentAtMs: number): number | null {
  const m = serverTiming ? /(?:^|,)\s*mwt;desc="?(\d{12,14})"?/.exec(serverTiming) : null;
  if (!m) return null;
  return Math.max(-600_000, Math.min(600_000, Number(m[1]) - sentAtMs));
}

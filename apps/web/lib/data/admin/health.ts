// ADM-11 (phase-12 plan §7.3, §8.9, §4.10 "Health states"): the socket server's and the analysis worker's
// `/internal/metrics`, called in parallel with `ADMIN_HEALTH_TIMEOUT_MS` each and memoised 15 s per server instance.
// A timeout is `unknown`, an HTTP or network error `down` / `backed_up`; this read never throws.
//
// - Socket (P2 `/internal/metrics`, kid `web`): healthy while `loopLag.p99 < 100 ms` and `outbox.oldestMs < 60 s`,
//   degraded when either is exceeded. `gamesLive` = sessions in study, first_move or playing.
// - Analysis (P3 worker `/internal/metrics`, kid `webwk`): the oldest queued job from the worker's gauges, plus the
//   median queue wait of the analysis jobs started in the last hour (one `jobs` statement; the worker keeps no
//   history). Normal: median ≤ 30 s and oldest < 5 min; busy: median ≤ 120 s and oldest < 15 min; else backed up.
import "server-only";
import type { AdminHealth } from "@repo/contracts/http/admin";
import { MetricsResponse } from "@repo/contracts/socket/internal";
import { WorkerMetricsResponse } from "@repo/contracts/internal/kick";
import { Prisma } from "@repo/db";
import { adminHealthTimeoutMs } from "@/lib/env-server";
import { getRouteDeps } from "@/lib/api/context";
import { internalFetch } from "@/lib/internal/fetch";
import { workerOrigin, workerSignature } from "@/lib/services/analysis/kick";

export const HEALTH_MEMO_MS = 15_000;
const LIVE_PHASES = new Set(["study", "first_move", "playing"]);
const ANALYSIS_KINDS = ["ANALYZE_GAME", "REVIEW_TEXT", "LEGEND_COMPARE", "EXTRACT_MISTAKES"] as const;

/** `unconfigured`: no URL or key on this deployment (shown as Unknown, like a timeout). */
export type SocketProbe = { kind: "ok"; body: unknown } | { kind: "timeout" } | { kind: "error" } | { kind: "unconfigured" };
export type HealthDeps = {
  socket(timeoutMs: number): Promise<SocketProbe>;
  worker(timeoutMs: number): Promise<SocketProbe>;
  medianWaitSec(): Promise<number | null>;
  timeoutMs(): number;
  now(): number;
};

const isTimeout = (err: unknown) =>
  err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError" || /timeout/i.test(err.message));

async function probe(call: () => Promise<Response>): Promise<SocketProbe> {
  try {
    const res = await call();
    if (!res.ok) return { kind: "error" };
    return { kind: "ok", body: await res.json() };
  } catch (err) {
    if (err instanceof Error && err.name === "InternalFetchConfigError") return { kind: "unconfigured" };
    return isTimeout(err) ? { kind: "timeout" } : { kind: "error" };
  }
}

const defaultDeps: HealthDeps = {
  socket: (timeoutMs) => probe(() => internalFetch("/internal/metrics", { method: "GET", timeoutMs })),
  worker: (timeoutMs) =>
    probe(async () => {
      const origin = workerOrigin();
      if (!origin) throw Object.assign(new Error("ANALYSIS_WORKER_URL is not set"), { name: "InternalFetchConfigError" });
      const headers = workerSignature(process.env, "GET", "/internal/metrics", "", getRouteDeps().clock());
      return fetch(`${origin}/internal/metrics`, { method: "GET", headers: { ...headers }, signal: AbortSignal.timeout(timeoutMs), cache: "no-store" });
    }),
  async medianWaitSec() {
    const [{ prisma }, { rawDb }] = await Promise.all([import("@/lib/prisma"), import("@/lib/games/snapshot.server")]);
    const rows = await rawDb(prisma).$queryRaw<{ median: number | null }[]>(Prisma.sql`
      SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM "startedAt" - GREATEST("runAt", "createdAt")))::float8 AS median
        FROM jobs
       WHERE "startedAt" > (now() AT TIME ZONE 'UTC') - interval '1 hour'
         AND kind IN (${Prisma.join(ANALYSIS_KINDS.map((k) => Prisma.sql`${k}::"JobKind"`))})`);
    const m = rows[0]?.median;
    return m === null || m === undefined ? null : Math.max(0, Math.round(Number(m)));
  },
  timeoutMs: () => adminHealthTimeoutMs(),
  // The wall clock (the memo and the signature; the receiver checks HMAC timestamps against its own clock).
  now: () => getRouteDeps().clock(),
};

let deps: HealthDeps = defaultDeps;
let memo: { at: number; value: AdminHealth } | null = null;

/** Test seam: replaces the probes (and clears the memo); returns a restore function. */
export function setHealthDeps(next: Partial<HealthDeps>): () => void {
  const previous = deps;
  deps = { ...deps, ...next };
  memo = null;
  return () => {
    deps = previous;
    memo = null;
  };
}

/** §8.9 socket rules. */
export function socketHealthOf(p: SocketProbe, checkedAt: string): AdminHealth["socket"] {
  const empty = { gamesLive: null, sockets: null, loopLagP99Ms: null, outboxOldestMs: null, tournamentsActive: null, checkedAt };
  if (p.kind === "timeout" || p.kind === "unconfigured") return { status: "unknown", ...empty };
  if (p.kind === "error") return { status: "down", ...empty };
  const parsed = MetricsResponse.safeParse(p.body);
  if (!parsed.success) return { status: "down", ...empty };
  const m = parsed.data;
  const gamesLive = Object.entries(m.games.byPhase).reduce((sum, [phase, n]) => (LIVE_PHASES.has(phase) ? sum + n : sum), 0);
  const extra = p.body as { tournaments?: { active?: unknown } };
  const tournamentsActive = typeof extra.tournaments?.active === "number" ? Math.max(0, Math.floor(extra.tournaments.active)) : null;
  const healthy = m.loopLag.p99 < 100 && m.outbox.oldestMs < 60_000;
  return {
    status: healthy ? "healthy" : "degraded",
    gamesLive,
    sockets: m.sockets,
    loopLagP99Ms: Math.round(m.loopLag.p99 * 10) / 10,
    outboxOldestMs: m.outbox.oldestMs,
    tournamentsActive,
    checkedAt,
  };
}

/** §8.9 analysis rules. */
export function analysisHealthOf(p: SocketProbe, medianWaitSec: number | null, checkedAt: string): AdminHealth["analysis"] {
  if (p.kind === "timeout" || p.kind === "unconfigured") return { status: "unknown", medianWaitSec: null, queued: null, oldestJobAgeSec: null, checkedAt };
  if (p.kind === "error") return { status: "backed_up", medianWaitSec: null, queued: null, oldestJobAgeSec: null, checkedAt };
  const parsed = WorkerMetricsResponse.safeParse(p.body);
  if (!parsed.success) return { status: "backed_up", medianWaitSec: null, queued: null, oldestJobAgeSec: null, checkedAt };
  const q = parsed.data.queue;
  const queued = Object.values(q.depth).reduce<number>((s, n) => s + (n ?? 0), 0);
  const oldest = Object.values(q.oldestSec).reduce<number>((s, n) => Math.max(s, n ?? 0), 0);
  const median = medianWaitSec ?? 0;
  const status = median <= 30 && oldest < 300 ? "normal" : median <= 120 && oldest < 900 ? "busy" : "backed_up";
  return { status, medianWaitSec, queued, oldestJobAgeSec: oldest, checkedAt };
}

/**
 * One probe round at a time per server instance: two signed `GET /internal/metrics` of the same second carry the same
 * HMAC (the body is empty), and the receiver refuses the second as a replay (401 → "Down"). The dashboard's server
 * render and its client refetch (or two admins) landing together did exactly that (FIX-1, dashboard.spec).
 */
let inflight: Promise<AdminHealth> | null = null;

/** ADM-11's data. */
export async function getAdminHealth(): Promise<AdminHealth> {
  const nowMs = deps.now();
  if (memo && nowMs - memo.at < HEALTH_MEMO_MS) return memo.value;
  if (inflight) return inflight;
  inflight = probeHealth(nowMs).finally(() => {
    inflight = null;
  });
  return inflight;
}

async function probeHealth(nowMs: number): Promise<AdminHealth> {
  const timeoutMs = deps.timeoutMs();
  const [socket, worker, median] = await Promise.all([
    deps.socket(timeoutMs),
    deps.worker(timeoutMs),
    deps.medianWaitSec().catch(() => null),
  ]);
  const checkedAt = new Date(deps.now()).toISOString();
  const value: AdminHealth = { socket: socketHealthOf(socket, checkedAt), analysis: analysisHealthOf(worker, median, checkedAt) };
  memo = { at: nowMs, value };
  return value;
}

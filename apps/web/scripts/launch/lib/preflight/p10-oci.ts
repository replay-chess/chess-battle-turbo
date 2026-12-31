// P10 · OCI production boxes (plan §8.1 P10; interface check AD-2, N10, N11). Live, through the AD-2 adapter
// (lib/launch/p12/admin-health.ts readLaunchHealth): https://ws-next.playchess.tech/ready → ready, /worker/ready → ready,
// and the queue (oldest due QUEUED job at priority ≥ 80, read-only on PROD_DIRECT_URL). Then the Caddy rules from
// outside: an UNSIGNED kick (POST /internal/analysis/kick, no signature headers) → 401 from Caddy (refused before the
// worker), and /internal/metrics → 404. The signed kick (202, needs the ops key), the kid fingerprints, the A1 totals,
// quotas and the PAYG budget alert are owner ticks with the commands to run (C's scripts/ops/oci-*.sh --live).
import { LAUNCH_HEALTH_MIN_PRIORITY, describeLaunchHealth, readLaunchHealth, readyUrlsFor, type QueueReader } from "../../../../lib/launch/p12/admin-health";
import { livePart, needEnv, tickParts, type PreflightContext } from "./context";
import { defineCheck, fail, pass, result, type Part } from "./types";

export const PRELAUNCH_SOCKET_ORIGIN = "https://ws-next.playchess.tech";
const TICKS = [
  { id: "P10.boxes-running", what: "both prod boxes RUNNING (replay-chess socket box, replay-chess-worker VM)" },
  { id: "P10.signed-kick", what: "a signed kick through Caddy answered 202 (ops kid; WS src/cli/internal.ts)" },
  { id: "P10.kid-fingerprints", what: "production kids web, webwk, wk, ws, ops, opswk differ from every dev key (SHA-256 fingerprints compared, never values)" },
  { id: "P10.a1-totals", what: "A1 totals 4 OCPU / 24 GB, boot volumes 150 GB (scripts/ops/oci-create-worker.sh --live)" },
  { id: "P10.quotas-budget", what: "quotas set (scripts/ops/oci-quotas.sh --check --live) and the PAYG budget alert active" },
] as const;

/** A psql-backed QueueReader for PROD_DIRECT_URL ($1 is the constant priority band, inlined as an integer). */
export function psqlQueueReader(ctx: PreflightContext): QueueReader {
  return async (sql, params) => {
    const n = Math.trunc(params[0]);
    const r = ctx.sql("PROD_DIRECT_URL", `${sql.replace("$1::int", String(n)).replace("$1", String(n))};`);
    if (r.status !== 0) throw new Error(r.stderr.trim().split("\n")[0] ?? `psql exit ${r.status}`);
    const row = r.stdout.split("\n").find((l) => /^\d+\|[\d.]+$/.test(l.trim()));
    if (!row) throw new Error("no queue row");
    const [queued, oldestSec] = row.trim().split("|");
    return { queued: Number(queued), oldestSec: Number(oldestSec) };
  };
}

export default defineCheck({
  id: "P10",
  title: "OCI: ws-next ready, worker ready, queue, Caddy refuses unsigned kicks and metrics; kids, A1, quotas",
  kind: "live",
  ticks: TICKS,
  async run(ctx: PreflightContext) {
    const parts: Part[] = [];
    parts.push(
      ...(await livePart("health", async () => {
        needEnv(ctx, "PROD_DIRECT_URL");
        const h = await readLaunchHealth({
          ...readyUrlsFor(PRELAUNCH_SOCKET_ORIGIN),
          readQueue: psqlQueueReader(ctx),
          fetch: async (url, init) => {
            const r = await ctx.http(url, { headers: (init.headers as Record<string, string>) ?? {}, label: "ready" });
            return new Response(r.text || null, { status: r.status, headers: r.headers });
          },
        });
        return h.ok ? pass("health", describeLaunchHealth(h)) : fail("health", describeLaunchHealth(h));
      })),
    );
    parts.push(
      ...(await livePart("unsigned kick", async () => {
        const r = await ctx.http(`${PRELAUNCH_SOCKET_ORIGIN}/internal/analysis/kick`, { method: "POST", headers: { "content-type": "application/json" }, body: '{"v":1,"reason":"preflight_unsigned"}', label: "kick" });
        return r.status === 401 ? pass("unsigned kick", "401 from Caddy") : fail("unsigned kick", `expected 401, got HTTP ${r.status}`);
      })),
    );
    parts.push(
      ...(await livePart("metrics hidden", async () => {
        const r = await ctx.http(`${PRELAUNCH_SOCKET_ORIGIN}/internal/metrics`, { label: "metrics" });
        return r.status === 404 ? pass("metrics hidden", "404 from outside") : fail("metrics hidden", `expected 404, got HTTP ${r.status}`);
      })),
    );
    parts.push(...tickParts(ctx, TICKS));
    return result(parts);
  },
});

export { LAUNCH_HEALTH_MIN_PRIORITY };

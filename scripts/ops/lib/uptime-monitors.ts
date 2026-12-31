/**
 * The uptime monitors and the public status page of Replay Chess (phase-13 plan §10.3, D11): ONE list, used by
 * `uptimerobot.ts` (the default vendor) and `betterstack.ts` (the D11 fallback if UptimeRobot's free terms or custom
 * domain fail, Q9/Q10), so switching vendors keeps the same checks.
 *
 * None of the URLs wakes Neon: `/api/health` without `deep`, the socket's `/ready`, the worker's `/ready` behind Caddy
 * (no DB call), a static R2 object (OPT §9.8).
 */

export type MonitorEnv = "dev" | "production";

export interface UptimeMonitorDef {
  id: string;
  title: string;
  env: MonitorEnv;
  url: string;
  /** keyword: alert when the body does NOT contain `keyword`; status: alert on a non-2xx answer. */
  check: { kind: "keyword"; keyword: string } | { kind: "status" };
  intervalSec: number;
  /** Shown on the public status page (production only). */
  statusPage: boolean;
  /** Public name on the status page. */
  publicName: string;
}

export const PROD_WEB = "https://www.playchess.tech";
export const PROD_WS = "https://ws-chess.playchess.tech";
export const PROD_MEDIA = "https://media.playchess.tech";
export const DEV_WEB = "https://replay-chess-dev-replaychess007-1069.vercel.app";
export const DEV_WS = "https://ws-dev.80-225-200-210.sslip.io";

export const MANAGED_MONITOR_PREFIX = "Replay Chess ";

export function monitorName(m: Pick<UptimeMonitorDef, "env" | "title">): string {
  return m.env === "production" ? `Replay Chess · ${m.title}` : `Replay Chess dev · ${m.title}`;
}

export function uptimeMonitors(): UptimeMonitorDef[] {
  return [
    { id: "web", title: "Website", env: "production", url: `${PROD_WEB}/api/health`, check: { kind: "keyword", keyword: '"ok":true' }, intervalSec: 300, statusPage: true, publicName: "Website" },
    { id: "landing", title: "Landing", env: "production", url: `${PROD_WEB}/`, check: { kind: "status" }, intervalSec: 300, statusPage: false, publicName: "Landing" },
    { id: "ws", title: "Game server", env: "production", url: `${PROD_WS}/ready`, check: { kind: "keyword", keyword: '"ready":true' }, intervalSec: 300, statusPage: true, publicName: "Game server" },
    // Caddy on the socket box proxies /worker/ready to the worker VM's /ready (10.42.0.30:3003) over the VCN.
    { id: "worker", title: "Coaching engine", env: "production", url: `${PROD_WS}/worker/ready`, check: { kind: "status" }, intervalSec: 300, statusPage: true, publicName: "Coaching engine" },
    { id: "media", title: "Media", env: "production", url: `${PROD_MEDIA}/health.txt`, check: { kind: "status" }, intervalSec: 900, statusPage: true, publicName: "Media" },
    { id: "dev-web", title: "Website", env: "dev", url: `${DEV_WEB}/api/health`, check: { kind: "keyword", keyword: '"ok":true' }, intervalSec: 900, statusPage: false, publicName: "Dev website" },
    { id: "dev-ws", title: "Game server", env: "dev", url: `${DEV_WS}/ready`, check: { kind: "keyword", keyword: '"ready":true' }, intervalSec: 900, statusPage: false, publicName: "Dev game server" },
  ];
}

export const STATUS_PAGE = {
  name: "Replay Chess status",
  companyName: "Replay Chess",
  companyUrl: PROD_WEB,
  customDomain: "status.playchess.tech",
  /** Better Stack's own subdomain (`<subdomain>.betteruptime.com`) next to the custom domain. */
  subdomain: "replay-chess-status",
} as const;

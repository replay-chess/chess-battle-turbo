// fix-r27 (audit item 15): an uptime heartbeat for the web app, from the socket server (the one process that is
// always running). Every 60 s: one GET of `${WEB_APP_URL}/api/health` with a short timeout, then two gauges:
//
//   web.health.up   1 = an HTTP 2xx answer in time, 0 = anything else (a 5xx, a timeout, a network error)
//   web.health.ms   how long the answer took (the timeout's length when there was none)
//
// No retry (the next minute is the retry), no log line per check, and nothing here can throw into the server: a
// failing sink or fetch only loses that minute's point. The timer is unref'd, so it never keeps the process alive.
// One request a minute is ~43,000 a month against a route that reads no database (`/api/health`).
import type { MetricsSink } from "./metrics";

export const WEB_HEALTH_PATH = "/api/health";
export const WEB_HEALTH_EVERY_MS = 60_000;
export const WEB_HEALTH_TIMEOUT_MS = 5_000;

export interface WebHealthOptions {
  /** `WEB_APP_URL` (an origin, with or without a trailing slash). */
  webAppUrl: string;
  sink: Pick<MetricsSink, "gauge">;
  base?: Record<string, string>;
  everyMs?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

/** One check. Resolves to what it sent; never rejects. */
export async function checkWebHealth(options: WebHealthOptions): Promise<{ up: 0 | 1; ms: number }> {
  const now = options.now ?? (() => performance.now());
  const timeoutMs = options.timeoutMs ?? WEB_HEALTH_TIMEOUT_MS;
  const started = now();
  let up: 0 | 1 = 0;
  try {
    const url = `${options.webAppUrl.replace(/\/+$/, "")}${WEB_HEALTH_PATH}`;
    const res = await (options.fetchImpl ?? fetch)(url, {
      method: "GET",
      // Redirects are followed: an apex → www rule in front of the app is still a healthy app.
      cache: "no-store",
      headers: { "user-agent": "replay-chess-ws-heartbeat" },
      signal: AbortSignal.timeout(timeoutMs),
    });
    up = res.ok ? 1 : 0;
    // The body is not needed; release the connection.
    await res.body?.cancel().catch(() => undefined);
  } catch {
    up = 0;
  }
  const ms = Math.max(0, Math.round(now() - started));
  try {
    const tags = options.base ?? {};
    options.sink.gauge("web.health.up", up, tags);
    options.sink.gauge("web.health.ms", ms, tags, "millisecond");
  } catch {
    // A metric never breaks the server.
  }
  return { up, ms };
}

/** Starts the heartbeat (first check after one interval). `stop()` ends it. */
export function startWebHealth(options: WebHealthOptions): { stop(): void } {
  let running = false;
  const tick = () => {
    if (running) return; // a check still in flight: skip this minute instead of stacking requests
    running = true;
    void checkWebHealth(options).finally(() => {
      running = false;
    });
  };
  const handle = setInterval(tick, options.everyMs ?? WEB_HEALTH_EVERY_MS);
  handle.unref();
  return { stop: () => clearInterval(handle) };
}

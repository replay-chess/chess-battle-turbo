/**
 * A notification burst through the worker (phase-10 plan §9.7 `notify-burst.ts`: 1,000 synthetic MISTAKES_DUE rows to
 * fake push endpoints, drained ≤ 60 s, socket loop lag p99 ≤ 100 ms during the burst; §9.1 "Dispatcher drain").
 * Stage B runs it on the dev VM (worker and socket co-located, the mock push service on the VM's loopback); a local run
 * uses the P10 stack (worker from source, real web-push encryption and VAPID signing).
 *
 * The burst is planted by perf/k6/setup/notify-burst.ts (rows due at NOTIFY_DUE_AT_MS, the worker kicked for it); the
 * pushes land in perf/k6/setup/push-mock.ts. This scenario only watches, so it writes nothing:
 *   watch   one VU polls the mock push service's `GET /stats` every 250 ms until it has NOTIFY_ROWS pushes (or
 *           NOTIFY_TIMEOUT), then records `notify_drain_seconds` = last push − the due instant
 *   lag     one VU samples the socket server's `GET /health` (`loopLagMs`, P2's health payload) every 250 ms until
 *           the mock has every push (each VU stops by itself: the run ends when the burst is drained)
 * Pass: notify_drained == 1 (every row pushed), notify_drain_seconds max < 60, socket_loop_lag p99 < 100 ms.
 *
 * Env:
 *   PUSH_MOCK_URL      the mock push service (default http://127.0.0.1:5024)
 *   NOTIFY_ROWS        the rows planted (default 1000)
 *   NOTIFY_DUE_AT_MS   the due instant the setup printed (default: the first push's arrival)
 *   SOCKET_HEALTH_URL  the socket server's /health (default http://127.0.0.1:4002/health; dev VM: its loopback)
 *   NOTIFY_TIMEOUT     default 180s
 *   RESULT_FILE        default ../results/p10-notify-burst-local.json (dev: p10-notify-burst-<sha>.json)
 *
 *   npx tsx perf/k6/setup/push-mock.ts --port 5024 &
 *   npx tsx perf/k6/setup/notify-burst.ts --rows 1000 --members 50 --endpoint http://127.0.0.1:5024 --lead 20
 *   k6 run -e NOTIFY_DUE_AT_MS=<printed> dist/notify-burst.js
 */
import { sleep } from 'k6';
import http from 'k6/http';
import { Rate, Trend } from 'k6/metrics';
import type { Options } from 'k6/options';
import { seconds } from '../lib/clerk-sessions';

declare const __ENV: Record<string, string | undefined>;

const MOCK = (__ENV.PUSH_MOCK_URL || 'http://127.0.0.1:5024').replace(/\/$/, '');
const ROWS = Number(__ENV.NOTIFY_ROWS || 1000);
const DUE_AT = __ENV.NOTIFY_DUE_AT_MS ? Number(__ENV.NOTIFY_DUE_AT_MS) : null;
const HEALTH = __ENV.SOCKET_HEALTH_URL || 'http://127.0.0.1:4002/health';
const TIMEOUT = __ENV.NOTIFY_TIMEOUT || '180s';
const RESULT_FILE = __ENV.RESULT_FILE || '../results/p10-notify-burst-local.json';

const drained = new Rate('notify_drained');
const drainSeconds = new Trend('notify_drain_seconds');
const received = new Trend('notify_received');
const loopLag = new Trend('socket_loop_lag', true);

export const options: Options = {
  scenarios: {
    watch: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: TIMEOUT, exec: 'watch' },
    lag: { executor: 'shared-iterations', vus: 1, iterations: 1, maxDuration: TIMEOUT, exec: 'lag' },
  },
  thresholds: {
    notify_drained: ['rate==1'],
    notify_drain_seconds: ['max<60'],
    socket_loop_lag: ['p(99)<100'],
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

type Stats = { received: number; firstAtMs: number | null; lastAtMs: number | null; bytesMax: number };

function stats(): Stats | null {
  const res = http.get(`${MOCK}/stats`, { tags: { name: 'mock-stats' } });
  return res.status === 200 ? (res.json() as Stats) : null;
}

export function watch(): void {
  const deadline = Date.now() + seconds(TIMEOUT) * 1000 - 2_000;
  let last: Stats | null = null;
  while (Date.now() < deadline) {
    last = stats();
    if (last && last.received >= ROWS) break;
    sleep(0.25);
  }
  const ok = !!last && last.received >= ROWS && last.lastAtMs !== null;
  drained.add(ok);
  received.add(last?.received ?? 0);
  if (ok) {
    const from = DUE_AT ?? last!.firstAtMs!;
    drainSeconds.add((last!.lastAtMs! - from) / 1000);
  }
}

export function lag(): void {
  const deadline = Date.now() + seconds(TIMEOUT) * 1000 - 2_000;
  for (let i = 0; Date.now() < deadline; i++) {
    const res = http.get(HEALTH, { tags: { name: 'socket-health' } });
    if (res.status === 200) {
      const v = (res.json() as { loopLagMs?: number }).loopLagMs;
      if (typeof v === 'number') loopLag.add(v);
    }
    if (i % 4 === 3 && (stats()?.received ?? 0) >= ROWS) break;
    sleep(0.25);
  }
}

type Summary = { metrics: Record<string, { values?: Record<string, number> }> };

export function handleSummary(summary: Summary): Record<string, string> {
  const v = (metric: string, stat: string) => summary.metrics[metric]?.values?.[stat];
  const fmt = (x: number | undefined, unit = 'ms') => (x === undefined || Number.isNaN(x) ? 'n/a' : `${x.toFixed(1)}${unit}`);
  const text = [
    '',
    `Notification burst of ${ROWS} pushes (mock ${MOCK})`,
    `  received        ${v('notify_received', 'max') ?? 0} of ${ROWS} (drained: ${(v('notify_drained', 'rate') ?? 0) === 1 ? 'yes' : 'no'})`,
    `  drain           ${fmt(v('notify_drain_seconds', 'max'), ' s')} from ${DUE_AT ? 'the due instant' : 'the first push'} (threshold 60 s)`,
    `  socket loop lag p99 ${fmt(v('socket_loop_lag', 'p(99)'))} (threshold 100ms; ${HEALTH})`,
    `  summary JSON    ${RESULT_FILE}`,
    '',
  ].join('\n');
  // The committed result holds metrics only: never the setup data (Clerk session ids, handles).
  const { setup_data: _setup, ...kept } = summary as Summary & { setup_data?: unknown };
  void _setup;
  return { stdout: text, [RESULT_FILE]: JSON.stringify(kept, null, 2) };
}

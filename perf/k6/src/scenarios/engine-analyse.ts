/**
 * The worker's interactive engine lane under load (phase-07 plan §12.7 "Engine lane under load", §7.7, D9).
 *
 * `POST {WORKER_URL}/engine/analyse` (the coach's `analyse_position` / `play_moves` tools and the what-if pre-run) at
 * ENGINE_RATE (2/s) for ENGINE_DURATION (5m), signed with the shared internal HMAC scheme
 * (packages/contracts/src/internal/auth.ts: `x-rc-kid`, `x-rc-ts`, `x-rc-sig`) under kid `opswk` (WORKER_POLICY lets ops
 * call /engine/analyse for the deploy smoke and this scenario). Run it while the worker drains an analysis backlog
 * (the plan's 50 games: `packages/db/scripts/backfill/enqueue-analysis.ts --member <m> --limit 50 --apply`), so the
 * interactive lane competes with the Stockfish lane as it will in production. Bodies are positions from the coach
 * fixtures (G-01 and opening/endgame positions), 1–3 lines, half of them with `moves` played first.
 * Pass:
 *   http_req_duration{name:engine_analyse}  p95 < 1200 ms
 *   engine_errors = 0 (any status but 200 and 503 `busy`, or a 200 without lines)
 *   engine_busy < 5 % (503 `busy`: the queue of ENGINE_QUEUE_MAX was full; the coach answers from the facts then)
 * The analysis backlog (the worker's `GET /internal/metrics` queue depth, same kid) is sampled every 10 s into
 * `worker_queue_depth`, so the report shows the lane really ran under load. The socket loop-lag half of the plan's
 * check (p99 < 100 ms, the P2 SLO) is read with the P3 co-location probe at the same time (perf/README.md, Phase 3).
 *
 * Env:
 *   WORKER_URL                 the worker origin (dev: the OCI box's worker URL, reachable from the runner)
 *   ENGINE_KID (opswk)         the signing kid; ENGINE_KEY its key (base64, the `opswk:` entry of the worker's
 *                              INTERNAL_API_SECRET ring). Locally the stack's ring has no opswk: use ENGINE_KID=webwk
 *                              with the webwk key. Never printed.
 *   ENGINE_RATE, ENGINE_DURATION, ENGINE_NODES (default: the worker's default, 250k)
 *   RESULT_FILE                default ../results/p07-engine-analyse-local.json
 * Never production.
 *
 *   cd perf/k6 && pnpm run build && WORKER_URL=… ENGINE_KEY=… k6 run dist/engine-analyse.js
 */
import { check, fail } from 'k6';
import crypto from 'k6/crypto';
import encoding from 'k6/encoding';
import http from 'k6/http';
import { Gauge, Rate } from 'k6/metrics';
import type { Options } from 'k6/options';

declare const __ENV: Record<string, string | undefined>;
declare const __VU: number;
declare const __ITER: number;

const WORKER_URL = (__ENV.WORKER_URL || '').replace(/\/$/, '');
const KID = __ENV.ENGINE_KID || 'opswk';
const RATE = Number(__ENV.ENGINE_RATE || 2);
const DURATION = __ENV.ENGINE_DURATION || '5m';
const NODES = __ENV.ENGINE_NODES ? Number(__ENV.ENGINE_NODES) : undefined;
const RESULT_FILE = __ENV.RESULT_FILE || '../results/p07-engine-analyse-local.json';
const ENGINE_PATH = '/engine/analyse';
const METRICS_PATH = '/internal/metrics';

const errors = new Rate('engine_errors');
const busy = new Rate('engine_busy');
const queueDepth = new Gauge('worker_queue_depth');

export const options: Options = {
  scenarios: {
    analyse: { executor: 'constant-arrival-rate', exec: 'analyse', rate: RATE, timeUnit: '1s', duration: DURATION, preAllocatedVUs: 4, maxVUs: 12 },
    backlog: { executor: 'constant-arrival-rate', exec: 'backlog', rate: 1, timeUnit: '10s', duration: DURATION, preAllocatedVUs: 1, maxVUs: 1 },
  },
  thresholds: {
    'http_req_duration{name:engine_analyse}': ['p(95)<1200'],
    engine_errors: ['rate==0'],
    engine_busy: ['rate<0.05'],
    'checks{name:engine_analyse}': ['rate>0.95'],
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

/** Positions the coach asks about: G-01 at the asked move and after it, opening and endgame positions (each checked
 * legal with chess.js 1.4, moves included). */
const POSITIONS: Array<{ fen: string; moves?: string[] }> = [
  // G-01 (fixtures/coach/g01-mock.json) at ply 36, before 19.Qd2 (the member missed Rxf5), and after it.
  { fen: 'r2r2k1/p1q2pp1/2p2n1p/5b2/8/1PNNP1bP/P1P1B1P1/R2Q1RK1 w - - 1 19' },
  { fen: 'r2r2k1/p1q2pp1/2p2n1p/5b2/8/1PNNP1bP/P1P1B1P1/R2Q1RK1 w - - 1 19', moves: ['d1d2'] },
  { fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', moves: ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5'] },
  { fen: 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1', moves: ['d2d4', 'd7d5', 'c2c4', 'e7e6', 'b1c3', 'g8f6'] },
  { fen: 'r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4' },
  { fen: 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/2N2N2/PPPP1PPP/R1BQK2R w KQkq - 6 5', moves: ['e1g1', 'e8g8'] },
  // Endgames: K+P, rook endgame, a promotion race.
  { fen: '8/8/8/4k3/8/8/4P3/4K3 w - - 0 1' },
  { fen: '8/5pk1/6p1/8/3R4/6P1/r4PK1/8 w - - 0 40' },
  { fen: '8/P6k/8/8/8/8/6Kp/8 w - - 0 1', moves: ['a7a8q'] },
];

function keyBytes(): ArrayBuffer {
  const raw = (__ENV.ENGINE_KEY || '').trim();
  if (!raw) fail('Set ENGINE_KEY to the base64 key of ENGINE_KID (never printed)');
  const std = raw.replace(/-/g, '+').replace(/_/g, '/');
  return encoding.b64decode(std + '='.repeat((4 - (std.length % 4)) % 4), 'std');
}

/** The receiver's canonical string: ts \n METHOD \n path \n sha256hex(body); signature base64url (no padding). */
function signed(method: string, path: string, body: string, key: ArrayBuffer): Record<string, string> {
  const ts = Math.floor(Date.now() / 1000);
  const canonical = `${ts}\n${method}\n${path}\n${crypto.sha256(body, 'hex')}`;
  return { 'x-rc-kid': KID, 'x-rc-ts': String(ts), 'x-rc-sig': crypto.hmac('sha256', key, canonical, 'base64rawurl') };
}

let key: ArrayBuffer | null = null;
function vuKey(): ArrayBuffer {
  if (!key) key = keyBytes();
  return key;
}

export function setup(): void {
  if (!WORKER_URL) fail('Set WORKER_URL to the worker origin');
  const res = http.get(`${WORKER_URL}${METRICS_PATH}`, { headers: signed('GET', METRICS_PATH, '', keyBytes()), tags: { name: 'setup' } });
  if (res.status !== 200) fail(`GET ${METRICS_PATH} answered ${res.status}: is ENGINE_KEY the ${KID} key of this worker's ring?`);
}

export function analyse(): void {
  const p = POSITIONS[Math.floor(Math.random() * POSITIONS.length)]!;
  const body = JSON.stringify({
    v: 1,
    fen: p.fen,
    ...(p.moves ? { moves: p.moves } : {}),
    multipv: 1 + Math.floor(Math.random() * 3),
    ...(NODES ? { nodes: NODES } : {}),
    // Unique per request: the worker refuses a repeated signature (same ts, path and body) as a replay.
    reqId: `k6.${__VU}.${__ITER}.${Math.floor(Math.random() * 1e9).toString(36)}`,
  });
  const res = http.post(`${WORKER_URL}${ENGINE_PATH}`, body, {
    headers: { ...signed('POST', ENGINE_PATH, body, vuKey()), 'content-type': 'application/json' },
    tags: { name: 'engine_analyse' },
    timeout: '10s',
    responseCallback: http.expectedStatuses(200, 503),
  });
  const isBusy = res.status === 503;
  busy.add(isBusy);
  let ok = isBusy;
  if (res.status === 200) {
    const out = res.json() as { lines?: unknown[] };
    ok = Array.isArray(out.lines) && out.lines.length > 0;
  }
  errors.add(!ok);
  if (!ok) console.warn(`engine: HTTP ${res.status} ${res.error || ''} ${String(res.body ?? '').slice(0, 120)}`);
  check(res, { 'engine: 200 with lines (or 503 busy)': () => ok }, { name: 'engine_analyse' });
}

export function backlog(): void {
  const res = http.get(`${WORKER_URL}${METRICS_PATH}`, { headers: signed('GET', METRICS_PATH, '', vuKey()), tags: { name: 'metrics' } });
  if (res.status !== 200) return;
  const depth = (res.json() as { queue?: { depth?: Record<string, number> } }).queue?.depth ?? {};
  queueDepth.add(Object.values(depth).reduce((n, x) => n + (typeof x === 'number' ? x : 0), 0));
}

type Metric = { values: Record<string, number> };
export function handleSummary(summary: { metrics: Record<string, Metric | undefined> }): Record<string, string> {
  const m = summary.metrics;
  const d = m['http_req_duration{name:engine_analyse}']?.values;
  const fmt = (x: number | undefined) => (x === undefined ? 'n/a' : `${x.toFixed(1)} ms`);
  const lines = [
    `POST ${ENGINE_PATH} (kid ${KID}) — ${RATE}/s for ${DURATION}`,
    `  latency      p50 ${fmt(d?.med)} · p95 ${fmt(d?.['p(95)'])} (< 1200) · max ${fmt(d?.max)}`,
    `  errors       ${((m.engine_errors?.values.rate ?? 0) * 100).toFixed(2)} % · busy ${((m.engine_busy?.values.rate ?? 0) * 100).toFixed(2)} % (< 5 %)`,
    `  queue depth  max ${m.worker_queue_depth?.values.max ?? 'n/a'} (the analysis backlog the lane ran beside)`,
  ];
  return { stdout: `${lines.join('\n')}\n`, [RESULT_FILE]: JSON.stringify(summary, null, 2) };
}

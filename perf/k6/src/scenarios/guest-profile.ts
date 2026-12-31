/**
 * Guest profiles under load (phase-10 plan §9.7 `guest-profile.ts`, §9.2 "CDN /p/[username] ISR", §9.5 "Guest profile
 * edge TTFB p95 ≤ 100 ms on a HIT; hit ratio ≥ 90 % after warm-up"; testing X18). Dev only (or a local `next start`),
 * never production; inside the 60 % Hobby quota rule. Signed out: no Clerk session, no database write.
 *
 * `GUEST_VUS` VUs (100) for `GUEST_DURATION` (2m) after a 30 s warm-up, each GETting one of the `GUEST_PLAYERS` handles
 * (20 in the plan's run) as a guest every 0.5–1.5 s: the profile document (`/@{u}`, which the middleware rewrites to
 * the ISR page `/p/{u}`) and, every fourth request, the public JSON (PLY-1 `/api/players/{u}`).
 * Pass: guest_document p95 < 150 ms and guest_json p95 < 150 ms (abortOnFail), guest_errors < 0.5 %, and on Vercel
 * `x-vercel-cache` HIT|STALE ≥ 90 % (guest_cdn_hit, asserted when GUEST_EXPECT_CDN=1, the default on a vercel.app URL).
 * A local `next start` has no CDN: its `x-nextjs-cache` HIT share is reported (guest_isr_hit), not asserted.
 * The Clerk development instance answers a cookie-less document request with its handshake (307,
 * `x-clerk-auth-status: handshake`): counted apart (guest_clerk_handshake), not as an error, as p11.ts does.
 *
 * Env:
 *   WEB_APP_URL, VERCEL_AUTOMATION_BYPASS_SECRET     as p11.ts
 *   GUEST_PLAYERS                       public handles, comma-separated (required)
 *   GUEST_PATH                          `/@` (default) or `/p/` (the ISR page itself)
 *   GUEST_VUS, GUEST_DURATION, GUEST_WARMUP   override 100 / 2m / 30s (local smoke: GUEST_VUS=5 GUEST_DURATION=20s GUEST_WARMUP=5s)
 *   GUEST_EXPECT_CDN                    1 = assert the HIT share
 *   RESULT_FILE                         default ../results/p10-guest-profile-local.json (dev: p10-guest-profile-<sha>.json)
 *
 *   cd perf/k6 && pnpm run build && GUEST_PLAYERS=p10a_01,p10r_02 k6 run dist/guest-profile.js
 */
import { check, fail, sleep } from 'k6';
import http from 'k6/http';
import { Rate, Trend } from 'k6/metrics';
import type { Options } from 'k6/options';
import { bypassHeaders, list } from '../lib/clerk-sessions';

declare const __ENV: Record<string, string | undefined>;
declare const __VU: number;
declare const __ITER: number;

const BASE_URL = (__ENV.WEB_APP_URL || 'https://replay-chess-dev-replaychess007-1069.vercel.app').replace(/\/$/, '');
const VUS = Number(__ENV.GUEST_VUS || 100);
const DURATION = __ENV.GUEST_DURATION || '2m';
const WARMUP = __ENV.GUEST_WARMUP || '30s';
const PATH = __ENV.GUEST_PATH === '/p/' ? '/p/' : '/@';
const EXPECT_CDN = __ENV.GUEST_EXPECT_CDN ? __ENV.GUEST_EXPECT_CDN === '1' : /\.vercel\.app$/.test(BASE_URL.replace(/^https?:\/\//, ''));
const RESULT_FILE = __ENV.RESULT_FILE || '../results/p10-guest-profile-local.json';

const docDuration = new Trend('guest_document', true);
const jsonDuration = new Trend('guest_json', true);
const errors = new Rate('guest_errors');
const cdnHit = new Rate('guest_cdn_hit');
const isrHit = new Rate('guest_isr_hit');
const handshake = new Rate('guest_clerk_handshake');

export const options: Options = {
  scenarios: {
    warmup: { executor: 'constant-vus', vus: Math.max(1, Math.ceil(VUS / 10)), duration: WARMUP, exec: 'warm' },
    guests: { executor: 'constant-vus', vus: VUS, duration: DURATION, startTime: WARMUP, exec: 'guests' },
  },
  thresholds: {
    'guest_document{phase:measure}': [{ threshold: 'p(95)<150', abortOnFail: true, delayAbortEval: '30s' }],
    'guest_json{phase:measure}': [{ threshold: 'p(95)<150', abortOnFail: true, delayAbortEval: '30s' }],
    guest_errors: ['rate<0.005'],
    ...(EXPECT_CDN ? { 'guest_cdn_hit{phase:measure}': ['rate>=0.9'] } : {}),
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

export function setup(): { players: string[] } {
  const players = list('GUEST_PLAYERS');
  if (!players.length) fail('Set GUEST_PLAYERS to public handles (the p10-profile / p10-rival personas)');
  return { players };
}

function one(players: string[], phase: 'warmup' | 'measure'): void {
  const u = players[(__VU * 7 + __ITER) % players.length]!;
  const doc = http.get(`${BASE_URL}${PATH}${encodeURIComponent(u)}`, { headers: { ...bypassHeaders(), Accept: 'text/html' }, tags: { name: 'document', phase }, redirects: 0 });
  const hs = doc.status >= 300 && doc.status < 400 && String(doc.headers['X-Clerk-Auth-Status'] || doc.headers['x-clerk-auth-status'] || '') === 'handshake';
  handshake.add(hs, { phase });
  if (!hs) {
    docDuration.add(doc.timings.duration, { phase });
    const ok = doc.status === 200;
    errors.add(!ok, { phase });
    check(doc, { 'document 200': () => ok });
    const vc = String(doc.headers['X-Vercel-Cache'] || doc.headers['x-vercel-cache'] || '');
    if (vc) cdnHit.add(vc === 'HIT' || vc === 'STALE', { phase });
    const nc = String(doc.headers['X-Nextjs-Cache'] || doc.headers['x-nextjs-cache'] || '');
    isrHit.add(nc === 'HIT' || nc === 'STALE', { phase });
  }
  if (__ITER % 4 === 0) {
    const json = http.get(`${BASE_URL}/api/players/${encodeURIComponent(u)}`, { headers: { ...bypassHeaders(), Accept: 'application/json' }, tags: { name: 'json', phase } });
    jsonDuration.add(json.timings.duration, { phase });
    const ok = json.status === 200 && !json.headers['Set-Cookie'];
    errors.add(!ok, { phase });
    check(json, { 'PLY-1 200 without Set-Cookie': () => ok });
  }
}

export function warm(data: { players: string[] }): void {
  one(data.players, 'warmup');
  sleep(0.5);
}

export function guests(data: { players: string[] }): void {
  one(data.players, 'measure');
  sleep(0.5 + Math.random());
}

type Summary = { metrics: Record<string, { values?: Record<string, number> }> };

export function handleSummary(summary: Summary): Record<string, string> {
  const v = (metric: string, stat: string) => summary.metrics[metric]?.values?.[stat];
  const fmt = (n: number | undefined, unit = 'ms') => (n === undefined || Number.isNaN(n) ? 'n/a' : `${n.toFixed(1)}${unit}`);
  const pct = (m: string) => fmt((v(m, 'rate') ?? NaN) * 100, '%');
  const text = [
    '',
    `Guest profiles ${PATH}{u} against ${BASE_URL} (${VUS} VUs, ${DURATION} after a ${WARMUP} warm-up)`,
    `  document p95  ${fmt(v('guest_document{phase:measure}', 'p(95)'))} (threshold 150ms)`,
    `  PLY-1 p95     ${fmt(v('guest_json{phase:measure}', 'p(95)'))} (threshold 150ms)`,
    `  CDN HIT       ${pct('guest_cdn_hit{phase:measure}')}${EXPECT_CDN ? ' (threshold 90%)' : ' (no CDN: reported only)'}`,
    `  ISR HIT       ${pct('guest_isr_hit')} (x-nextjs-cache)`,
    `  Clerk handshake ${pct('guest_clerk_handshake')} (counted apart)`,
    `  errors        ${pct('guest_errors')} (threshold < 0.5%)`,
    `  summary JSON  ${RESULT_FILE}`,
    '',
  ].join('\n');
  // The committed result holds metrics only: never the setup data (Clerk session ids, handles).
  const { setup_data: _setup, ...kept } = summary as Summary & { setup_data?: unknown };
  void _setup;
  return { stdout: text, [RESULT_FILE]: JSON.stringify(kept, null, 2) };
}

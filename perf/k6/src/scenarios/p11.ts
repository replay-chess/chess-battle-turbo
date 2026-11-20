/**
 * Phase 11 public endpoints and documents under load (phase-11 plan §12.6, §9.1; testing X18). Dev only (or a local
 * `next start`): never production; before a dev run check the replay-chess-dev usage page and skip above 60 % of any
 * Hobby quota (D25). Signed-out traffic only: no Clerk session, no database writes.
 *
 * Five scenarios, side by side, after a 30 s warm-up of the search queries:
 *   search         P11_SEARCH_RPS (20) rps of GET /api/search?q=<one of 50 queries> for P11_DURATION (2m)
 *                  CDN HIT > 90 % after warm-up (x-vercel-cache, on Vercel only), MISS p95 ≤ 250 ms
 *   return_target  P11_RT_RPS (10) rps of GET /api/return-target?path=<a public or app path>     p95 ≤ 200 ms
 *   notice         P11_NOTICE_RPS (10) rps of GET /api/system/notice                             HIT, p95 ≤ 150 ms
 *   documents      P11_DOC_RPS (20) rps of GET / and /pricing (HTML)                             HIT, p95 ≤ 400 ms
 * Pass: the thresholds below (abortOnFail on the hard SLOs: errors and the MISS p95 of search). A run against a local
 * `next start` has no CDN: the HIT shares are reported, not asserted (P11_EXPECT_CDN=0, the default off Vercel).
 *
 * Env:
 *   WEB_APP_URL                         default the dev deployment; http://localhost:4100 for the local stack
 *   VERCEL_AUTOMATION_BYPASS_SECRET     when Deployment Protection is on (as every dev scenario)
 *   P11_SEARCH_RPS, P11_RT_RPS, P11_NOTICE_RPS, P11_DOC_RPS, P11_DURATION   overrides (local smoke:
 *                                       P11_SEARCH_RPS=2 P11_RT_RPS=1 P11_NOTICE_RPS=1 P11_DOC_RPS=1 P11_DURATION=20s)
 *   P11_EXPECT_CDN                      1 = assert the HIT shares (default: 1 when WEB_APP_URL is a vercel.app URL)
 *   P11_ONLY                            run one scenario (search | return_target | notice | documents)
 *   P11_DOCS                            the documents, comma-separated (default /,/pricing; see DOCS)
 *   RESULT_FILE                         default ../results/p11-public-local.json (dev: p11-public-<sha>.json;
 *                                       perf/compare.ts flags a regression > 15 % against the previous run)
 *
 *   cd perf/k6 && pnpm run build && WEB_APP_URL=https://… k6 run dist/p11.js
 */
import { check } from 'k6';
import http, { type RefinedResponse, type ResponseType } from 'k6/http';
import { Rate, Trend } from 'k6/metrics';
import type { Options, Scenario } from 'k6/options';
import { bypassHeaders, serverTiming } from '../lib/clerk-sessions';

declare const __ENV: Record<string, string | undefined>;
declare const __ITER: number;
declare const __VU: number;

const BASE_URL = (__ENV.WEB_APP_URL || 'https://replay-chess-dev-replaychess007-1069.vercel.app').replace(/\/$/, '');
const SEARCH_RPS = Number(__ENV.P11_SEARCH_RPS || 20);
const RT_RPS = Number(__ENV.P11_RT_RPS || 10);
const NOTICE_RPS = Number(__ENV.P11_NOTICE_RPS || 10);
const DOC_RPS = Number(__ENV.P11_DOC_RPS || 20);
const DURATION = __ENV.P11_DURATION || '2m';
const ONLY = __ENV.P11_ONLY || '';
const EXPECT_CDN = __ENV.P11_EXPECT_CDN ? __ENV.P11_EXPECT_CDN === '1' : /\.vercel\.app$/.test(BASE_URL.replace(/^https?:\/\//, ''));
const RESULT_FILE = __ENV.RESULT_FILE || '../results/p11-public-local.json';

/** 50 distinct public queries: pages, help answers, legends, openings, the static index (plan §8.10). */
const QUERIES = [
  'pricing', 'bank', 'help', 'fair use', 'refund', 'cancel', 'trial', 'yearly', 'monthly', 'contact',
  'privacy', 'cookies', 'terms', 'licenses', 'stockfish', 'about', 'blog', 'coach', 'review', 'mistake',
  'puzzles', 'openings', 'legends', 'kasparov', 'topalov', 'karpov', 'morphy', 'anderssen', 'fischer', 'tal',
  'sicilian', 'french', 'caro', 'ruy lopez', 'italian', 'queens gambit', 'kings gambit', 'london', 'english', 'scandinavian',
  'endgame', 'middlegame', 'blunder', 'grading', 'accuracy', 'install', 'offline', 'sign in', 'password', 'membership',
];
/** Return-target paths (plan §8.3): public pages, app pages that never read a loader, and junk that answers 204. */
const RETURN_PATHS = [
  '/pricing', '/help', '/train', '/train/bank', '/home', '/games', '/play', '/legends', '/openings',
  '/play/legend/garry-kasparov-veselin-topalov-1999', '/review/abcdefgh', '/game/abcdefgh', '//evil.example', '/nope?x=1',
];
/** The documents (plan: `/` and `/pricing`). Both run Clerk's middleware: a Clerk DEVELOPMENT instance answers a
 * cookie-less client with its handshake redirect (307, `x-clerk-auth-status: handshake`), which is counted apart
 * (`document_clerk_handshake`), not as an error; `P11_DOCS=/about,/help,/blog` measures the static documents instead. */
const DOCS = (__ENV.P11_DOCS || '/,/pricing').split(',').map((d) => d.trim()).filter(Boolean);

const serverTotal = new Trend('server_total', true);
const errors = new Rate('p11_errors');
const searchHit = new Rate('search_cdn_hit');
const noticeHit = new Rate('notice_cdn_hit');
const docHit = new Rate('document_cdn_hit');
const docHandshake = new Rate('document_clerk_handshake');
const searchMiss = new Trend('search_miss_duration', true);

const arrival = (rate: number, exec: string, startTime: string): Scenario => ({
  executor: 'constant-arrival-rate',
  rate,
  timeUnit: '1s',
  duration: DURATION,
  preAllocatedVUs: Math.max(2, rate * 2),
  maxVUs: Math.max(4, rate * 4),
  exec,
  startTime,
});

const SCENARIOS: Record<string, Scenario> = {
  // Warm-up: each query once, so the measured window starts with a filled data cache and CDN.
  warmup: { executor: 'shared-iterations', vus: 5, iterations: QUERIES.length, exec: 'warm', maxDuration: '30s' },
  search: arrival(SEARCH_RPS, 'search', '30s'),
  return_target: arrival(RT_RPS, 'returnTarget', '30s'),
  notice: arrival(NOTICE_RPS, 'notice', '30s'),
  documents: arrival(DOC_RPS, 'documents', '30s'),
};

function selected(): Record<string, Scenario> {
  if (!ONLY) return SCENARIOS;
  const s = SCENARIOS[ONLY];
  if (!s || ONLY === 'warmup') throw new Error(`P11_ONLY=${ONLY}: one of search, return_target, notice, documents`);
  return ONLY === 'search' ? { warmup: SCENARIOS.warmup!, search: s } : { [ONLY]: { ...s, startTime: '0s' } };
}

export const options: Options = {
  scenarios: selected(),
  thresholds: {
    p11_errors: [{ threshold: 'rate<0.005', abortOnFail: true, delayAbortEval: '20s' }],
    search_miss_duration: [{ threshold: 'p(95)<250', abortOnFail: true, delayAbortEval: '30s' }],
    'http_req_duration{name:return_target}': ['p(95)<200'],
    'http_req_duration{name:notice}': ['p(95)<150'],
    'http_req_duration{name:document}': ['p(95)<400'],
    ...(EXPECT_CDN
      ? {
          search_cdn_hit: ['rate>0.9'],
          notice_cdn_hit: ['rate>0.9'],
          document_cdn_hit: ['rate>0.9'],
        }
      : {}),
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

const headers = (accept: string) => ({ accept, ...bypassHeaders() });
const cacheOf = (res: RefinedResponse<ResponseType>) => String(res.headers['X-Vercel-Cache'] || res.headers['x-vercel-cache'] || '');

function record(res: RefinedResponse<ResponseType>): void {
  const st = serverTiming(res.headers['Server-Timing'] || res.headers['server-timing']);
  if (st.total !== undefined) serverTotal.add(st.total);
}

/** No request may carry or receive a cookie on these public routes (plan §11: public-static, never Set-Cookie). */
function noCookie(res: RefinedResponse<ResponseType>): boolean {
  return !res.headers['Set-Cookie'] && !res.headers['set-cookie'];
}

export function warm(): void {
  const q = QUERIES[__ITER % QUERIES.length]!;
  http.get(`${BASE_URL}/api/search?q=${encodeURIComponent(q)}`, { headers: headers('application/json'), tags: { name: 'search_warmup' } });
}

export function search(): void {
  const q = QUERIES[(__VU * 7 + __ITER) % QUERIES.length]!;
  const res = http.get(`${BASE_URL}/api/search?q=${encodeURIComponent(q)}`, { headers: headers('application/json'), tags: { name: 'search' } });
  record(res);
  const cache = cacheOf(res);
  if (cache) searchHit.add(cache === 'HIT' || cache === 'STALE');
  if (!cache || cache === 'MISS') searchMiss.add(res.timings.duration);
  errors.add(
    !check(res, {
      'search 200': (r) => r.status === 200,
      'search envelope': (r) => Array.isArray((r.json() as { data?: { results?: unknown[] } }).data?.results),
      'search sets no cookie': noCookie,
    }),
  );
}

export function returnTarget(): void {
  const path = RETURN_PATHS[(__VU + __ITER) % RETURN_PATHS.length]!;
  const res = http.get(`${BASE_URL}/api/return-target?path=${encodeURIComponent(path)}`, { headers: headers('application/json'), tags: { name: 'return_target' } });
  record(res);
  errors.add(!check(res, { 'return-target 200 or 204': (r) => r.status === 200 || r.status === 204, 'return-target sets no cookie': noCookie }));
}

export function notice(): void {
  const res = http.get(`${BASE_URL}/api/system/notice`, { headers: headers('application/json'), tags: { name: 'notice' } });
  record(res);
  const cache = cacheOf(res);
  if (cache) noticeHit.add(cache === 'HIT' || cache === 'STALE');
  errors.add(!check(res, { 'notice 200': (r) => r.status === 200 }));
}

export function documents(): void {
  const path = DOCS[__ITER % DOCS.length]!;
  const res = http.get(`${BASE_URL}${path}`, { headers: headers('text/html'), tags: { name: 'document' }, redirects: 0 });
  const handshake = res.status >= 300 && res.status < 400 && String(res.headers['X-Clerk-Auth-Status'] || res.headers['x-clerk-auth-status'] || '') === 'handshake';
  docHandshake.add(handshake);
  if (handshake) return;
  const cache = cacheOf(res);
  if (cache) docHit.add(cache === 'HIT' || cache === 'STALE' || cache === 'PRERENDER');
  errors.add(!check(res, { 'document 200': (r) => r.status === 200, 'document is HTML': (r) => String(r.headers['Content-Type'] || '').includes('text/html') }));
}

type Summary = { metrics: Record<string, { values?: Record<string, number> }> };

export function handleSummary(summary: Summary): Record<string, string> {
  const v = (metric: string, stat: string) => summary.metrics[metric]?.values?.[stat];
  const fmt = (n: number | undefined, unit = 'ms') => (n === undefined || Number.isNaN(n) ? 'n/a' : `${n.toFixed(1)}${unit}`);
  const pct = (metric: string) => fmt((v(metric, 'rate') ?? NaN) * 100, '%');
  const text = [
    '',
    `Phase 11 public endpoints against ${BASE_URL}${ONLY ? ` (only ${ONLY})` : ''}${EXPECT_CDN ? '' : ' (no CDN: HIT shares reported, not asserted)'}`,
    `  /api/search p95              ${fmt(v('http_req_duration{name:search}', 'p(95)'))}; MISS p95 ${fmt(v('search_miss_duration', 'p(95)'))} (threshold 250ms)`,
    `  /api/search CDN HIT          ${pct('search_cdn_hit')} (threshold > 90%)`,
    `  /api/return-target p95       ${fmt(v('http_req_duration{name:return_target}', 'p(95)'))} (threshold 200ms)`,
    `  /api/system/notice p95       ${fmt(v('http_req_duration{name:notice}', 'p(95)'))} (threshold 150ms); HIT ${pct('notice_cdn_hit')}`,
    `  documents ${DOCS.join(' ')} p95 ${fmt(v('http_req_duration{name:document}', 'p(95)'))} (threshold 400ms); HIT ${pct('document_cdn_hit')}; Clerk handshake ${pct('document_clerk_handshake')}`,
    `  server total (Server-Timing) p95 ${fmt(v('server_total', 'p(95)'))}`,
    `  errors                       ${pct('p11_errors')} (threshold < 0.5%)`,
    `  summary JSON                 ${RESULT_FILE}`,
    '',
  ].join('\n');
  return { stdout: text, [RESULT_FILE]: JSON.stringify(summary, null, 2) };
}

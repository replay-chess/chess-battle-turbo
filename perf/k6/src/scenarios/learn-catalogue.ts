/**
 * The public Learn catalogue crawl (phase-08 plan §9.1, §9.6 "k6 scenarios", §12.7; DoD P8a "the k6 crawl shows
 * ≥ 95 % HIT and 0 Neon queries"). Dev only, once per sub-phase sign-off, never nightly.
 *
 * 20 VUs walk the three Learn sitemaps (sitemap-legends.xml, sitemap-positions.xml, sitemap-openings.xml: the ~3,800
 * indexable URLs) plus the four index pages and the CAT-* JSON the pages and islands read, at most 1,000 iterations
 * each and never more than 20,000 requests in all (≈ 2 % of the Hobby month's 1M CDN requests). Pass:
 *   cdn_hit_rate (x-vercel-cache HIT among the second half's page and CAT-* responses) ≥ 95 %   (abortOnFail)
 *   cat_dbq_zero (CAT-* responses whose Server-Timing says dbq;desc="0")             = 100 %
 *   cat_no_cookie (CAT-* and page responses without Set-Cookie)                       = 100 %
 *   learn_errors (anything but 200 on a sitemap URL)                                   = 0
 *   http_req_duration{kind:page} p95 ≤ 100 ms for HITs (edge TTFB, §9.1)
 * The Neon side (0 queries during the crawl) is read from the Neon dev branch's query log before and after the run
 * (scripts/qa/post-deploy/learn-cache.ts prints the window; stage B).
 *
 * Env:
 *   WEB_APP_URL                       default: the replay-chess-dev URL (never production)
 *   LEARN_VUS, LEARN_ITERATIONS       override 20 / 1000 per VU (a local smoke: LEARN_VUS=2 LEARN_ITERATIONS=20)
 *   LEARN_MAX_REQUESTS                default 20000 (the budget cap; the run stops issuing requests past it)
 *   RESULT_FILE                       JSON summary (default ../results/p08-learn-catalogue-local.json; stage B names it
 *                                     p08-learn-catalogue-<sha>.json, TST X18)
 *   VERCEL_AUTOMATION_BYPASS_SECRET   when the dev deployment is protected
 *
 *   cd perf/k6 && pnpm run build && k6 run dist/learn-catalogue.js
 */
import { check, fail } from 'k6';
import exec from 'k6/execution';
import http from 'k6/http';
import { Counter, Rate, Trend } from 'k6/metrics';
import type { Options } from 'k6/options';
import { bypassHeaders } from '../lib/clerk-sessions';

declare const __ENV: Record<string, string | undefined>;

const BASE_URL = (__ENV.WEB_APP_URL || 'https://replay-chess-dev-replaychess007-1069.vercel.app').replace(/\/$/, '');
const VUS = Number(__ENV.LEARN_VUS || 20);
const ITERATIONS = Number(__ENV.LEARN_ITERATIONS || 1000);
const MAX_REQUESTS = Number(__ENV.LEARN_MAX_REQUESTS || 20_000);
const RESULT_FILE = __ENV.RESULT_FILE || '../results/p08-learn-catalogue-local.json';

const SITEMAPS = ['/sitemap-legends.xml', '/sitemap-positions.xml', '/sitemap-openings.xml'];
const INDEX_PAGES = ['/legends', '/legends/positions', '/openings', '/learn/legends', '/learn/openings'];
const CAT_READS = [
  '/api/legends',
  '/api/openings',
  '/api/openings?q=c50',
  '/api/openings/italian-game',
  '/api/openings/index?family=c',
  '/api/positions?collection=legend-practice',
  '/api/positions?collection=legend:paul-morphy',
  '/api/positions/kasparov-topalov-1999',
];

const hitRate = new Rate('cdn_hit_rate');
const dbqZero = new Rate('cat_dbq_zero');
const noCookie = new Rate('cat_no_cookie');
const errors = new Rate('learn_errors');
const hitTtfb = new Trend('hit_ttfb', true);
const requests = new Counter('learn_requests');

export const options: Options = {
  scenarios: {
    crawl: { executor: 'per-vu-iterations', vus: VUS, iterations: ITERATIONS, maxDuration: '20m', exec: 'crawl' },
  },
  thresholds: {
    cdn_hit_rate: [{ threshold: 'rate>=0.95', abortOnFail: true, delayAbortEval: '60s' }],
    cat_dbq_zero: ['rate==1'],
    cat_no_cookie: ['rate==1'],
    learn_errors: ['rate==0'],
    hit_ttfb: ['p(95)<=100'],
    checks: ['rate>0.99'],
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

type Data = { urls: string[] };

/** `<loc>https://www.playchess.tech/legends/x</loc>` → `/legends/x` (the crawl stays on BASE_URL). */
export function sitemapPaths(xml: string): string[] {
  const out: string[] = [];
  for (const m of xml.matchAll(/<loc>([^<]+)<\/loc>/g)) {
    const loc = m[1]!.trim();
    const path = loc.replace(/^https?:\/\/[^/]+/, '') || '/';
    out.push(path);
  }
  return out;
}

export function setup(): Data {
  const urls: string[] = [...INDEX_PAGES, ...CAT_READS];
  for (const s of SITEMAPS) {
    const res = http.get(`${BASE_URL}${s}`, { headers: bypassHeaders(), tags: { name: 'sitemap' } });
    if (res.status !== 200) fail(`${s} answered ${res.status}: is LEARN_PUBLIC_V3 on for this deployment?`);
    urls.push(...sitemapPaths(String(res.body)));
  }
  console.log(`[learn-catalogue] ${urls.length} URLs against ${BASE_URL}; ≤ ${MAX_REQUESTS} requests`);
  return { urls };
}

export function crawl(data: Data): void {
  // The budget cap counts every VU's requests: the global iteration index is the request number.
  const n = exec.scenario.iterationInTest;
  if (n >= MAX_REQUESTS) return;
  const path = data.urls[n % data.urls.length]!;
  const cat = path.startsWith('/api/');
  const res = http.get(`${BASE_URL}${path}`, { headers: { ...bypassHeaders(), Accept: cat ? 'application/json' : 'text/html' }, tags: { name: cat ? 'cat' : 'page', kind: cat ? 'cat' : 'page' }, redirects: 0 });
  requests.add(1);
  errors.add(res.status !== 200);
  const cache = String(res.headers['X-Vercel-Cache'] || res.headers['x-vercel-cache'] || '');
  // The first pass over the URL list warms the edge: HITs are counted from the second half of the run on.
  const secondHalf = n >= Math.min(MAX_REQUESTS, VUS * ITERATIONS) / 2;
  if (secondHalf) hitRate.add(cache === 'HIT');
  if (cache === 'HIT') hitTtfb.add(res.timings.waiting);
  noCookie.add(!res.headers['Set-Cookie'] && !res.headers['set-cookie']);
  if (cat) dbqZero.add(/dbq;desc="0"/.test(String(res.headers['Server-Timing'] || res.headers['server-timing'] || '')));
  check(res, {
    '200': (r) => r.status === 200,
    'a cache tag': (r) => Boolean(r.headers['Vercel-Cache-Tag'] || r.headers['vercel-cache-tag'] || !cat),
  });
}

type Summary = { metrics: Record<string, { values?: Record<string, number> }> };

export function handleSummary(summary: Summary): Record<string, string> {
  const v = (metric: string, stat: string) => summary.metrics[metric]?.values?.[stat];
  const pct = (n: number | undefined) => (n === undefined || Number.isNaN(n) ? 'n/a' : `${(n * 100).toFixed(1)}%`);
  const ms = (n: number | undefined) => (n === undefined || Number.isNaN(n) ? 'n/a' : `${n.toFixed(1)}ms`);
  const text = [
    '',
    `Learn catalogue crawl against ${BASE_URL}`,
    `  requests          ${v('learn_requests', 'count') ?? 0} (cap ${MAX_REQUESTS})`,
    `  CDN HIT (2nd half) ${pct(v('cdn_hit_rate', 'rate'))} (threshold 95%)`,
    `  HIT TTFB p95      ${ms(v('hit_ttfb', 'p(95)'))} (threshold 100ms)`,
    `  CAT dbq=0         ${pct(v('cat_dbq_zero', 'rate'))} (threshold 100%)`,
    `  no Set-Cookie     ${pct(v('cat_no_cookie', 'rate'))} (threshold 100%)`,
    `  errors            ${pct(v('learn_errors', 'rate'))} (threshold 0%)`,
    `  summary JSON      ${RESULT_FILE}`,
    '',
  ].join('\n');
  return { stdout: text, [RESULT_FILE]: JSON.stringify(summary, null, 2) };
}

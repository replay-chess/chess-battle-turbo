/**
 * Phase 13 `boot-cold` (phase-13 plan §9.5, §12.7; OPT §2.1 "Cold"; QA package): the first request of 50 visitors at once
 * after the deployment sat idle, so every function instance (and Neon) starts cold. Pass: the first request p99 ≤ 2.5 s.
 *
 * Target: the rehearsal lane `https://next.playchess.tech` (R#2) after 10 idle minutes, or the dev deployment, or a local
 * `next start`. NEVER live production: the scenario refuses www.playchess.tech and the apex. Wait 10 minutes with no
 * traffic before the run (no warm-up request here: one would warm the instances this run measures).
 *
 * The lane 404s anyone who is not allow-listed, and a 404 from the gate is served without a function, so the visitors
 * carry an allow-listed session: BOOT_TOKENS, comma-separated fresh Clerk session JWTs of the smoke account (production
 * instance on the lane; mint them right before the run, a JWT lives 60 s and the run takes seconds). Each VU sends one
 * request with `__session` and `__client_uat` cookies. On the dev deployment or a local build the tokens are optional:
 * without them only public documents make sense (BOOT_PATHS=/,/pricing,/legends).
 *
 * Env:
 *   WEB_APP_URL       required (https://next.playchess.tech, the dev URL, or http://localhost:<port>)
 *   BOOT_TOKENS       session JWTs (never printed; the summary keeps no request headers)
 *   BOOT_PATHS        comma-separated, assigned round-robin to the VUs (default /home,/api/me,/games,/train,/pricing)
 *   BOOT_VUS          default 50
 *   BOOT_P99_MS       default 2500
 *   VERCEL_AUTOMATION_BYPASS_SECRET   for a protected dev deployment
 *   RESULT_FILE       default ../results/p13-boot-cold-local.json (rehearsal: p13-boot-cold-<sha>.json;
 *                     `pnpm exec tsx perf/compare.ts --phase 13` compares it with the previous run)
 *
 *   cd perf/k6 && pnpm run build && WEB_APP_URL=https://next.playchess.tech BOOT_TOKENS=… k6 run dist/boot-cold.js
 */
import { check, fail } from 'k6';
import encoding from 'k6/encoding';
import http from 'k6/http';
import { Rate, Trend } from 'k6/metrics';
import type { Options } from 'k6/options';
import { bypassHeaders, list, serverTiming } from '../lib/clerk-sessions';

declare const __ENV: Record<string, string | undefined>;
declare const __VU: number;

const BASE_URL = (__ENV.WEB_APP_URL || '').replace(/\/$/, '');
const VUS = Number(__ENV.BOOT_VUS || 50);
const P99_MS = Number(__ENV.BOOT_P99_MS || 2500);
const PATHS = (__ENV.BOOT_PATHS || '/home,/api/me,/games,/train,/pricing').split(',').map((p) => p.trim()).filter(Boolean);
const RESULT_FILE = __ENV.RESULT_FILE || '../results/p13-boot-cold-local.json';
/** Live production hosts: never a load target (perf/README.md). */
const LIVE_HOSTS = new Set(['www.playchess.tech', 'playchess.tech']);

const firstRequest = new Trend('first_request_duration', true);
const serverTotal = new Trend('server_total', true);
const errors = new Rate('boot_cold_errors');

export const options: Options = {
  scenarios: {
    boot_cold: { executor: 'per-vu-iterations', vus: VUS, iterations: 1, maxDuration: '2m', exec: 'firstVisit' },
  },
  thresholds: {
    first_request_duration: [{ threshold: `p(99)<${P99_MS}`, abortOnFail: false }],
    boot_cold_errors: [{ threshold: 'rate<0.01', abortOnFail: false }],
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

/** The host of a URL, without k6's URL class (not every k6 build has it). */
export function hostOf(url: string): string {
  return (/^https?:\/\/([^/:?#]+)/i.exec(url)?.[1] || '').toLowerCase();
}

/** `iat` of a session JWT, for the `__client_uat` cookie Clerk compares it with (0 when unreadable). */
export function issuedAt(jwt: string): number {
  try {
    const payload = jwt.split('.')[1] || '';
    return Number((JSON.parse(encoding.b64decode(payload, 'rawurl', 's')) as { iat?: number }).iat) || 0;
  } catch {
    return 0;
  }
}

export function setup(): { tokens: string[] } {
  if (!BASE_URL) fail('Set WEB_APP_URL (the rehearsal lane, the dev deployment or a local build)');
  if (LIVE_HOSTS.has(hostOf(BASE_URL))) fail('boot-cold never runs against live production (perf/README.md)');
  if (!PATHS.length) fail('BOOT_PATHS is empty');
  const tokens = list('BOOT_TOKENS');
  if (hostOf(BASE_URL) === 'next.playchess.tech' && !tokens.length) fail('The lane 404s anonymous visitors: pass BOOT_TOKENS (allow-listed sessions)');
  return { tokens };
}

export function firstVisit(data: { tokens: string[] }): void {
  const path = PATHS[(__VU - 1) % PATHS.length]!;
  const token = data.tokens.length ? data.tokens[(__VU - 1) % data.tokens.length]! : '';
  const headers: Record<string, string> = {
    ...bypassHeaders(),
    accept: path.startsWith('/api/') ? 'application/json' : 'text/html',
    ...(token ? { cookie: `__session=${token}; __client_uat=${issuedAt(token)}` } : {}),
  };
  const res = http.get(`${BASE_URL}${path}`, { headers, redirects: 0, tags: { name: 'first' } });
  firstRequest.add(res.timings.duration);
  const total = serverTiming(String(res.headers['Server-Timing'] || '')).total;
  if (total !== undefined) serverTotal.add(total);
  errors.add(!check(res, { 'first request 200': (r) => r.status === 200 }));
}

type Summary = { metrics: Record<string, { values?: Record<string, number> }> };

export function handleSummary(summary: Summary): Record<string, string> {
  const v = (metric: string, stat: string) => summary.metrics[metric]?.values?.[stat];
  const fmt = (n: number | undefined, unit = 'ms') => (n === undefined || Number.isNaN(n) ? 'n/a' : `${n.toFixed(1)}${unit}`);
  const text = [
    '',
    `Phase 13 boot-cold against ${BASE_URL} (${VUS} visitors, one request each: ${PATHS.join(' ')})`,
    `  first request p99            ${fmt(v('first_request_duration', 'p(99)'))} (threshold ${P99_MS}ms); p95 ${fmt(v('first_request_duration', 'p(95)'))}; max ${fmt(v('first_request_duration', 'max'))}`,
    `  server total (Server-Timing) p95 ${fmt(v('server_total', 'p(95)'))} (dev/local builds only)`,
    `  errors                       ${fmt((v('boot_cold_errors', 'rate') ?? NaN) * 100, '%')} (threshold < 1%)`,
    `  summary JSON                 ${RESULT_FILE}`,
    '',
  ].join('\n');
  return { stdout: text, [RESULT_FILE]: JSON.stringify(summary, null, 2) };
}

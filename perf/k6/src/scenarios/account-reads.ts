/**
 * The P10 member read mix (phase-10 plan §9.7 `account-reads.ts`, §9.5 "PLY-1/3/4 server time", §12.10; testing X18).
 * Dev only (or a local `next start`), never production; before a dev run check the replay-chess-dev usage page and
 * skip above 60 % of any Hobby quota.
 *
 * `ACCT_VUS` VUs (50) for `ACCT_DURATION` (3m), each a signed-in member looking at another member's profile and their
 * own settings, every 1–2 s one of:
 *   PLY-1  GET /api/players/{u}                        the public body (CDN on Vercel; a MISS locally)
 *   PLY-7  GET /api/players/{u}/me                     the viewer bits (private, no-store)
 *   PLY-3  GET /api/players/{u}/games                  page 1, then page 1 with two filters (result + pool)
 *   PLY-4  GET /api/players/{u}/stats?pool=blitz
 *   BIL-3  GET /api/billing/membership                 with If-None-Match after the first answer (304s)
 *   ME-3a  GET /api/me/preferences                     with If-None-Match after the first answer (304s)
 * Pass: account_read (each app request's duration; Clerk's token calls are not app reads) p95 < 200 ms in all
 * (abortOnFail) and per name, account_errors < 0.5 %. Server-Timing `total` is recorded per name as server_total.
 *
 * Env:
 *   WEB_APP_URL, CLERK_SECRET_KEY (sk_test_…), VERCEL_AUTOMATION_BYPASS_SECRET    as accounts.ts
 *   ACCT_CLERK_USER_IDS | ACCT_USER_EMAILS | ACCT_TOKENS   the viewing members (pool users; any persona)
 *   ACCT_PLAYERS                       the profiles looked at, comma-separated handles (p10a_01,p10r_02,…: the p10-profile
 *                                      and p10-rival personas' handles; public members)
 *   ACCT_VUS, ACCT_DURATION            override 50 / 3m (local smoke: ACCT_VUS=4 ACCT_DURATION=30s)
 *   RESULT_FILE                        default ../results/p10-account-reads-local.json (dev: p10-account-reads-<sha>.json)
 *
 *   cd perf/k6 && pnpm run build && CLERK_SECRET_KEY=sk_test_… ACCT_USER_EMAILS=<pool logins> ACCT_PLAYERS=p10a_01 \
 *     k6 run dist/account-reads.js
 */
import { check, fail, sleep } from 'k6';
import http from 'k6/http';
import { Rate, Trend } from 'k6/metrics';
import type { Options } from 'k6/options';
import { bypassHeaders, closeSessions, currentToken, list, mint, openSessions, serverTiming, type ClerkSetup } from '../lib/clerk-sessions';

declare const __ENV: Record<string, string | undefined>;
declare const __VU: number;
declare const __ITER: number;

const BASE_URL = (__ENV.WEB_APP_URL || 'https://replay-chess-dev-replaychess007-1069.vercel.app').replace(/\/$/, '');
const VUS = Number(__ENV.ACCT_VUS || 50);
const DURATION = __ENV.ACCT_DURATION || '3m';
const RESULT_FILE = __ENV.RESULT_FILE || '../results/p10-account-reads-local.json';
const NAMES = ['ply1', 'ply7', 'ply3', 'ply3_filtered', 'ply4', 'bil3', 'prefs'] as const;
type Name = (typeof NAMES)[number];

const readDuration = new Trend('account_read', true);
const serverTotal = new Trend('server_total', true);
const errors = new Rate('account_errors');
const notModified = new Rate('not_modified_rate');

export const options: Options = {
  scenarios: { reads: { executor: 'constant-vus', vus: VUS, duration: DURATION, exec: 'reads' } },
  thresholds: {
    account_read: [{ threshold: 'p(95)<200', abortOnFail: true, delayAbortEval: '30s' }],
    ...Object.fromEntries(NAMES.map((n) => [`account_read{name:${n}}`, ['p(95)<200']])),
    account_errors: ['rate<0.005'],
    checks: ['rate>0.99'],
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

type Data = { clerk: ClerkSetup; players: string[] };

export function setup(): Data {
  const players = list('ACCT_PLAYERS');
  if (!players.length) fail('Set ACCT_PLAYERS to the handles of public members (the p10-profile / p10-rival personas)');
  const clerk = openSessions('ACCT', 50);
  const warm = clerk.mode === 'tokens' ? clerk.tokens[0]! : mint(clerk.sessionIds[0]!);
  for (const u of players) {
    const res = http.get(`${BASE_URL}/api/players/${encodeURIComponent(u)}`, { headers: { ...bypassHeaders(), Authorization: `Bearer ${warm}` }, tags: { name: 'warmup' } });
    if (res.status !== 200) fail(`GET /api/players/${u} answered ${res.status}: is it a public member's handle?`);
  }
  return { clerk, players };
}

export function teardown(data: Data): void {
  closeSessions(data.clerk);
}

// Per-VU validators of the private-etag reads.
const etags: Partial<Record<Name, string>> = {};

function get(name: Name, path: string, token: string, conditional: boolean): void {
  const headers: Record<string, string> = { ...bypassHeaders(), Authorization: `Bearer ${token}`, Accept: 'application/json' };
  const etag = etags[name];
  if (conditional && etag) headers['If-None-Match'] = etag;
  const res = http.get(`${BASE_URL}${path}`, { headers, tags: { name } });
  readDuration.add(res.timings.duration, { name });
  const t = serverTiming(res.headers['Server-Timing']);
  if (t.total !== undefined) serverTotal.add(t.total, { name });
  const ok = res.status === 200 || (conditional && res.status === 304);
  errors.add(!ok);
  if (!ok) console.warn(`${name} ${path.replace(/\/api\/players\/[^/?]+/, '/api/players/{u}')} answered ${res.status}`);
  if (conditional && etag) notModified.add(res.status === 304);
  const tag = res.headers['Etag'] || res.headers['ETag'];
  if (conditional && res.status === 200 && tag) etags[name] = String(tag);
  check(res, { [`${name} 200${conditional ? '/304' : ''}`]: () => ok });
}

export function reads(data: Data): void {
  const token = currentToken(data.clerk);
  const u = encodeURIComponent(data.players[(__VU + __ITER) % data.players.length]!);
  switch (__ITER % 7) {
    case 0:
      get('ply1', `/api/players/${u}`, token, false);
      break;
    case 1:
      get('ply7', `/api/players/${u}/me`, token, false);
      break;
    case 2:
      get('ply3', `/api/players/${u}/games`, token, false);
      break;
    case 3:
      get('ply3_filtered', `/api/players/${u}/games?result=win&pool=blitz`, token, false);
      break;
    case 4:
      get('ply4', `/api/players/${u}/stats?pool=blitz`, token, false);
      break;
    case 5:
      get('bil3', '/api/billing/membership', token, true);
      break;
    default:
      get('prefs', '/api/me/preferences', token, true);
  }
  sleep(1 + Math.random());
}

type Summary = { metrics: Record<string, { values?: Record<string, number> }> };

export function handleSummary(summary: Summary): Record<string, string> {
  const v = (metric: string, stat: string) => summary.metrics[metric]?.values?.[stat];
  const fmt = (n: number | undefined, unit = 'ms') => (n === undefined || Number.isNaN(n) ? 'n/a' : `${n.toFixed(1)}${unit}`);
  const rows = NAMES.map((n) => `  ${n.padEnd(14)} client p95 ${fmt(v(`account_read{name:${n}}`, 'p(95)'))}  server p95 ${fmt(v(`server_total{name:${n}}`, 'p(95)'))}`);
  const text = [
    '',
    `P10 account reads against ${BASE_URL} (${VUS} VUs, ${DURATION}); threshold p95 < 200 ms per name`,
    `  all reads      client p95 ${fmt(v('account_read', 'p(95)'))}`,
    ...rows,
    `  304 on repeats ${fmt((v('not_modified_rate', 'rate') ?? NaN) * 100, '%')}`,
    `  errors         ${fmt((v('account_errors', 'rate') ?? NaN) * 100, '%')} (threshold < 0.5%)`,
    `  summary JSON   ${RESULT_FILE}`,
    '',
  ].join('\n');
  // The committed result holds metrics only: never the setup data (Clerk session ids, handles).
  const { setup_data: _setup, ...kept } = summary as Summary & { setup_data?: unknown };
  void _setup;
  return { stdout: text, [RESULT_FILE]: JSON.stringify(kept, null, 2) };
}

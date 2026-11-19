/**
 * Coach context reads (phase-07 plan §12.7 "Context reads", §9; CO-1 `GET /api/coach/context`).
 *
 * A constant arrival rate of COACH_CONTEXT_RATE (30/s) for COACH_CONTEXT_DURATION (3m): 80 % game threads
 * (`scope=game&gameRef=<an analysed game of the member>`), 20 % the general thread (`scope=general`). CO-1 is one
 * read of at most 4 statements (WEB/test/integration/coach-query-budget.int.test.ts); it never calls a model.
 * Pass:
 *   http_req_duration{name:context_game}     p95 < 150 ms
 *   http_req_duration{name:context_general}  p95 < 150 ms
 *   context_errors = 0 (a non-200, or a body without `quota` / `messages`), checks > 99 %
 * `server_total` (Server-Timing, when the route sends one) is recorded per name for the record.
 *
 * Env:
 *   WEB_APP_URL, CLERK_SECRET_KEY (sk_test_…), VERCEL_AUTOMATION_BYPASS_SECRET   as train-session.ts
 *   COACH_CLERK_USER_IDS | COACH_USER_EMAILS | COACH_TOKENS   members with analysed games (the P3 review seed)
 *   COACH_CONTEXT_RATE, COACH_CONTEXT_DURATION, COACH_CONTEXT_VUS (preallocated, 30)
 *   RESULT_FILE                                               default ../results/p07-coach-context-local.json
 * Never production; before a dev run check the replay-chess-dev usage page and skip above 60 % of any Hobby quota.
 *
 *   cd perf/k6 && pnpm run build && CLERK_SECRET_KEY=sk_test_… COACH_USER_EMAILS=<members> k6 run dist/coach-context.js
 */
import { check, fail } from 'k6';
import http from 'k6/http';
import { Rate, Trend } from 'k6/metrics';
import type { Options } from 'k6/options';
import { bypassHeaders, closeSessions, currentToken, mint, openSessions, serverTiming, type ClerkSetup } from '../lib/clerk-sessions';

declare const __ENV: Record<string, string | undefined>;
declare const __VU: number;

const BASE_URL = (__ENV.WEB_APP_URL || 'https://replay-chess-dev-replaychess007-1069.vercel.app').replace(/\/$/, '');
const RATE = Number(__ENV.COACH_CONTEXT_RATE || 30);
const DURATION = __ENV.COACH_CONTEXT_DURATION || '3m';
const VUS = Number(__ENV.COACH_CONTEXT_VUS || 30);
const RESULT_FILE = __ENV.RESULT_FILE || '../results/p07-coach-context-local.json';
const GENERAL_SHARE = 0.2;

const serverTotal = new Trend('server_total', true);
const errors = new Rate('context_errors');

export const options: Options = {
  scenarios: {
    context: {
      executor: 'constant-arrival-rate',
      exec: 'context',
      rate: RATE,
      timeUnit: '1s',
      duration: DURATION,
      preAllocatedVUs: VUS,
      maxVUs: VUS * 2,
    },
  },
  thresholds: {
    'http_req_duration{name:context_game}': ['p(95)<150'],
    'http_req_duration{name:context_general}': ['p(95)<150'],
    context_errors: ['rate==0'],
    checks: ['rate>0.99'],
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

type Setup = { clerk: ClerkSetup; games: string[][] };
type GameRow = { ref: string; analysisStatus: string };

function headers(jwt: string): Record<string, string> {
  return { ...bypassHeaders(), Authorization: `Bearer ${jwt}` };
}

export function setup(): Setup {
  const clerk = openSessions('COACH', VUS);
  const jwts = clerk.mode === 'tokens' ? clerk.tokens : clerk.sessionIds.map((id) => mint(id));
  const games = jwts.map((jwt) => {
    const res = http.get(`${BASE_URL}/api/me/games`, { headers: headers(jwt), tags: { name: 'setup' } });
    if (res.status !== 200) fail(`GET /api/me/games answered ${res.status}: is the member entitled?`);
    const refs = ((res.json() as { data?: GameRow[] }).data ?? []).filter((g) => g.analysisStatus === 'done').map((g) => g.ref);
    if (!refs.length) fail('a member has no analysed game: load the P3 review seed for it first');
    // Warm each route once (a cold lambda is not what this scenario measures).
    http.get(`${BASE_URL}/api/coach/context?scope=game&gameRef=${encodeURIComponent(refs[0]!)}`, { headers: headers(jwt), tags: { name: 'warmup' } });
    return refs.slice(0, 10);
  });
  const warm = http.get(`${BASE_URL}/api/coach/context?scope=general`, { headers: headers(jwts[0]!), tags: { name: 'warmup' } });
  if (warm.status === 404) fail('CO-1 answered 404: the `coach` flag is off for this member on the target');
  return { clerk, games };
}

export function context(data: Setup): void {
  const jwt = currentToken(data.clerk);
  const refs = data.games[(__VU - 1) % data.games.length]!;
  const general = Math.random() < GENERAL_SHARE;
  const name = general ? 'context_general' : 'context_game';
  const query = general ? 'scope=general' : `scope=game&gameRef=${encodeURIComponent(refs[Math.floor(Math.random() * refs.length)]!)}`;
  const res = http.get(`${BASE_URL}/api/coach/context?${query}`, { headers: headers(jwt), tags: { name } });
  let ok = res.status === 200;
  if (ok) {
    const body = res.json() as { data?: { quota?: unknown; messages?: unknown } };
    ok = Boolean(body.data && body.data.quota && Array.isArray(body.data.messages));
  }
  errors.add(!ok, { name });
  check(res, { 'context: 200 with quota and messages': () => ok });
  const st = serverTiming(res.headers['Server-Timing']);
  if (st.total !== undefined) serverTotal.add(st.total, { name });
}

export function teardown(data: Setup): void {
  closeSessions(data.clerk);
}

type Metric = { values: Record<string, number> };
export function handleSummary(summary: { metrics: Record<string, Metric | undefined> }): Record<string, string> {
  const m = summary.metrics;
  const p95 = (name: string) => m[name]?.values['p(95)'];
  const fmt = (x: number | undefined) => (x === undefined ? 'n/a' : `${x.toFixed(1)} ms`);
  const lines = [
    `GET /api/coach/context against ${BASE_URL} — ${RATE}/s for ${DURATION}`,
    `  game thread     p95 ${fmt(p95('http_req_duration{name:context_game}'))} (< 150)`,
    `  general thread  p95 ${fmt(p95('http_req_duration{name:context_general}'))} (< 150)`,
    `  errors          ${((m.context_errors?.values.rate ?? 0) * 100).toFixed(2)} %`,
  ];
  return { stdout: `${lines.join('\n')}\n`, [RESULT_FILE]: JSON.stringify(summary, null, 2) };
}

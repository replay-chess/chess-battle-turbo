/**
 * The member Learn writes (phase-08 plan §9.1 rows LRN-2, LRN-3, PLAY-1 legend; §9.6 "k6 scenarios" `learn-writes.ts`;
 * §12.7). Dev only, with synthetic members from the E2E pool (the Clerk development instance), for 2 minutes:
 *   LRN-2  POST /api/learn/lessons/morphy-opera-game/progress   20 rps   server_total p95 ≤ 150 ms   (abortOnFail)
 *   LRN-3  POST /api/learn/openings/italian-game/drill            5 rps   server_total p95 ≤ 250 ms   (abortOnFail)
 *   PLAY-1 POST /api/games {mode: LEGEND_BOT, legend_position}     5 rps   server_total p95 ≤ 300 ms   (abortOnFail)
 * and `learn_write_errors` (anything but 200/201) = 0. Server time is the P1 wrapper's `Server-Timing: total`.
 *
 * Each LRN-2 call is a new run (`runId`) of the Opera Game lesson: start + a position + the first checkpoint, the
 * player's batch shape (§8.7); each LRN-3 call is a new drill attempt (`clientAttemptId`), so both are real writes,
 * not idempotent replays. PLAY-1 rotates the practice set's five positions; a member's unstarted legend game of the
 * same position is reused by design (§7.3), and P2's durable `create-game` limiter allows 20 creates per member per
 * 600 s, so 5 rps for 2 min needs ≥ 30 members (LEARN_USER_EMAILS) for 0 % 429s: the run reports 429s separately
 * (`play_limited`) and fails above 1 %.
 *
 * Env:
 *   WEB_APP_URL                         default: the replay-chess-dev URL (never production)
 *   CLERK_SECRET_KEY                    the Clerk development instance's secret key (sk_test_…)
 *   LEARN_CLERK_USER_IDS | LEARN_USER_EMAILS | LEARN_TOKENS   members with `learn-v3` on (the E2E pool on dev)
 *   LEARN_DURATION                      default 2m; LRN2_RPS / LRN3_RPS / PLAY1_RPS override 20 / 5 / 5
 *   LESSON_CONTENT_VERSION              the Opera lesson's contentVersion (default: read from a 409 in setup)
 *   RESULT_FILE                         JSON summary (default ../results/p08-learn-writes-local.json; stage B names it
 *                                       p08-learn-writes-<sha>.json, TST X18)
 *   VERCEL_AUTOMATION_BYPASS_SECRET     when the dev deployment is protected
 *
 *   cd perf/k6 && pnpm run build && CLERK_SECRET_KEY=sk_test_… LEARN_USER_EMAILS=<pool members> k6 run dist/learn-writes.js
 */
import { check, fail } from 'k6';
import http, { type RefinedResponse, type ResponseType } from 'k6/http';
import { Rate, Trend } from 'k6/metrics';
import type { Options } from 'k6/options';
import { bypassHeaders, closeSessions, currentToken, openSessions, serverTiming, type ClerkSetup } from '../lib/clerk-sessions';

declare const __ENV: Record<string, string | undefined>;

const BASE_URL = (__ENV.WEB_APP_URL || 'https://replay-chess-dev-replaychess007-1069.vercel.app').replace(/\/$/, '');
const DURATION = __ENV.LEARN_DURATION || '2m';
const RESULT_FILE = __ENV.RESULT_FILE || '../results/p08-learn-writes-local.json';
const LESSON = 'morphy-opera-game';
const OPENING = 'italian-game';
const PRACTICE = ['kasparov-topalov-1999', 'byrne-fischer-1956', 'anderssen-kieseritzky-1851', 'topalov-shirov-1998', 'opera-game'];

const serverTotal = new Trend('server_total', true);
const errors = new Rate('learn_write_errors');
const limited = new Rate('play_limited');

const rate = (name: string, def: number) => Number(__ENV[name] || def);
const arrival = (exec: string, rps: number) => ({
  executor: 'constant-arrival-rate' as const,
  rate: rps,
  timeUnit: '1s',
  duration: DURATION,
  preAllocatedVUs: Math.max(2, rps * 2),
  maxVUs: rps * 6,
  exec,
});

export const options: Options = {
  scenarios: {
    lrn2: arrival('lessonProgress', rate('LRN2_RPS', 20)),
    lrn3: arrival('openingDrill', rate('LRN3_RPS', 5)),
    play1: arrival('legendCreate', rate('PLAY1_RPS', 5)),
  },
  thresholds: {
    'server_total{name:lrn2}': [{ threshold: 'p(95)<=150', abortOnFail: true, delayAbortEval: '30s' }],
    'server_total{name:lrn3}': [{ threshold: 'p(95)<=250', abortOnFail: true, delayAbortEval: '30s' }],
    'server_total{name:play1}': [{ threshold: 'p(95)<=300', abortOnFail: true, delayAbortEval: '30s' }],
    learn_write_errors: ['rate==0'],
    play_limited: ['rate<0.01'],
    checks: ['rate>0.99'],
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

type Data = { clerk: ClerkSetup; contentVersion: number };

function uuid(): string {
  // RFC 4122 v4 from Math.random (as train-session.ts: k6 has no crypto.randomUUID in every build).
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

function headers(data: Data, extra: Record<string, string> = {}): Record<string, string> {
  return { ...bypassHeaders(), Authorization: `Bearer ${currentToken(data.clerk)}`, 'Content-Type': 'application/json', Accept: 'application/json', ...extra };
}

const lessonRun = (contentVersion: number) => ({
  runId: uuid(),
  events: [
    { type: 'start', seq: 1, resume: false, contentVersion },
    { type: 'position', seq: 2, ply: 22 },
    { type: 'checkpoint', seq: 3, ply: 25, result: 'first_try' },
  ],
});

export function setup(): Data {
  const clerk = openSessions('LEARN', 60);
  let contentVersion = Number(__ENV.LESSON_CONTENT_VERSION || 0);
  if (!contentVersion) {
    // The lesson's current version, from the server's own 409 conflict {reason: content_version_mismatch}.
    const probe = http.post(`${BASE_URL}/api/learn/lessons/${LESSON}/progress`, JSON.stringify(lessonRun(999_999)), { headers: headers({ clerk, contentVersion: 0 }), tags: { name: 'setup' } });
    if (probe.status === 404) fail('LRN-2 answered 404: is learn-v3 on for these members, and is the Opera lesson published?');
    if (probe.status !== 409) fail(`LRN-2 probe answered ${probe.status} (expected 409 content_version_mismatch)`);
    contentVersion = Number((probe.json() as { error: { details?: { contentVersion?: number } } }).error.details?.contentVersion);
    if (!contentVersion) fail('the 409 carried no contentVersion');
  }
  console.log(`[learn-writes] lesson v${contentVersion} against ${BASE_URL}`);
  return { clerk, contentVersion };
}

export function teardown(data: Data): void {
  closeSessions(data.clerk);
}

function record(res: RefinedResponse<ResponseType | undefined>, name: string, ok: number[]): void {
  const t = serverTiming(String(res.headers['Server-Timing'] || ''));
  if (t.total !== undefined) serverTotal.add(t.total, { name });
  errors.add(!ok.includes(res.status) && res.status !== 429);
  check(res, { [`${name} ${ok.join('/')}`]: (r) => ok.includes(r.status) || (name === 'play1' && r.status === 429) });
}

export function lessonProgress(data: Data): void {
  const res = http.post(`${BASE_URL}/api/learn/lessons/${LESSON}/progress`, JSON.stringify(lessonRun(data.contentVersion)), { headers: headers(data), tags: { name: 'lrn2' } });
  record(res, 'lrn2', [200]);
}

export function openingDrill(data: Data): void {
  const body = { clientAttemptId: uuid(), mistakes: Math.random() < 0.3 ? 1 : 0, hintsUsed: 0, timeMs: 30_000 + Math.floor(Math.random() * 30_000), reviewedAt: new Date().toISOString() };
  const res = http.post(`${BASE_URL}/api/learn/openings/${OPENING}/drill`, JSON.stringify(body), { headers: headers(data), tags: { name: 'lrn3' } });
  record(res, 'lrn3', [200]);
}

export function legendCreate(data: Data): void {
  const slug = PRACTICE[Math.floor(Math.random() * PRACTICE.length)]!;
  const body = { mode: 'LEGEND_BOT', start: { kind: 'legend_position', slug }, reason: 'new', entry: 'catalogue' };
  const res = http.post(`${BASE_URL}/api/games`, JSON.stringify(body), { headers: headers(data, { 'Idempotency-Key': uuid() }), tags: { name: 'play1' } });
  limited.add(res.status === 429);
  record(res, 'play1', [200, 201]);
}

type Summary = { metrics: Record<string, { values?: Record<string, number> }> };

export function handleSummary(summary: Summary): Record<string, string> {
  const v = (metric: string, stat: string) => summary.metrics[metric]?.values?.[stat];
  const ms = (n: number | undefined) => (n === undefined || Number.isNaN(n) ? 'n/a' : `${n.toFixed(1)}ms`);
  const pct = (n: number | undefined) => (n === undefined || Number.isNaN(n) ? 'n/a' : `${(n * 100).toFixed(2)}%`);
  const text = [
    '',
    `Learn writes against ${BASE_URL} (${DURATION})`,
    `  LRN-2  server p95 ${ms(v('server_total{name:lrn2}', 'p(95)'))} (threshold 150ms)`,
    `  LRN-3  server p95 ${ms(v('server_total{name:lrn3}', 'p(95)'))} (threshold 250ms)`,
    `  PLAY-1 server p95 ${ms(v('server_total{name:play1}', 'p(95)'))} (threshold 300ms), 429s ${pct(v('play_limited', 'rate'))} (threshold 1%)`,
    `  errors            ${pct(v('learn_write_errors', 'rate'))} (threshold 0%)`,
    `  summary JSON      ${RESULT_FILE}`,
    '',
  ].join('\n');
  return { stdout: text, [RESULT_FILE]: JSON.stringify(summary, null, 2) };
}

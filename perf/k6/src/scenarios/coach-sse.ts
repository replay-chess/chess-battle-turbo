/**
 * Coach answers under load (phase-07 plan §12.7 "SSE concurrency", "Replay first byte", "Abort under load"; §9).
 *
 * Three scenarios against CO-3 `POST /api/coach/messages` (SSE), with the MOCK provider on the target (the server's
 * COACH_LLM_PROVIDER=mock, or PERF_AUTH_BYPASS=true, which refuses `openrouter`: a load test can never spend money):
 *   stream  ramping VUs COACH_SSE_START_VUS (10) → COACH_SSE_MAX_VUS (50) over COACH_SSE_RAMP (5m), each asking a
 *           question about one of its member's analysed games, reading the whole stream, then 2–4 s of thought.
 *           With COACH_FAULT=slow (needs the target's test hooks and E2E_TEST_TOKEN) every answer is the plan's
 *           "4 sentences over ≈ 6 s"; without it the mock answers at its normal pace.
 *   replay  after each completed answer the same body (same clientId) is sent again: an idempotent repeat that the
 *           server answers from the stored row (`meta.replay: true`, nothing counted, no model call).
 *   abort   COACH_ABORT_VUS (20 % of COACH_SSE_MAX_VUS) members of their own (COACH_ABORT_* users) ask with the `slow`
 *           fault and hang up 1.5 s in, after the first frame. Within 2 s the coach row must read `aborted` (CO-1),
 *           and the member's questions left (`quota.remainingToday`) must be unchanged (D5: an abort is never counted).
 *           Skipped without E2E_TEST_TOKEN or COACH_ABORT users (a normal-pace answer finishes before 1.5 s).
 * Pass:
 *   coach_first_frame_ms{kind:fresh}   p95 < 400   (time to the `meta` frame: the response's first byte)
 *   coach_first_frame_ms{kind:replay}  p95 < 300
 *   coach_prestream_ms                 p95 < 120   (the server's `Server-Timing: prestream`)
 *   http_req_failed{scenario:stream}   < 1 %       (5xx and transport errors; the abort scenario's cuts are not counted)
 *   coach_stream_errors                rate 0      (no terminal frame, a broken frame order, an `error` frame, or a 5xx)
 *   coach_abort_ok                     rate 1      (every aborted row `aborted` within 2 s and not counted)
 * 429s (burst or fair use: COACH_LIMITS) are counted in `coach_rate_limited` and are not errors: on the target raise
 * COACH_LIMIT_BURST / COACH_LIMIT_MEMBER_DAY / COACH_LIMIT_MEMBER_MONTH for the run, or give it more members.
 * A member streams one answer at a time (409 `in_flight`, the coach_messages_streaming_key index), so the number of
 * concurrent streams is the number of members. VU ids are numbered across both scenarios, so collision-free streams
 * need COACH_SSE_MAX_VUS + COACH_ABORT_VUS members in COACH_USER_EMAILS (the plan's run: 60). With fewer, VUs share
 * members round-robin and the collisions are counted in `coach_in_flight` (not errors).
 *
 * Env:
 *   WEB_APP_URL, CLERK_SECRET_KEY (sk_test_…), VERCEL_AUTOMATION_BYPASS_SECRET   as train-session.ts
 *   COACH_CLERK_USER_IDS | COACH_USER_EMAILS | COACH_TOKENS        members with analysed games (the P3 review seed)
 *   COACH_ABORT_CLERK_USER_IDS | COACH_ABORT_USER_EMAILS | COACH_ABORT_TOKENS   other members, for the abort scenario
 *   COACH_SSE_START_VUS, COACH_SSE_MAX_VUS, COACH_SSE_RAMP, COACH_SSE_HOLD (1m), COACH_ABORT_VUS
 *   COACH_FAULT (slow) + E2E_TEST_TOKEN                            the plan's paced answer (test hooks on the target)
 *   RESULT_FILE                                                    default ../results/p07-coach-sse-local.json
 * Never production. Before a dev run check the replay-chess-dev usage page and skip above 60 % of any Hobby quota; at
 * most two runs in the phase (plan §12.7).
 *
 *   cd perf/k6 && pnpm run build && CLERK_SECRET_KEY=sk_test_… COACH_USER_EMAILS=<members> k6 run dist/coach-sse.js
 */
import { check, fail, sleep } from 'k6';
import http, { type RefinedResponse, type ResponseType } from 'k6/http';
import { Counter, Rate, Trend } from 'k6/metrics';
import type { Options, Scenario } from 'k6/options';
import { bypassHeaders, closeSessions, currentToken, list, mint, openSessions, serverTiming, type ClerkSetup } from '../lib/clerk-sessions';
import { coachStreamProblems, frameOf, parseSse, terminalOf, uuid, type CoachDone, type CoachMeta } from '../lib/sse';

declare const __ENV: Record<string, string | undefined>;
declare const __VU: number;

const BASE_URL = (__ENV.WEB_APP_URL || 'https://replay-chess-dev-replaychess007-1069.vercel.app').replace(/\/$/, '');
const START_VUS = Number(__ENV.COACH_SSE_START_VUS || 10);
const MAX_VUS = Number(__ENV.COACH_SSE_MAX_VUS || 50);
const RAMP = __ENV.COACH_SSE_RAMP || '5m';
const HOLD = __ENV.COACH_SSE_HOLD || '1m';
const ABORT_VUS = Number(__ENV.COACH_ABORT_VUS || Math.max(1, Math.round(MAX_VUS * 0.2)));
const FAULT = __ENV.COACH_FAULT || '';
const E2E_TOKEN = __ENV.E2E_TEST_TOKEN || '';
const RESULT_FILE = __ENV.RESULT_FILE || '../results/p07-coach-sse-local.json';
/** The abort hangs up this long into a `slow` answer (its first sentence comes ≈ 1 s in, the rest each 1 s later). */
const ABORT_AFTER = '1500ms';
const ABORT_SETTLE_MS = 2_000;
/**
 * 2–4 s between questions: shorter than Node's 5 s keep-alive timeout (a local `next start`), so k6 never reuses a
 * connection the server is closing at that instant (a transport race that read as an EOF, with no request reaching the
 * route, in a 12-stream local run).
 */
const thinkTime = () => 2 + Math.random() * 2;
const ABORT_ENABLED = Boolean(E2E_TOKEN) && (list('COACH_ABORT_TOKENS').length > 0 || list('COACH_ABORT_CLERK_USER_IDS').length > 0 || list('COACH_ABORT_USER_EMAILS').length > 0);

const firstFrame = new Trend('coach_first_frame_ms', true);
const prestream = new Trend('coach_prestream_ms', true);
const streamTotal = new Trend('coach_stream_ms', true);
const streamErrors = new Rate('coach_stream_errors');
const replayed = new Rate('coach_replay_flagged');
const abortOk = new Rate('coach_abort_ok');
const rateLimited = new Counter('coach_rate_limited');
/** 409 `in_flight`: a member streams one answer at a time, so two VUs sharing a member collide (not an error). */
const inFlight = new Counter('coach_in_flight');
const fallbacks = new Counter('coach_fallbacks');
const verifiedAnswers = new Counter('coach_verified_answers');

const scenarios: Record<string, Scenario> = {
  stream: {
    executor: 'ramping-vus',
    exec: 'stream',
    startVUs: START_VUS,
    stages: [
      { duration: RAMP, target: MAX_VUS },
      { duration: HOLD, target: MAX_VUS },
    ],
    gracefulRampDown: '30s',
    gracefulStop: '60s',
  },
};
if (ABORT_ENABLED) {
  scenarios.abort = { executor: 'constant-vus', exec: 'abort', vus: ABORT_VUS, duration: RAMP, gracefulStop: '30s' };
}

export const options: Options = {
  scenarios,
  thresholds: {
    'coach_first_frame_ms{kind:fresh}': ['p(95)<400'],
    'coach_first_frame_ms{kind:replay}': ['p(95)<300'],
    coach_prestream_ms: ['p(95)<120'],
    'http_req_failed{scenario:stream}': ['rate<0.01'],
    coach_stream_errors: ['rate==0'],
    ...(ABORT_ENABLED ? { coach_abort_ok: ['rate==1'] } : {}),
    checks: ['rate>0.99'],
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

/** What a member's VU asks about: one analysed game and the ply of its first key moment. */
type Target = { gameRef: string; ply: number; question: string };
type Setup = { clerk: ClerkSetup; targets: Target[]; abortClerk: ClerkSetup | null; abortTargets: Target[] };

type GameRow = { ref: string; analysisStatus: string; opponent: { name: string } };

function authHeaders(jwt: string, extra: Record<string, string> = {}): Record<string, string> {
  return { ...bypassHeaders(), Authorization: `Bearer ${jwt}`, ...extra };
}

/** The design game (G-01, vs tal_fan_77: "Why was 19.Qd2 a miss?" at ply 37) when the member has it, else the newest
 * analysed game at ply 10. */
function targetFor(jwt: string): Target {
  const res = http.get(`${BASE_URL}/api/me/games`, { headers: authHeaders(jwt), tags: { name: 'setup' } });
  if (res.status !== 200) fail(`GET /api/me/games answered ${res.status}: is the member entitled?`);
  const body = res.json() as { data?: GameRow[] };
  const rows = (body.data ?? []).filter((g) => g.analysisStatus === 'done');
  if (!rows.length) fail('the member has no analysed game: load the P3 review seed for it first');
  const g01 = rows.find((g) => g.opponent?.name === 'tal_fan_77');
  if (g01) return { gameRef: g01.ref, ply: 37, question: 'Why was 19.Qd2 a miss?' };
  return { gameRef: rows[0]!.ref, ply: 10, question: 'What was the key moment of this game?' };
}

function targetsOf(clerk: ClerkSetup): Target[] {
  const jwts = clerk.mode === 'tokens' ? clerk.tokens : clerk.sessionIds.map((id) => mint(id));
  return jwts.map((jwt) => targetFor(jwt));
}

export function setup(): Setup {
  // VU ids are numbered across both scenarios (an abort VU may take any id up to MAX_VUS + ABORT_VUS), and a stream VU
  // picks its member by id, so collision-free streams need a member per VU id.
  const ids = MAX_VUS + (ABORT_ENABLED ? ABORT_VUS : 0);
  const clerk = openSessions('COACH', ids);
  const members = clerk.mode === 'tokens' ? clerk.tokens.length : clerk.sessionIds.length;
  if (members < ids) {
    console.warn(`${members} member(s) for ${ids} VU ids: a member streams one answer at a time, so VUs that share a member collide (counted as coach_in_flight)`);
  }
  const abortClerk = ABORT_ENABLED ? openSessions('COACH_ABORT', ABORT_VUS) : null;
  if (!ABORT_ENABLED) console.warn('abort scenario skipped: it needs E2E_TEST_TOKEN (the slow fault) and COACH_ABORT_* users of its own');
  return { clerk, targets: targetsOf(clerk), abortClerk, abortTargets: abortClerk ? targetsOf(abortClerk) : [] };
}

function ask(jwt: string, body: Record<string, unknown>, kind: 'fresh' | 'replay' | 'abort', fault: string): RefinedResponse<ResponseType> {
  const headers = authHeaders(jwt, { 'Content-Type': 'application/json', Accept: 'text/event-stream' });
  if (fault && E2E_TOKEN) {
    headers['x-rc-fault'] = fault;
    headers['x-e2e-token'] = E2E_TOKEN;
  }
  return http.post(`${BASE_URL}/api/coach/messages`, JSON.stringify(body), {
    headers,
    tags: { name: 'coach_ask', kind },
    responseCallback: http.expectedStatuses(200, 409, 429),
    ...(kind === 'abort' ? { timeout: ABORT_AFTER } : { timeout: '70s' }),
  });
}

/** One answer read to the end; true when it was well formed and completed (`done`). */
function readAnswer(res: RefinedResponse<ResponseType>, kind: 'fresh' | 'replay'): CoachMeta | null {
  if (res.status === 429) {
    rateLimited.add(1);
    return null;
  }
  if (res.status === 409 && /in_flight/.test(String(res.body))) {
    inFlight.add(1);
    sleep(2);
    return null;
  }
  const parse = parseSse(typeof res.body === 'string' ? res.body : null);
  const problems = res.status === 200 ? coachStreamProblems(parse) : [`HTTP ${res.status}`];
  const t = terminalOf(parse.frames);
  if (t?.event === 'error') problems.push(`error frame ${JSON.stringify(t.data)}`);
  streamErrors.add(problems.length > 0, { kind });
  check(res, { [`${kind}: 200 and a well-formed stream`]: () => problems.length === 0 });
  if (problems.length) {
    console.warn(`${kind} answer: ${problems.join('; ')}`);
    return null;
  }
  firstFrame.add(res.timings.waiting, { kind });
  streamTotal.add(res.timings.duration, { kind });
  const st = serverTiming(res.headers['Server-Timing']);
  if (st.prestream !== undefined) prestream.add(st.prestream, { kind });
  if (frameOf(parse.frames, 'fallback')) fallbacks.add(1);
  if (frameOf<CoachDone>(parse.frames, 'done')?.verified) verifiedAnswers.add(1);
  return frameOf<CoachMeta>(parse.frames, 'meta');
}

export function stream(data: Setup): void {
  const jwt = currentToken(data.clerk);
  const target = data.targets[(__VU - 1) % data.targets.length]!;
  const body = { clientId: uuid(), scope: 'game', gameRef: target.gameRef, ply: target.ply, kind: 'typed', question: target.question };
  const meta = readAnswer(ask(jwt, body, 'fresh', FAULT), 'fresh');
  if (meta) {
    // The idempotent repeat (same clientId): served from the stored row, no model call, nothing counted.
    const again = readAnswer(ask(jwt, body, 'replay', ''), 'replay');
    if (again) {
      replayed.add(again.replay === true && again.coachMessageRef === meta.coachMessageRef);
      check(again, { 'replay: the same coach row, flagged replay': (m) => m.replay === true && m.coachMessageRef === meta.coachMessageRef });
    }
  }
  sleep(thinkTime());
}

type Context = { quota: { remainingToday: number }; messages: Array<{ ref: string; role: string; status: string; text: string | null }> };

function context(jwt: string, gameRef: string): Context | null {
  const res = http.get(`${BASE_URL}/api/coach/context?scope=game&gameRef=${encodeURIComponent(gameRef)}`, { headers: authHeaders(jwt), tags: { name: 'abort_probe' } });
  if (res.status !== 200) return null;
  const body = res.json() as { data?: Context } & Context;
  return body.data ?? body;
}

export function abort(data: Setup): void {
  if (!data.abortClerk) return;
  const jwt = currentToken(data.abortClerk);
  const target = data.abortTargets[(__VU - 1) % data.abortTargets.length]!;
  const before = context(jwt, target.gameRef);
  if (!before) {
    abortOk.add(false);
    return;
  }
  const nonce = uuid().slice(0, 8);
  const question = `${target.question} (${nonce})`;
  const res = ask(jwt, { clientId: uuid(), scope: 'game', gameRef: target.gameRef, ply: target.ply, kind: 'typed', question }, 'abort', 'slow');
  if (res.status === 429) {
    rateLimited.add(1);
    sleep(5);
    return;
  }
  // The hang-up: k6 cut the request at ABORT_AFTER (status 0, a timeout). A stream that finished first proves nothing.
  if (res.status !== 0) {
    console.warn(`abort: the answer ended before the hang-up (status ${res.status}); is the slow fault honoured?`);
    abortOk.add(false);
    return;
  }
  const deadline = Date.now() + ABORT_SETTLE_MS;
  let status = 'missing';
  let after: Context | null = null;
  while (Date.now() < deadline) {
    after = context(jwt, target.gameRef);
    const msgs = after?.messages ?? [];
    const i = msgs.findIndex((m) => m.role === 'user' && (m.text ?? '').includes(nonce));
    status = i >= 0 && msgs[i + 1]?.role === 'coach' ? msgs[i + 1]!.status : 'missing';
    if (status === 'aborted') break;
    sleep(0.25);
  }
  const ok = status === 'aborted' && after !== null && after.quota.remainingToday === before.quota.remainingToday;
  if (!ok) console.warn(`abort: coach row ${status}, questions left ${before.quota.remainingToday} → ${after?.quota.remainingToday}`);
  abortOk.add(ok);
  check(ok, { 'abort: the row is aborted within 2 s and not counted': (v) => v });
  sleep(thinkTime());
}

export function teardown(data: Setup): void {
  closeSessions(data.clerk);
  if (data.abortClerk) closeSessions(data.abortClerk);
}

type Metric = { values: Record<string, number> };
export function handleSummary(summary: { metrics: Record<string, Metric | undefined> }): Record<string, string> {
  const m = summary.metrics;
  const v = (name: string, stat: string) => m[name]?.values[stat];
  const fmt = (x: number | undefined) => (x === undefined ? 'n/a' : `${x.toFixed(1)} ms`);
  const lines = [
    `POST /api/coach/messages (SSE) against ${BASE_URL} — ${START_VUS}→${MAX_VUS} VUs over ${RAMP} + ${HOLD}${FAULT ? `, fault ${FAULT}` : ''}`,
    `  first frame (fresh)   p95 ${fmt(v('coach_first_frame_ms{kind:fresh}', 'p(95)'))} (< 400)`,
    `  first frame (replay)  p95 ${fmt(v('coach_first_frame_ms{kind:replay}', 'p(95)'))} (< 300)`,
    `  prestream (server)    p95 ${fmt(v('coach_prestream_ms', 'p(95)'))} (< 120)`,
    `  whole stream          p95 ${fmt(v('coach_stream_ms', 'p(95)'))}`,
    `  stream errors         ${((v('coach_stream_errors', 'rate') ?? 0) * 100).toFixed(2)} % · 429s ${v('coach_rate_limited', 'count') ?? 0} · in flight (shared members) ${v('coach_in_flight', 'count') ?? 0} · fallbacks ${v('coach_fallbacks', 'count') ?? 0} · verified ${v('coach_verified_answers', 'count') ?? 0}`,
    ABORT_ENABLED ? `  aborts ok             ${((v('coach_abort_ok', 'rate') ?? 0) * 100).toFixed(1)} % (= 100 %)` : '  aborts                skipped (no E2E_TEST_TOKEN or COACH_ABORT users)',
  ];
  return { stdout: `${lines.join('\n')}\n`, [RESULT_FILE]: JSON.stringify(summary, null, 2) };
}

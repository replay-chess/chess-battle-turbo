/**
 * Friend challenges over HTTP (phase-09 plan §12.10 `api-challenges`): each iteration a member creates a challenge
 * (CHL-1), the public projection is read (CHL-2, the cacheable GET), and two other members accept it at the same time
 * (CHL-3 ×2 in one batch): exactly one accept may win; the other is 409 `already_started`. Pass:
 *   http_req_duration{name:challenge_create|challenge_get|challenge_accept} p95 < 300 ms (abortOnFail on create)
 *   challenge_duplicate_games = 0       (an iteration where both accepts won, or none did)
 *   challenge_errors = 0                 (any status other than the expected ones)
 *
 * Users (Clerk DEVELOPMENT instance sessions, scripts as games-list.ts): CHL_CLERK_USER_IDS | CHL_USER_EMAILS |
 * CHL_TOKENS: three members per VU, never shared (VU v creates as member 3(v−1), accepts as 3(v−1)+1 and races as
 * 3(v−1)+2), so the 50-VU dev run needs 150 members of the Clerk DEVELOPMENT instance. Each creator makes
 * CHL_ITERATIONS links, under the `challenge-create` burst limit (10 / 60 s) and the durable 50 a day (plan §11.2; a
 * run that passes them answers 429 and fails `challenge_errors`, by design). Casual challenges from the standard start (rated games would hit the
 * one-live-rated-game rule). A member in a live game cannot accept another challenge (409 `already_in_game`), so the
 * winner then aborts the new game on the socket (`GET /api/socket-token`, `game:join`, `game:abort`) before the next
 * iteration, as a player who changed their mind would.
 *
 * Env:
 *   WEB_APP_URL, CLERK_SECRET_KEY (sk_test_…), VERCEL_AUTOMATION_BYPASS_SECRET     as games-list.ts
 *   CHL_VUS (50), CHL_ITERATIONS (2)    local smoke: CHL_VUS=6 CHL_ITERATIONS=2
 *   RESULT_FILE                         default ../results/p09-api-challenges-local.json (stage B: p09-api-challenges-<sha>.json)
 *
 *   cd perf/k6 && pnpm run build && CLERK_SECRET_KEY=sk_test_… CHL_USER_EMAILS=<member logins> k6 run dist/api-challenges.js
 */
import { check, sleep } from 'k6';
import http from 'k6/http';
import { Counter, Rate } from 'k6/metrics';
import { Options } from 'k6/options';
import { bypassHeaders, closeSessions, mint, openSessions, type ClerkSetup } from '../lib/clerk-sessions';
import { V2Socket } from '../lib/protocol-v2';

declare const __ENV: Record<string, string | undefined>;
declare const __VU: number;

const BASE_URL = (__ENV.WEB_APP_URL || 'https://replay-chess-dev-replaychess007-1069.vercel.app').replace(/\/$/, '');
const VUS = Number(__ENV.CHL_VUS || 50);
const ITERATIONS = Number(__ENV.CHL_ITERATIONS || 2);
const RESULT_FILE = __ENV.RESULT_FILE || '../results/p09-api-challenges-local.json';
/** The socket server the accepted game is aborted on (each user has at most one live game, so it must end). */
const WS_URL = __ENV.CHL_WS_URL || 'wss://ws-dev.80-225-200-210.sslip.io';
const TOKEN_REFRESH_MS = 45_000;

const duplicates = new Counter('challenge_duplicate_games');
const errors = new Rate('challenge_errors');
const aborted = new Rate('challenge_games_aborted');

export const options: Options = {
  scenarios: { challenges: { executor: 'per-vu-iterations', vus: VUS, iterations: ITERATIONS, maxDuration: '10m', exec: 'challenges' } },
  thresholds: {
    'http_req_duration{name:challenge_create}': [{ threshold: 'p(95)<300', abortOnFail: true, delayAbortEval: '30s' }],
    'http_req_duration{name:challenge_get}': ['p(95)<300'],
    'http_req_duration{name:challenge_accept}': ['p(95)<300'],
    challenge_duplicate_games: ['count==0'],
    challenge_errors: ['rate==0'],
    challenge_games_aborted: ['rate==1'],
    checks: ['rate==1'],
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

export function setup(): ClerkSetup {
  const data = openSessions('CHL', 1_000);
  const n = data.mode === 'tokens' ? data.tokens.length : data.sessionIds.length;
  // Disjoint roles: a member in a live game cannot accept another challenge (409 already_in_game), so two VUs never
  // share a member.
  if (n < 3 * VUS) throw new Error(`api-challenges needs 3 members per VU (${3 * VUS} for CHL_VUS=${VUS}); got ${n}`);
  return data;
}

export function teardown(data: ClerkSetup): void {
  closeSessions(data);
}

// Per-VU tokens of the three users this VU acts as.
const tokens = new Map<number, { jwt: string; at: number }>();
function tokenOf(data: ClerkSetup, offset: number): string {
  const n = data.mode === 'tokens' ? data.tokens.length : data.sessionIds.length;
  const i = (3 * (__VU - 1) + offset) % n;
  if (data.mode === 'tokens') return data.tokens[i]!;
  const cached = tokens.get(i);
  if (cached && Date.now() - cached.at < TOKEN_REFRESH_MS) return cached.jwt;
  const jwt = mint(data.sessionIds[i]!);
  tokens.set(i, { jwt, at: Date.now() });
  return jwt;
}

/** A random UUID v4 (Idempotency-Key). */
function uuid(): string {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

const json = (token: string, extra: Record<string, string> = {}) => ({
  ...bypassHeaders(),
  Authorization: `Bearer ${token}`,
  'Content-Type': 'application/json',
  Accept: 'application/json',
  ...extra,
});

export function challenges(data: ClerkSetup): void {
  const create = http.post(
    `${BASE_URL}/api/challenges`,
    JSON.stringify({ startFrom: 'start', tc: '5+3', color: 'random', rated: false }),
    { headers: json(tokenOf(data, 0), { 'Idempotency-Key': uuid() }), tags: { name: 'challenge_create' } },
  );
  const created = check(create, { 'create 201': (r) => r.status === 201 });
  errors.add(!created);
  if (!created) {
    console.warn(`create answered ${create.status} ${String(create.body).slice(0, 120)}`);
    sleep(1);
    return;
  }
  const code = (create.json() as { data: { code: string } }).data.code;

  const get = http.get(`${BASE_URL}/api/challenges/${code}`, { headers: { ...bypassHeaders(), Accept: 'application/json' }, tags: { name: 'challenge_get' } });
  const read = check(get, { 'get 200 open': (r) => r.status === 200 && (r.json() as { data?: { status?: string } }).data?.status === 'open' });
  errors.add(!read);

  // Two members accept the same link at once: one game, never two.
  const [a, b] = http.batch([
    ['POST', `${BASE_URL}/api/challenges/${code}/accept`, '{}', { headers: json(tokenOf(data, 1)), tags: { name: 'challenge_accept' } }],
    ['POST', `${BASE_URL}/api/challenges/${code}/accept`, '{}', { headers: json(tokenOf(data, 2)), tags: { name: 'challenge_accept' } }],
  ]);
  const won = [a!, b!].filter((r) => r.status === 200);
  const lost = [a!, b!].filter((r) => r.status === 409 && (r.json() as { error?: { details?: { reason?: string } } }).error?.details?.reason === 'already_started');
  if (won.length !== 1) {
    duplicates.add(1);
    const why = (r: { status: number; body: unknown }) => `${r.status} ${String(r.body).slice(0, 140)}`;
    console.warn(`accepts of ${code}: ${why(a!)} | ${why(b!)}`);
  }
  const ok = check(null, {
    'one accept wins': () => won.length === 1,
    'the other is 409 already_started with the same game': () =>
      lost.length === 1 &&
      (lost[0]!.json() as { error?: { details?: { gameRef?: string } } }).error?.details?.gameRef === (won[0]?.json() as { data?: { gameRef?: string } } | undefined)?.data?.gameRef,
  });
  errors.add(!ok);
  if (won.length === 1) abortGame([`Bearer ${tokenOf(data, 0)}`, `Bearer ${tokenOf(data, a!.status === 200 ? 1 : 2)}`], (won[0]!.json() as { data: { gameRef: string } }).data.gameRef);
  sleep(1 + Math.random());
}

/**
 * Both players open the new game on the socket (it stays WAITING until both have joined) and the accepter aborts it
 * at its first move, so both are free again (a member has at most one live game).
 */
function abortGame(authorizations: string[], ref: string): void {
  const tokens: string[] = [];
  for (const authorization of authorizations) {
    const res = http.get(`${BASE_URL}/api/socket-token`, { headers: { ...bypassHeaders(), Authorization: authorization, Accept: 'application/json' }, tags: { name: 'socket_token' } });
    const token = res.status === 200 ? (res.json() as { data?: { token?: string } }).data?.token : undefined;
    if (!token) {
      aborted.add(false);
      console.warn(`socket-token answered ${res.status}`);
      return;
    }
    tokens.push(token);
  }
  const sockets: V2Socket[] = [];
  let joined = 0;
  let done = false;
  const end = (ok: boolean, why: string) => {
    if (done) return;
    done = true;
    aborted.add(ok);
    if (!ok) console.warn(`abort ${ref}: ${why}`);
    for (const s of sockets) s.close();
  };
  // Until both have joined the game is WAITING and refuses an abort for its phase; then only one side may abort
  // (not_allowed for the other), so the other socket tries.
  const abort = (k: number, tries: number) =>
    sockets[k]!.emit('game:abort', { ref }, (ack) => {
      if (ack.ok) return end(true, 'aborted');
      if (ack.code === 'not_allowed' && tries < 4) return abort(1 - k, tries + 1);
      if ((ack.code === 'phase' || ack.code === 'rate_limited') && tries < 12) return void setTimeout(() => abort(k, tries + 1), 600);
      end(false, `game:abort ${ack.code}`);
    });
  tokens.forEach((token, i) => {
    sockets.push(
      new V2Socket(
        WS_URL,
        token,
        (s) =>
          s.emit('game:join', { ref }, (join) => {
            if (!join.ok) return end(false, `game:join ${join.code}`);
            joined++;
            if (joined === 2) abort(i, 0);
          }, 15_000),
        (reason) => end(false, `socket ${reason}`),
      ),
    );
  });
}

type Summary = { metrics: Record<string, { values?: Record<string, number> }>; setup_data?: unknown };
export function handleSummary(summary: Summary): Record<string, string> {
  const v = (metric: string, stat: string) => summary.metrics[metric]?.values?.[stat];
  const fmt = (n: number | undefined, unit = 'ms') => (n === undefined || Number.isNaN(n) ? 'n/a' : `${n.toFixed(1)}${unit}`);
  const text = [
    '',
    `Challenges against ${BASE_URL} (${VUS} VUs × ${ITERATIONS})`,
    `  create p95   ${fmt(v('http_req_duration{name:challenge_create}', 'p(95)'))} (threshold 300ms)`,
    `  get p95      ${fmt(v('http_req_duration{name:challenge_get}', 'p(95)'))} (threshold 300ms)`,
    `  accept p95   ${fmt(v('http_req_duration{name:challenge_accept}', 'p(95)'))} (threshold 300ms)`,
    `  duplicates   ${v('challenge_duplicate_games', 'count') ?? 0} (threshold 0)`,
    `  errors       ${fmt((v('challenge_errors', 'rate') ?? NaN) * 100, '%')} (threshold 0%)`,
    `  summary JSON ${RESULT_FILE}`,
    '',
  ].join('\n');
  // The Clerk session ids of setup() stay out of the committed summary (they are revoked at teardown anyway).
  const { setup_data: _sessions, ...kept } = summary;
  void _sessions;
  return { stdout: text, [RESULT_FILE]: JSON.stringify(kept, null, 2) };
}

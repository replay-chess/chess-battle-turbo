/**
 * Tournament arena load (phase-12 plan §9.7, rewritten for protocol v2; replaces the find-match polling scenario, whose
 * routes P12 removed). Against the dev deployment and the dev OCI socket only (never prod), once per phase.
 *
 *   setup()   the admin (ADMIN_* Clerk session; a local ADMIN role on the target database) creates a public arena
 *             through ADM-8b (cap = players, 5+3, ARENA_MINUTES long, starting in 11 minutes) and every member's session
 *             JWT is minted (MEMBER_* sessions, one per player);
 *   join      the players join through TOU-4a in a thundering herd: each at a random instant of the first 30 s;
 *   start     one VU starts the arena through TOU-9a at 40 s;
 *   arena     from 45 s every player fetches its socket token (GET /api/socket-token, the only HTTP of a player after the
 *             join), connects (protocol v2), `tournament:watch`es, then loops `tournament:find_match` → `tournament:paired`
 *             → P2's commands for a short scripted game (four plies, then Black resigns) → find_match again, until
 *             `endsAt`; one extra VU per 8 players only watches (deltas and the top board);
 *   teardown  ends the arena (TOU-9b) if it is still live and revokes the sessions.
 *
 * Thresholds (= plan §9.6; the first two abortOnFail):
 *   tournament_find_to_paired_ms  p50 < 1200, p95 < 2000   find_match ack → `tournament:paired` (an opponent searching)
 *   standings_delta_lag_ms        p95 < 800                 `game:ended` received → the delta of that game received
 *   http_reqs{phase:arena}        count == 0                no HTTP request from a player after its socket token
 *                                                          (searching and playing are socket commands only)
 *   duplicate_pairings            count == 0                a player paired while already in a live game
 *   ws_errors                     count == 0                socket connect or command failures
 *   http_req_failed               rate < 1 %
 *   socket_loop_lag               p99 < 50 ms (HEALTH_URL)  the socket's event-loop lag during the run
 * Read outside k6 (perf/README.md "Phase 12"): RSS growth of the socket process, `pg_stat_statements` delta ÷ games.
 *
 *   k6 run dist/tournament.js -e WEB_APP_URL=… -e WS_URL=wss://ws-dev… -e HEALTH_URL=https://ws-dev…/health \
 *     -e MEMBER_USER_EMAILS=<64 members> -e ADMIN_USER_EMAILS=<admin> --summary-export ../results/p12-tournament-<sha>.json
 *   PROFILE=256 (256 players; needs TOURNAMENT_MAX_PLAYERS=256 on the dev web and socket for the run, O12-15).
 */
import { fail, sleep } from 'k6';
import { Options } from 'k6/options';
import exec from 'k6/execution';
import http from 'k6/http';
import { Counter, Rate, Trend } from 'k6/metrics';
import { setTimeout } from 'k6/timers';
import { Chess } from 'chess.js';
import { bypassHeaders, closeSessions, mint, openSessions, type ClerkSetup } from '../lib/clerk-sessions';
import { V2Socket, clientMoveId, type V2Ack } from '../lib/protocol-v2';
import { createArena } from './tournament-join-race';

declare const __ENV: Record<string, string | undefined>;

const BASE_URL = (__ENV.WEB_APP_URL || 'https://replay-chess-dev-replaychess007-1069.vercel.app').replace(/\/$/, '');
const WS_URL = (__ENV.WS_URL || 'wss://ws-dev.80-225-200-210.sslip.io').replace(/\/$/, '');
const HEALTH_URL = __ENV.HEALTH_URL || '';
const PLAYERS = Number(__ENV.PROFILE === '256' ? 256 : __ENV.ARENA_PLAYERS || 64);
const WATCHERS = Math.max(1, Math.floor(PLAYERS / 8));
const ARENA_MINUTES = Number(__ENV.ARENA_MINUTES || 10);
const ARENA_START_S = 45;
const RUN_S = ARENA_START_S + ARENA_MINUTES * 60 + 120;

const findToPaired = new Trend('tournament_find_to_paired_ms', true);
const deltaLag = new Trend('standings_delta_lag_ms', true);
const topBoardEvents = new Counter('tournament_top_board_events');
const deltas = new Counter('tournament_standings_deltas');
const games = new Counter('tournament_games');
const duplicates = new Counter('duplicate_pairings');
const wsErrors = new Counter('ws_errors');
const joinOk = new Rate('tournament_join_ok');
const loopLag = new Trend('socket_loop_lag', true);
const ABORT = { abortOnFail: true, delayAbortEval: '2m' };

export const options: Options = {
  scenarios: {
    join: { executor: 'per-vu-iterations', vus: PLAYERS, iterations: 1, maxDuration: '60s', exec: 'join', tags: { phase: 'join' } },
    start: { executor: 'per-vu-iterations', vus: 1, iterations: 1, startTime: '40s', maxDuration: '30s', exec: 'start', tags: { phase: 'start' } },
    arena: { executor: 'per-vu-iterations', vus: PLAYERS, iterations: 1, startTime: `${ARENA_START_S}s`, maxDuration: `${RUN_S}s`, exec: 'arena', tags: { phase: 'arena' } },
    watch: { executor: 'per-vu-iterations', vus: WATCHERS, iterations: 1, startTime: `${ARENA_START_S}s`, maxDuration: `${RUN_S}s`, exec: 'watch', tags: { phase: 'watch' } },
    ...(HEALTH_URL ? { health: { executor: 'constant-arrival-rate', rate: 1, timeUnit: '1s', duration: `${RUN_S}s`, preAllocatedVUs: 2, exec: 'health' } } : {}),
  },
  thresholds: {
    tournament_find_to_paired_ms: [{ threshold: 'p(50)<1200', ...ABORT }, { threshold: 'p(95)<2000', ...ABORT }],
    standings_delta_lag_ms: ['p(95)<800'],
    'http_reqs{phase:arena}': ['count==0'],
    duplicate_pairings: ['count==0'],
    ws_errors: ['count==0'],
    http_req_failed: ['rate<0.01'],
    tournament_join_ok: ['rate>0.99'],
    ...(HEALTH_URL ? { socket_loop_lag: ['p(99)<50'] } : {}),
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

type Data = { slug: string; admin: ClerkSetup; members: ClerkSetup };

const headers = (jwt: string) => ({ ...bypassHeaders(), Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' });
const jwtOf = (s: ClerkSetup, i: number) => (s.mode === 'tokens' ? s.tokens[i % s.tokens.length]! : mint(s.sessionIds[i % s.sessionIds.length]!));

export function setup(): Data {
  const admin = openSessions('ADMIN', 1);
  const members = openSessions('MEMBER', PLAYERS + WATCHERS);
  const n = members.mode === 'tokens' ? members.tokens.length : members.sessionIds.length;
  if (n < PLAYERS) fail(`${PLAYERS} members are needed (one per player), got ${n}`);
  const slug = createArena(jwtOf(admin, 0), PLAYERS, 11, ARENA_MINUTES, `k6 Arena ${Date.now().toString(36)}`);
  return { slug, admin, members };
}

export function health(): void {
  const res = http.get(HEALTH_URL, { tags: { name: 'socket_health' }, timeout: '5s' });
  if (res.status !== 200) return;
  const lag = (res.json() as { loopLagMs?: number }).loopLagMs;
  if (typeof lag === 'number') loopLag.add(lag);
}

/** TOU-4a: a thundering herd within 30 s. */
export function join(data: Data): void {
  const i = exec.scenario.iterationInTest;
  sleep(Math.random() * 30);
  const res = http.post(`${BASE_URL}/api/tournaments/${data.slug}/participants`, '{}', { headers: headers(jwtOf(data.members, i)), tags: { name: 'join' } });
  joinOk.add(res.status === 201 || res.status === 200);
}

/** TOU-9a as the admin. */
export function start(data: Data): void {
  const res = http.post(`${BASE_URL}/api/tournaments/${data.slug}/start`, '{}', { headers: headers(jwtOf(data.admin, 0)), tags: { name: 'start' } });
  if (res.status !== 200) fail(`TOU-9a answered ${res.status}`);
}

function socketToken(jwt: string): string {
  const res = http.get(`${BASE_URL}/api/socket-token`, { headers: headers(jwt), tags: { name: 'socket_token', phase: 'connect' } });
  if (res.status !== 200) fail(`socket token answered ${res.status}`);
  return res.json('data.token') as string;
}

export function arena(data: Data): void {
  const i = exec.scenario.iterationInTest;
  const token = socketToken(jwtOf(data.members, i));
  let endsAt = Date.now() + ARENA_MINUTES * 60_000;
  let current: string | null = null;
  let findAt = 0;
  let closed = false;
  const endedAt = new Map<string, number>();

  const socket = new V2Socket(
    WS_URL,
    token,
    (s) => {
      const find = () => {
        if (closed || Date.now() >= endsAt - 5_000) return finish();
        findAt = Date.now();
        s.emit('tournament:find_match', { slug: data.slug }, (ack: V2Ack) => {
          if (!ack.ok) {
            // The 1 / 2 s rate limit after a quick game, or already in a game the server knows about: try again.
            if (ack.code !== 'rate_limited' && ack.code !== 'already_in_game') wsErrors.add(1, { cmd: 'find_match', code: String(ack.code) });
            setTimeout(find, 2_000);
          }
        });
      };
      const finish = () => {
        if (closed) return;
        closed = true;
        s.close();
      };
      s.on('tournament:paired', (e: { slug: string; gameRef: string; color: 'w' | 'b'; studyStartsAt: number; at: number }) => {
        if (e.slug !== data.slug) return;
        if (current) duplicates.add(1);
        current = e.gameRef;
        findToPaired.add(Date.now() - findAt);
        play(s, e.gameRef, e.color, Math.max(0, e.studyStartsAt - e.at), () => {
          endedAt.set(e.gameRef, Date.now());
          current = null;
          games.add(1);
          setTimeout(find, 500);
        });
      });
      s.on('tournament:standings_delta', (e: { slug: string; rows: { player: { ref: string } }[] }) => {
        if (e.slug !== data.slug) return;
        deltas.add(1);
        const last = [...endedAt.values()].pop();
        if (last && Date.now() - last < 10_000) deltaLag.add(Date.now() - last);
      });
      s.on('tournament:ending_soon', (e: { slug: string; endsAt: number }) => {
        if (e.slug === data.slug) endsAt = e.endsAt;
      });
      s.on('tournament:ended', (e: { slug: string }) => e.slug === data.slug && finish());
      s.on('tournament:search_ended', (e: { slug: string; reason: string }) => {
        if (e.slug !== data.slug) return;
        if (e.reason === 'ended' || e.reason === 'cancelled') finish();
        else wsErrors.add(1, { cmd: 'search_ended', code: e.reason });
      });
      s.emit('tournament:watch', { slug: data.slug }, (ack: V2Ack) => {
        if (!ack.ok) {
          wsErrors.add(1, { cmd: 'watch', code: String(ack.code) });
          return finish();
        }
        find();
      });
    },
    (reason) => {
      wsErrors.add(1, { cmd: 'connect', code: reason });
      closed = true;
    },
  );
  void socket;
}

/** Watchers: one per 8 players; count deltas and top-board events until the arena ends. */
export function watch(data: Data): void {
  const i = PLAYERS + exec.scenario.iterationInTest;
  const token = socketToken(jwtOf(data.members, i));
  const socket = new V2Socket(
    WS_URL,
    token,
    (s) => {
      s.on('tournament:top_board', (e: { slug: string }) => e.slug === data.slug && topBoardEvents.add(1));
      s.on('tournament:standings_delta', (e: { slug: string }) => e.slug === data.slug && deltas.add(1, { who: 'watcher' }));
      s.on('tournament:ended', (e: { slug: string }) => e.slug === data.slug && s.close());
      s.emit('tournament:watch', { slug: data.slug }, (ack: V2Ack) => !ack.ok && wsErrors.add(1, { cmd: 'watch', code: String(ack.code) }));
      setTimeout(() => s.close(), (RUN_S - 10) * 1000);
    },
    (reason) => wsErrors.add(1, { cmd: 'connect', code: reason }),
  );
  void socket;
}

/** A short game through P2's commands: four plies, then Black resigns (a decisive game: no abort, no early draw). */
function play(s: V2Socket, ref: string, you: 'w' | 'b', startInMs: number, done: () => void): void {
  const chess = new Chess();
  let ply = 0;
  let pending = false;
  let over = false;
  const finish = () => {
    if (over) return;
    over = true;
    s.emit('game:leave', { ref }, () => undefined);
    done();
  };
  const mine = (e: { ref?: string }) => !over && e.ref === ref;
  const act = () => {
    if (over || pending || chess.turn() !== you) return;
    if (ply >= 4) {
      if (you === 'b') s.emit('game:resign', { ref }, (r) => !r.ok && wsErrors.add(1, { cmd: 'resign', code: String(r.code) }));
      return;
    }
    const moves = chess.moves({ verbose: true }).filter((m) => !m.san.includes('#'));
    const mv = moves[Math.floor(Math.random() * moves.length)]!;
    pending = true;
    s.emit('game:move', { ref, ply, uci: mv.from + mv.to + (mv.promotion ?? ''), clientMoveId: clientMoveId() }, (ack) => {
      pending = false;
      if (!ack.ok) setTimeout(act, 300);
    });
  };
  s.on('move:applied', (e: { ref: string; uci: string; ply: number }) => {
    if (!mine(e)) return;
    if (e.ply > ply) {
      chess.move({ from: e.uci.slice(0, 2), to: e.uci.slice(2, 4), promotion: e.uci[4] });
      ply = e.ply;
    }
    act();
  });
  s.on('game:phase', (e: { ref: string }) => mine(e) && act());
  s.on('game:ended', (e: { ref: string }) => mine(e) && finish());
  s.emit(
    'game:join',
    { ref },
    (ack) => {
      if (!ack.ok) {
        wsErrors.add(1, { cmd: 'game_join', code: String(ack.code) });
        return finish();
      }
      const state = ack.state as { fen: string; moves: string[] } | undefined;
      if (state) {
        chess.load(state.fen);
        ply = state.moves.length;
      }
      setTimeout(act, startInMs);
    },
    15_000,
  );
}

export function teardown(data: Data): void {
  const jwt = jwtOf(data.admin, 0);
  http.post(`${BASE_URL}/api/tournaments/${data.slug}/end`, '{}', { headers: headers(jwt), tags: { name: 'end' } });
  closeSessions(data.admin);
  closeSessions(data.members);
}

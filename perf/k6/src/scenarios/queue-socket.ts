/**
 * Socket matchmaking load (phase-09 plan §12.10 `queue-socket.ts`; replaces `matchmaking.ts` and `quick-match.ts`, which
 * polled /api/matchmaking). Matchmaking lives in the socket server's memory: each VU is one member with one protocol-v2
 * socket that joins a queue bucket, is paired, receives `queue:matched`, plays the matched game for two plies and
 * agrees a draw (so nobody collects abort strikes and the ratings stay close together), then leaves and searches again.
 *
 * Buckets: Blitz 5+3, Blitz 3+2 (the same group: they merge with 5+3 only after both waited 20 s) and Rapid 10+0, by VU,
 * all from the standard start, colour random. Two members of a bucket arrive at the same instant of a 12 s slot, so
 * `queue_match_latency` (own `queue:join` sent → `queue:matched`) is the pairing latency after the second join.
 *
 * One socket per VU for the whole run (a member's tab keeps its connection between searches), and a round-robin
 * arrival schedule (partnerOf below) so partners change every round, as they would in a large real queue.
 *
 * Gates (plan §12.10; the first three abortOnFail):
 *   queue_join_ack        p95 < 300 ms   `queue:join` sent → ack, from the runner
 *   queue_match_latency   p95 < 1500 ms  matched within 1.5 s of the second join
 *   socket_loop_lag       p99 < 50 ms    the server's event-loop lag, sampled from GET /health every second
 *   queue_join_success    > 99 %         every `queue:join` acked ok (not rate_limited, not_member, …)
 *   queue_round_success   > 95 %         join → matched → game played → ended within 45 s
 * Read outside k6 (the harness, perf/README.md): RSS growth < 50 MB over the run (`ps` of the socket process) and
 * Postgres statements during the run = the number of matches (`pg_stat_statements` delta of the match insert, plus
 * the finish statements of the games played; 0 from the search itself).
 *
 * Tokens are never minted in k6: setup/queue-manifest.ts writes one member per VU and their socket tokens (with the
 * `r` rating claim, so `queue:join` needs no database read). Tokens live 15 minutes: mint right before the run.
 *
 *   npx tsx setup/queue-manifest.ts --users 200 --ws wss://ws-dev.80-225-200-210.sslip.io --env dev --out setup/queue-manifest.json
 *   k6 run dist/queue-socket.js -e MANIFEST=../setup/queue-manifest.json -e HEALTH_URL=https://ws-dev…/health \
 *     --summary-export ../results/p09-queue-socket-<sha>.json                         # 200 VUs, 10 min (stage B)
 *   k6 run dist/queue-socket.js -e SMOKE=1 -e MANIFEST=… -e HEALTH_URL=http://host.docker.internal:3902/health
 *                                                                                     # local smoke: QUEUE_VUS (20), 2 min
 */
import { Options } from 'k6/options';
import { SharedArray } from 'k6/data';
import exec from 'k6/execution';
import http from 'k6/http';
import { Counter, Rate, Trend } from 'k6/metrics';
import { setTimeout, clearTimeout } from 'k6/timers';
import { Chess } from 'chess.js';
import { V2Socket, clientMoveId, type V2Ack } from '../lib/protocol-v2';

declare const __ENV: Record<string, string | undefined>;
declare function open(path: string): string;

export interface QueueManifest {
  /** ws(s)://host[:port] of the socket server. */
  wsUrl: string;
  /** Unix seconds; tokens live ≤ 15 min. */
  expiresAt: number;
  users: { ref: string; token: string }[];
}

const manifest = new SharedArray<QueueManifest>('queue-manifest', () => [JSON.parse(open(__ENV.MANIFEST || '../setup/queue-manifest.json')) as QueueManifest]);
const SMOKE = __ENV.SMOKE === '1';
const VUS = Number(__ENV.QUEUE_VUS || (SMOKE ? 20 : 200));
const DURATION = __ENV.QUEUE_DURATION || (SMOKE ? '2m' : '10m');
const HEALTH_URL = __ENV.HEALTH_URL || '';
/** The three buckets (plan §12.10: same and mixed presets). */
const BUCKETS = [
  { tc: '5+3', pool: 'blitz' },
  { tc: '3+2', pool: 'blitz' },
  { tc: '10+0', pool: 'rapid' },
] as const;
const SLOT_MS = Number(__ENV.QUEUE_SLOT_MS || 12_000);
const ROUND_TIMEOUT_MS = 45_000;
const DURATION_MS = (/^(\d+)m$/.exec(DURATION) ? Number(/^(\d+)m$/.exec(DURATION)![1]) * 60 : Number(/^(\d+)s$/.exec(DURATION)?.[1] ?? 600)) * 1000;

const joinAck = new Trend('queue_join_ack', true);
const matchLatency = new Trend('queue_match_latency', true);
const loopLag = new Trend('socket_loop_lag', true);
/** How late a VU joined its scheduled instant (its previous game still running): explains a partner's wait. */
const joinLateness = new Trend('queue_join_lateness', true);
const joinSuccess = new Rate('queue_join_success');
const roundSuccess = new Rate('queue_round_success');
const matches = new Counter('queue_matches');
const merged = new Counter('queue_merged');
const failures = new Counter('queue_round_failures');

const ABORT = { abortOnFail: true, delayAbortEval: SMOKE ? '30s' : '1m' };

export const options: Options = {
  scenarios: {
    // One iteration per VU: a member's tab keeps one socket for the whole run and searches round after round.
    queue: { executor: 'per-vu-iterations', vus: VUS, iterations: 1, maxDuration: `${Math.ceil(DURATION_MS / 1000) + 90}s`, exec: 'queue' },
    ...(HEALTH_URL ? { health: { executor: 'constant-arrival-rate', rate: 1, timeUnit: '1s', duration: DURATION, preAllocatedVUs: 2, exec: 'health' } } : {}),
  },
  thresholds: {
    queue_join_ack: [{ threshold: 'p(95)<300', ...ABORT }],
    queue_match_latency: [{ threshold: 'p(95)<1500', ...ABORT }],
    ...(HEALTH_URL ? { socket_loop_lag: [{ threshold: 'p(99)<50', ...ABORT }] } : {}),
    queue_join_success: ['rate>0.99'],
    queue_round_success: ['rate>0.95'],
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

export function setup(): void {
  const m = manifest[0]!;
  if (m.users.length < VUS) throw new Error(`the manifest holds ${m.users.length} users; QUEUE_VUS=${VUS} needs one per VU`);
  if (m.expiresAt * 1000 < Date.now() + 60_000) throw new Error('the manifest tokens expire within a minute: mint it again');
}

/** GET /health of the socket server: `loopLagMs` (P2's health payload). */
export function health(): void {
  const res = http.get(HEALTH_URL, { tags: { name: 'socket_health' }, timeout: '5s' });
  if (res.status !== 200) return;
  const lag = (res.json() as { loopLagMs?: number }).loopLagMs;
  if (typeof lag === 'number') loopLag.add(lag);
}

/**
 * Who arrives with whom (the circle method of a round-robin schedule): in round r, member i of a bucket of M members
 * (M even; an odd bucket adds a "bye") meets a different member each round, so nobody meets a recent opponent within
 * M − 1 rounds (the matchmaker skips an opponent of the last 60 s while either side waited < 20 s, plan §8.2.1). The
 * two arrive at the same moment, their pair's own instant in the slot, so `queue_match_latency` is the pairing time
 * after the second join. Returns the partner index (M − 1 is the bye when the bucket is odd).
 */
export function partnerOf(i: number, r: number, m: number): number {
  const k = m - 1;
  if (i === k) {
    for (let j = 0; j < k; j++) if ((((2 * j - r) % k) + k) % k === 0) return j;
    return 0;
  }
  const p = (((r - i) % k) + k) % k;
  return p === i ? k : p;
}

export function queue(): void {
  const m = manifest[0]!;
  // The member of this VU: the scenario's iteration number (one iteration per VU), not __VU, which counts the health
  // scenario's VUs too (two VUs of one member would share its user room and take each other's matches).
  const vu = exec.scenario.iterationInTest + 1;
  const user = m.users[vu - 1]!;
  const b = (vu - 1) % BUCKETS.length;
  const bucket = BUCKETS[b]!;
  // This VU's index in its bucket, and the bucket's size rounded up to even (the bye).
  const index = Math.floor((vu - 1) / BUCKETS.length);
  const size = Math.floor(VUS / BUCKETS.length) + (b < VUS % BUCKETS.length ? 1 : 0);
  const even = size % 2 === 0 ? size : size + 1;
  const endAt = Date.now() + DURATION_MS;
  const stage = { at: 'connecting' };
  let round: { id: number; done: boolean; timer: ReturnType<typeof setTimeout> | null; joinSentAt: number; ref: string | null } | null = null;
  let lastRef: string | null = null;
  let socket: V2Socket | null = null;
  let closed = false;

  const closeAll = () => {
    if (closed) return;
    closed = true;
    socket?.close();
  };

  const endRound = (ok: boolean, reason: string) => {
    const r = round;
    if (!r || r.done) return;
    r.done = true;
    if (r.timer) clearTimeout(r.timer);
    roundSuccess.add(ok);
    if (!ok) {
      failures.add(1, { reason: reason.split(':')[0]! });
      console.warn(`VU ${vu} ${bucket.tc}: ${reason}`);
      if (stage.at === 'searching') socket?.emit('queue:leave', {}, () => undefined);
    }
    scheduleNext();
  };

  const scheduleNext = () => {
    if (closed) return;
    const now = Date.now();
    // The next slot after this round's (a round ends within its own slot: pairs arrive in the first half of it).
    let slot = Math.max(Math.ceil(now / SLOT_MS), (round?.id ?? 0) + 1);
    for (;;) {
      const at = slot * SLOT_MS;
      if (at + ROUND_TIMEOUT_MS > endAt) {
        setTimeout(closeAll, Math.max(0, Math.min(endAt - now, at - now)));
        return;
      }
      const partner = partnerOf(index, slot, even);
      if (partner < size) {
        const pairId = Math.min(index, partner);
        const offset = Math.floor((pairId * (SLOT_MS / 2)) / Math.max(1, even));
        setTimeout(() => startRound(slot, at + offset), Math.max(0, at + offset - now));
        return;
      }
      slot++; // the bye: sit this round out
    }
  };

  const startRound = (id: number, scheduledAt: number) => {
    const s = socket;
    if (!s || closed) return;
    joinLateness.add(Math.max(0, Date.now() - scheduledAt));
    round = { id, done: false, timer: null, joinSentAt: Date.now(), ref: null };
    const r = round;
    r.timer = setTimeout(() => endRound(false, `round_timeout:${stage.at}`), ROUND_TIMEOUT_MS);
    stage.at = 'searching';
    s.emit('queue:join', { tc: bucket.tc, position: 'start', color: 'random' }, (ack: V2Ack) => {
      joinAck.add(Date.now() - r.joinSentAt);
      joinSuccess.add(ack.ok);
      if (!ack.ok) endRound(false, `join:${ack.code}${ack.gameRef ? (ack.gameRef === lastRef ? ' (the previous game)' : ' (another game)') : ''}`);
    });
  };

  socket = new V2Socket(
    m.wsUrl,
    user.token,
    (s) => {
      s.on('queue:matched', (e: { gameRef: string; you: 'w' | 'b'; merged: boolean; startsAt: number; serverNow: number }) => {
        const r = round;
        if (!r || r.done || r.ref) {
          // A match this VU is not waiting for (its round already ended or matched): the game is never joined.
          console.warn(`VU ${vu} ${bucket.tc}: unexpected queue:matched (${!r ? 'no round' : r.done ? 'round over' : 'already matched'})`);
          return;
        }
        r.ref = e.gameRef;
        lastRef = e.gameRef;
        stage.at = `in_game(${e.merged ? 'merged' : 'same'})`;
        matchLatency.add(Date.now() - r.joinSentAt);
        matches.add(1);
        if (e.merged) merged.add(1);
        play(s, e.gameRef, e.you, Math.max(0, e.startsAt - e.serverNow), (ok, reason) => r === round && endRound(ok, reason), stage);
      });
      s.on('queue:timeout', () => endRound(false, 'queue_timeout'));
      scheduleNext();
    },
    (reason) => {
      roundSuccess.add(false);
      failures.add(1, { reason: 'connect' });
      console.warn(`VU ${vu} ${bucket.tc}: connect:${reason}`);
      closed = true;
    },
  );
}

/** The matched game: join, one move each, White offers a draw, Black accepts; done on `game:ended`. */
function play(s: V2Socket, ref: string, you: 'w' | 'b', startInMs: number, done: (ok: boolean, reason: string) => void, stage: { at: string }): void {
  const chess = new Chess();
  let ply = 0;
  let offered = false;
  let pending = false;
  // The socket outlives the game (one per VU): handlers of earlier games stay registered, so each one checks its ref.
  let over = false;
  const finish = (ok: boolean, reason: string) => {
    if (over) return;
    over = true;
    s.emit('game:leave', { ref }, () => undefined);
    done(ok, reason);
  };
  const mine = (e: { ref?: string }) => !over && e.ref === ref;

  const act = () => {
    if (over || pending || chess.turn() !== you) return;
    if (ply >= 2) {
      if (you === 'w' && !offered) {
        offered = true;
        s.emit('draw:offer', { ref }, (ack) => {
          // Not allowed this early on some rule sets: resign instead (the round still ends cleanly, unaborted).
          if (!ack.ok) s.emit('game:resign', { ref }, (r) => !r.ok && finish(false, `resign:${r.code}`));
        });
      }
      return;
    }
    const moves = chess.moves({ verbose: true });
    const mv = moves[Math.floor(Math.random() * moves.length)]!;
    pending = true;
    s.emit('game:move', { ref, ply, uci: mv.from + mv.to + (mv.promotion ?? ''), clientMoveId: clientMoveId() }, (ack) => {
      pending = false;
      // Before `notBefore` (the match-found countdown) the first move is refused for its phase: try again shortly.
      if (!ack.ok) setTimeout(act, 300);
    });
  };

  s.on('move:applied', (e: { ref: string; uci: string; ply: number }) => {
    if (!mine(e)) return;
    stage.at = `in_game(ply ${e.ply})`;
    if (e.ply > ply) {
      chess.move({ from: e.uci.slice(0, 2), to: e.uci.slice(2, 4), promotion: e.uci[4] });
      ply = e.ply;
    }
    act();
  });
  s.on('game:phase', (e: { ref: string }) => mine(e) && act());
  s.on('draw:offered', (e: { ref: string }) => {
    if (!mine(e)) return;
    stage.at = 'draw_offered';
    if (you === 'b') s.emit('draw:accept', { ref }, (ack) => !ack.ok && finish(false, `draw_accept:${ack.code}`));
  });
  s.on('game:ended', (e: { ref: string }) => mine(e) && finish(true, 'ended'));

  s.emit(
    'game:join',
    { ref },
    (ack) => {
      if (!ack.ok) return finish(false, `game_join:${ack.code}`);
      const state = ack.state as { fen: string; moves: string[] } | undefined;
      if (state) {
        chess.load(state.fen);
        ply = state.moves.length;
      }
      // The first move is allowed from `startsAt` (the match-found countdown); a refusal retries shortly anyway.
      setTimeout(act, startInMs);
    },
    15_000,
  );
}

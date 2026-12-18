/**
 * Tournament join race (phase-12 plan §9.7 "k6 tournament-join-race.ts", §12.2 Join): 50 members join one cap-32
 * arena at the same instant through TOU-4a. Pass: exactly 32 × 201, 18 × 409 `tournament_full`, nothing else, and the
 * arena's `participantCount` (TOU-2) is 32 afterwards. The `joinOrder` 1…32 with no gaps or duplicates is asserted on
 * the rows by `apps/web/test/api/tournament-join-race.int.test.ts` (the same race through the service on local
 * Postgres); this scenario proves it end to end on the deployment (Vercel functions → Neon).
 *
 *   setup()     the admin (ADMIN_* Clerk session, a local ADMIN role on the target database) creates a public arena
 *               through ADM-8b (cap 32, start in 15 minutes, positions from POSITION_REFS or the first published
 *               positions of ADM-3a); every member's session JWT is minted here, so the race itself makes no Clerk call;
 *   race        50 VUs, one iteration each, all fire at the same wall-clock instant;
 *   teardown()  reads TOU-2, then cancels the arena (ADM-8e) and revokes the sessions.
 *
 * Users: MEMBER_USER_EMAILS (or MEMBER_CLERK_USER_IDS / MEMBER_TOKENS) = 50 active members of the Clerk DEVELOPMENT
 * instance; ADMIN_USER_EMAILS = one admin. CLERK_SECRET_KEY must be the development key (sk_test_…). Never production.
 *
 *   k6 run dist/tournament-join-race.js -e WEB_APP_URL=https://replay-chess-dev-…vercel.app \
 *     -e MEMBER_USER_EMAILS=… -e ADMIN_USER_EMAILS=… --summary-export ../results/p12-join-race-<sha>.json      (stage B)
 */
import { check, fail, sleep } from 'k6';
import { Options } from 'k6/options';
import exec from 'k6/execution';
import http from 'k6/http';
import { Counter, Trend } from 'k6/metrics';
import { bypassHeaders, closeSessions, mint, openSessions, type ClerkSetup } from '../lib/clerk-sessions';

declare const __ENV: Record<string, string | undefined>;

const BASE_URL = (__ENV.WEB_APP_URL || 'https://replay-chess-dev-replaychess007-1069.vercel.app').replace(/\/$/, '');
const RACERS = Number(__ENV.RACE_VUS || 50);
const CAP = Number(__ENV.RACE_CAP || 32);

const created = new Counter('join_201');
const full = new Counter('join_409_full');
const other = new Counter('join_other');
const joinMs = new Trend('join_ms', true);

export const options: Options = {
  scenarios: {
    race: { executor: 'per-vu-iterations', vus: RACERS, iterations: 1, maxDuration: '2m', exec: 'race' },
  },
  thresholds: {
    join_201: [`count==${CAP}`],
    join_409_full: [`count==${RACERS - CAP}`],
    join_other: ['count==0'],
    checks: ['rate==1'],
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

type Data = { slug: string; at: number; jwts: string[]; admin: ClerkSetup };

const json = (jwt: string) => ({ ...bypassHeaders(), Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json' });
const jwtOf = (s: ClerkSetup, i: number) => (s.mode === 'tokens' ? s.tokens[i % s.tokens.length]! : mint(s.sessionIds[i % s.sessionIds.length]!));
const uuid = () => 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => ((Math.random() * 16) | (c === 'x' ? 0 : 8)).toString(16));

/** ADM-8b as the admin; positions from POSITION_REFS or ADM-3a's published rows. */
export function createArena(adminJwt: string, cap: number, startsInMin: number, durationMinutes: number, name: string): string {
  let refs = (__ENV.POSITION_REFS || '').split(',').map((s) => s.trim()).filter(Boolean);
  if (!refs.length) {
    const res = http.get(`${BASE_URL}/api/admin/positions?status=published&limit=5`, { headers: json(adminJwt), tags: { name: 'admin_positions' } });
    const rows = (res.status === 200 ? (res.json('data') as Array<{ ref?: string; referenceId?: string }>) : []) || [];
    refs = rows.map((r) => r.ref ?? r.referenceId ?? '').filter(Boolean).slice(0, 2);
  }
  if (!refs.length) fail('no published position: set POSITION_REFS');
  const body = { name, description: '', clock: '5+3', durationMinutes, startsAt: new Date(Date.now() + startsInMin * 60_000).toISOString(), maxParticipants: cap, positionRefs: refs, visibility: 'public' };
  const res = http.post(`${BASE_URL}/api/admin/tournaments`, JSON.stringify(body), { headers: { ...json(adminJwt), 'Idempotency-Key': uuid() }, tags: { name: 'admin_create' } });
  if (res.status !== 201) fail(`ADM-8b answered ${res.status}`);
  return res.json('data.slug') as string;
}

export function setup(): Data {
  const admin = openSessions('ADMIN', 1);
  const members = openSessions('MEMBER', RACERS);
  const count = members.mode === 'tokens' ? members.tokens.length : members.sessionIds.length;
  if (count < RACERS) fail(`${RACERS} members are needed (one per racer), got ${count}`);
  const slug = createArena(jwtOf(admin, 0), CAP, 15, 30, `k6 Join Race ${Date.now().toString(36)}`);
  const jwts: string[] = [];
  for (let i = 0; i < RACERS; i++) jwts.push(jwtOf(members, i));
  closeSessions(members);
  // Everyone fires 5 s after setup ends (session JWTs live 60 s).
  return { slug, at: Date.now() + 5_000, jwts, admin };
}

export function race(data: Data): void {
  const i = exec.scenario.iterationInTest;
  const wait = data.at - Date.now();
  if (wait > 0) sleep(wait / 1000);
  const t0 = Date.now();
  const res = http.post(`${BASE_URL}/api/tournaments/${data.slug}/participants`, '{}', { headers: json(data.jwts[i]!), tags: { name: 'join' } });
  joinMs.add(Date.now() - t0);
  if (res.status === 201) created.add(1);
  else if (res.status === 409 && String(res.body).includes('tournament_full')) full.add(1);
  else {
    other.add(1);
    console.warn(`racer ${i}: ${res.status} ${String(res.body).slice(0, 160)}`);
  }
}

export function teardown(data: Data): void {
  const adminJwt = jwtOf(data.admin, 0);
  const snap = http.get(`${BASE_URL}/api/tournaments/${data.slug}`, { headers: json(adminJwt), tags: { name: 'snapshot' } });
  const count = snap.status === 200 ? Number(snap.json('data.tournament.players') ?? snap.json('data.tournament.participantCount')) : NaN;
  check(count, { [`participantCount is ${CAP}`]: (n) => n === CAP });
  http.post(`${BASE_URL}/api/admin/tournaments/${data.slug}/cancel`, JSON.stringify({ reason: 'k6 join race done' }), { headers: json(adminJwt), tags: { name: 'admin_cancel' } });
  closeSessions(data.admin);
}

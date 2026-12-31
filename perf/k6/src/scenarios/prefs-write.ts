/**
 * Synced preference writes under concurrency (phase-10 plan §9.7 `prefs-write.ts`, §8.10 "Preference merge", §9.5
 * "PATCH prefs p95 ≤ 150 ms (W1)"; testing X18). Dev only (or a local `next start`), never production; inside the 60 %
 * Hobby quota rule. Writes only the members' own `user_settings` (pool users; any P10 persona resets them).
 *
 * `PREFS_VUS` VUs (30) for `PREFS_DURATION` (3m), every 2 s each: `PATCH /api/me/preferences` with 1–3 random leaves
 * of its OWN leaf set. VUs share members round-robin; the 25 boolean leaves (board, pieces, sound, appearance, the 14
 * notification channel switches, quiet hours) are split between the VUs of one member, so no two VUs ever write the
 * same leaf of the same member and every write must survive the others: the merged document each PATCH answers
 * (PrefsData) must hold this VU's last value of EVERY leaf it owns. A leaf that comes back with another value is a lost
 * update (`prefs_lost_leaves`, threshold 0: the plan's "0 lost leaves, the final GET equals the union of the patches").
 * Each VU also GETs the document every tenth iteration and checks the same (`prefs_lost_leaves`).
 * Pass: prefs_patch p95 < 200 ms (abortOnFail), prefs_lost_leaves == 0, prefs_errors < 0.5 %. A 429 (the `prefs`
 * limit, 120 a minute per member) is counted apart (prefs_rate_limited): give the run ≥ PREFS_VUS × 30 / 120 members
 * (8 for the plan's 30 VUs).
 *
 * Env:
 *   WEB_APP_URL, CLERK_SECRET_KEY (sk_test_…), VERCEL_AUTOMATION_BYPASS_SECRET    as accounts.ts
 *   PREFS_CLERK_USER_IDS | PREFS_USER_EMAILS | PREFS_TOKENS   the members (pool users)
 *   PREFS_VUS, PREFS_DURATION         override 30 / 3m (local smoke: PREFS_VUS=4 PREFS_DURATION=30s with 2 members)
 *   RESULT_FILE                       default ../results/p10-prefs-write-local.json (dev: p10-prefs-write-<sha>.json)
 */
import { check, sleep } from 'k6';
import http from 'k6/http';
import { Counter, Rate, Trend } from 'k6/metrics';
import type { Options } from 'k6/options';
import { bypassHeaders, closeSessions, currentToken, openSessions, type ClerkSetup } from '../lib/clerk-sessions';

declare const __ENV: Record<string, string | undefined>;
declare const __VU: number;
declare const __ITER: number;

const BASE_URL = (__ENV.WEB_APP_URL || 'https://replay-chess-dev-replaychess007-1069.vercel.app').replace(/\/$/, '');
const VUS = Number(__ENV.PREFS_VUS || 30);
const DURATION = __ENV.PREFS_DURATION || '3m';
const RESULT_FILE = __ENV.RESULT_FILE || '../results/p10-prefs-write-local.json';

const CHANNELS = ['challenge', 'tournament_start', 'tournament_new', 'review_ready', 'mistakes_due', 'weekly_progress', 'product_news'];
/** The boolean leaves of PreferencesV1Patch (packages/contracts/src/http/preferences.ts), as [section, ...path]. */
const LEAVES: string[][] = [
  ['board', 'lastMove'],
  ['board', 'legalMoves'],
  ['board', 'autoQueen'],
  ['board', 'tapConfirm'],
  ['pieces', 'materialDiff'],
  ['sound', 'board'],
  ['sound', 'lowTimeTick'],
  ['sound', 'coachVoice'],
  ['appearance', 'dimBoardInDark'],
  ['appearance', 'singleKeyShortcuts'],
  ...CHANNELS.flatMap((c) => [['notifications', 'channels', c, 'push'], ['notifications', 'channels', c, 'email']]),
  ['notifications', 'quietHours', 'enabled'],
];

const patchDuration = new Trend('prefs_patch', true);
const lost = new Counter('prefs_lost_leaves');
const errors = new Rate('prefs_errors');
const limited = new Counter('prefs_rate_limited');

export const options: Options = {
  scenarios: { writes: { executor: 'constant-vus', vus: VUS, duration: DURATION, exec: 'writes' } },
  thresholds: {
    prefs_patch: [{ threshold: 'p(95)<200', abortOnFail: true, delayAbortEval: '30s' }],
    prefs_lost_leaves: ['count==0'],
    prefs_errors: ['rate<0.005'],
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

export function setup(): ClerkSetup {
  return openSessions('PREFS', 50);
}

export function teardown(data: ClerkSetup): void {
  closeSessions(data);
}

function members(data: ClerkSetup): number {
  return data.mode === 'tokens' ? data.tokens.length : data.sessionIds.length;
}

/** This VU's leaves: the ones whose index ≡ its slot among the VUs of its member. */
function ownLeaves(data: ClerkSetup): string[][] {
  const m = members(data);
  const slot = Math.floor((__VU - 1) / m);
  const slots = Math.ceil(VUS / m);
  return LEAVES.filter((_, i) => i % slots === slot % slots);
}

function setLeaf(target: Record<string, unknown>, path: string[], value: boolean): void {
  let node = target;
  for (const key of path.slice(0, -1)) node = (node[key] ??= {}) as Record<string, unknown>;
  node[path[path.length - 1]!] = value;
}

function readLeaf(doc: unknown, path: string[]): unknown {
  let node = doc as Record<string, unknown> | undefined;
  for (const key of path) node = node && typeof node === 'object' ? (node[key] as Record<string, unknown> | undefined) : undefined;
  return node;
}

// Per VU: the last value this VU wrote to each of its leaves (keyed by the joined path).
const mine = new Map<string, boolean>();

function audit(prefs: unknown): void {
  for (const [key, value] of mine) {
    if (readLeaf(prefs, key.split('.')) !== value) lost.add(1, { leaf: key });
  }
}

export function writes(data: ClerkSetup): void {
  const own = ownLeaves(data);
  const headers = { ...bypassHeaders(), Authorization: `Bearer ${currentToken(data)}`, 'Content-Type': 'application/json', Accept: 'application/json' };
  if (own.length === 0) {
    sleep(2);
    return;
  }
  const patch: Record<string, unknown> = {};
  const wrote: [string, boolean][] = [];
  const n = 1 + Math.floor(Math.random() * Math.min(3, own.length));
  for (let i = 0; i < n; i++) {
    const path = own[Math.floor(Math.random() * own.length)]!;
    const value = Math.random() < 0.5;
    setLeaf(patch, path, value);
    wrote.push([path.join('.'), value]);
  }
  const res = http.patch(`${BASE_URL}/api/me/preferences`, JSON.stringify({ patch, baseVersion: 0 }), { headers, tags: { name: 'patch' } });
  patchDuration.add(res.timings.duration);
  if (res.status === 429) {
    limited.add(1);
  } else {
    const ok = res.status === 200;
    errors.add(!ok);
    check(res, { 'PATCH 200': () => ok });
    if (ok) {
      for (const [k, v] of wrote) mine.set(k, v);
      audit((res.json() as { data?: { prefs?: unknown } }).data?.prefs);
    }
  }
  if (__ITER % 10 === 9) {
    const got = http.get(`${BASE_URL}/api/me/preferences`, { headers, tags: { name: 'get' } });
    const ok = got.status === 200;
    errors.add(!ok);
    if (ok) audit((got.json() as { data?: { prefs?: unknown } }).data?.prefs);
  }
  sleep(2);
}

type Summary = { metrics: Record<string, { values?: Record<string, number> }> };

export function handleSummary(summary: Summary): Record<string, string> {
  const v = (metric: string, stat: string) => summary.metrics[metric]?.values?.[stat];
  const fmt = (x: number | undefined, unit = 'ms') => (x === undefined || Number.isNaN(x) ? 'n/a' : `${x.toFixed(1)}${unit}`);
  const text = [
    '',
    `Preference writes against ${BASE_URL} (${VUS} VUs, ${DURATION})`,
    `  PATCH p95      ${fmt(v('prefs_patch', 'p(95)'))} (threshold 200ms)`,
    `  lost leaves    ${v('prefs_lost_leaves', 'count') ?? 0} (threshold 0)`,
    `  rate limited   ${v('prefs_rate_limited', 'count') ?? 0} (counted apart)`,
    `  errors         ${fmt((v('prefs_errors', 'rate') ?? NaN) * 100, '%')} (threshold < 0.5%)`,
    `  summary JSON   ${RESULT_FILE}`,
    '',
  ].join('\n');
  // The committed result holds metrics only: never the setup data (Clerk session ids, handles).
  const { setup_data: _setup, ...kept } = summary as Summary & { setup_data?: unknown };
  void _setup;
  return { stdout: text, [RESULT_FILE]: JSON.stringify(kept, null, 2) };
}

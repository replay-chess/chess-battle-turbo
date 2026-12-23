/**
 * Account deletion of heavy members (phase-10 plan §9.7 `delete-heavy.ts`: 5 deletions of the `--scale` heavy persona,
 * p95 ≤ 1.5 s, all purges complete; §8.12, §9.5 "Delete account"). Dev only (stage B), never production; it deletes
 * real accounts of the TARGET database, so it runs only on throwaway members created for it:
 *   1. the owner creates DEL_COUNT (5) throwaway users in the Clerk DEVELOPMENT instance (never the pool users 1-24,
 *      never a shared letter) and gives each the heavy fixture on the dev branch:
 *        pnpm --filter @repo/db exec tsx seed/perf-archive.ts --apply --rows 2000 --email <throwaway>
 *   2. each signs in on the dev URL and passes Clerk's step-up (ME-15 needs a verification in the last 10 minutes,
 *      `has({ reverification: "strict" })`: a session the Backend API mints has none, so k6 cannot mint these tokens),
 *      and the session JWT goes into DEL_TOKENS with the member's username in DEL_CONFIRMS (same order);
 *   3. k6 run, right away (session tokens live 60 s).
 * Each VU deletes one member: `DELETE /api/me {confirm}` → 200 `{deleted: true}` (`delete_request` duration; the
 * server's own `Server-Timing: total` as delete_server), then polls `GET /api/dev/account-deletions/latest?ref=<the
 * member's ref>` (DEV-5, `x-e2e-token`) until `completedAt` (every purge step done or skipped) or DEL_PURGE_TIMEOUT.
 * Pass: delete_request p95 < 1500 ms, delete_ok == 1 (no 403 reverification_required, no 409 blocker),
 * purge_complete == 1.
 *
 * Env:
 *   WEB_APP_URL, VERCEL_AUTOMATION_BYPASS_SECRET     as the other scenarios
 *   DEL_TOKENS, DEL_CONFIRMS, DEL_REFS   comma-separated, one per member, same order (DEL_REFS: the users' referenceId,
 *                                         for the purge poll)
 *   E2E_TEST_TOKEN                        the dev test-hook token (DEV-5)
 *   DEL_PURGE_TIMEOUT                     default 5m (plan: all purges complete; billing_cancel p95 ≤ 5 min)
 *   RESULT_FILE                           default ../results/p10-delete-heavy-local.json (dev: p10-delete-heavy-<sha>.json)
 */
import { check, fail, sleep } from 'k6';
import http from 'k6/http';
import { Rate, Trend } from 'k6/metrics';
import type { Options } from 'k6/options';
import { bypassHeaders, list, seconds, serverTiming } from '../lib/clerk-sessions';

declare const __ENV: Record<string, string | undefined>;
declare const __VU: number;

const BASE_URL = (__ENV.WEB_APP_URL || 'https://replay-chess-dev-replaychess007-1069.vercel.app').replace(/\/$/, '');
const TOKENS = list('DEL_TOKENS');
const CONFIRMS = list('DEL_CONFIRMS');
const REFS = list('DEL_REFS');
const PURGE_TIMEOUT = __ENV.DEL_PURGE_TIMEOUT || '5m';
const RESULT_FILE = __ENV.RESULT_FILE || '../results/p10-delete-heavy-local.json';

const requestDuration = new Trend('delete_request', true);
const serverDuration = new Trend('delete_server', true);
const deleteOk = new Rate('delete_ok');
const purgeComplete = new Rate('purge_complete');
const purgeSeconds = new Trend('purge_seconds');

export const options: Options = {
  scenarios: {
    delete: { executor: 'per-vu-iterations', vus: Math.max(1, TOKENS.length), iterations: 1, maxDuration: `${seconds(PURGE_TIMEOUT) + 120}s`, exec: 'remove' },
  },
  thresholds: {
    delete_request: ['p(95)<1500'],
    delete_ok: ['rate==1'],
    purge_complete: ['rate==1'],
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
};

export function setup(): void {
  if (!TOKENS.length) fail('Set DEL_TOKENS (session JWTs that just passed step-up), DEL_CONFIRMS and DEL_REFS');
  if (CONFIRMS.length !== TOKENS.length || REFS.length !== TOKENS.length) fail('DEL_TOKENS, DEL_CONFIRMS and DEL_REFS must have one entry per member');
  if (!__ENV.E2E_TEST_TOKEN) fail('Set E2E_TEST_TOKEN (DEV-5 reads the purge state)');
  if (/playchess\.tech/.test(BASE_URL)) fail('refusing: delete-heavy never runs against production');
}

export function remove(): void {
  const i = __VU - 1;
  const res = http.del(`${BASE_URL}/api/me`, JSON.stringify({ confirm: CONFIRMS[i] }), {
    headers: { ...bypassHeaders(), Authorization: `Bearer ${TOKENS[i]}`, 'Content-Type': 'application/json' },
    tags: { name: 'delete' },
  });
  requestDuration.add(res.timings.duration);
  const t = serverTiming(res.headers['Server-Timing']);
  if (t.total !== undefined) serverDuration.add(t.total);
  const ok = res.status === 200;
  deleteOk.add(ok);
  check(res, { 'DELETE /api/me 200': () => ok });
  if (!ok) {
    console.warn(`member ${i + 1}: DELETE /api/me answered ${res.status} ${String(res.body).slice(0, 120)}`);
    purgeComplete.add(false);
    return;
  }
  const started = Date.now();
  const deadline = started + seconds(PURGE_TIMEOUT) * 1000;
  let complete = false;
  while (Date.now() < deadline) {
    const st = http.get(`${BASE_URL}/api/dev/account-deletions/latest?ref=${encodeURIComponent(REFS[i]!)}`, {
      headers: { ...bypassHeaders(), 'x-e2e-token': __ENV.E2E_TEST_TOKEN! },
      tags: { name: 'purge-state' },
    });
    if (st.status === 200 && (st.json() as { data?: { completedAt?: string | null } }).data?.completedAt) {
      complete = true;
      break;
    }
    sleep(5);
  }
  purgeComplete.add(complete);
  if (complete) purgeSeconds.add((Date.now() - started) / 1000);
}

type Summary = { metrics: Record<string, { values?: Record<string, number> }> };

export function handleSummary(summary: Summary): Record<string, string> {
  const v = (metric: string, stat: string) => summary.metrics[metric]?.values?.[stat];
  const fmt = (x: number | undefined, unit = 'ms') => (x === undefined || Number.isNaN(x) ? 'n/a' : `${x.toFixed(1)}${unit}`);
  const text = [
    '',
    `Heavy account deletions against ${BASE_URL} (${TOKENS.length} members)`,
    `  DELETE /api/me p95  ${fmt(v('delete_request', 'p(95)'))} (threshold 1500ms; server total p95 ${fmt(v('delete_server', 'p(95)'))})`,
    `  deleted             ${fmt((v('delete_ok', 'rate') ?? NaN) * 100, '%')} (threshold 100%)`,
    `  purges complete     ${fmt((v('purge_complete', 'rate') ?? NaN) * 100, '%')} (max ${fmt(v('purge_seconds', 'max'), ' s')})`,
    `  summary JSON        ${RESULT_FILE}`,
    '',
  ].join('\n');
  // The committed result holds metrics only: never the setup data (Clerk session ids, handles).
  const { setup_data: _setup, ...kept } = summary as Summary & { setup_data?: unknown };
  void _setup;
  return { stdout: text, [RESULT_FILE]: JSON.stringify(kept, null, 2) };
}

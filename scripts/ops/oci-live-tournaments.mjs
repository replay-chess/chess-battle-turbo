#!/usr/bin/env node
/* global process, console, fetch, AbortSignal */
/**
 * Is a tournament live right now? The production socket deploy (.github/workflows/deploy-oci.yml, input `force`,
 * phase-13 plan §7.11) restarts the socket only when the answer is "no", unless `force` is set: a restart notice and a
 * 30 s drain are fine for a casual game but would cost an arena its clock order.
 *
 *   node scripts/ops/oci-live-tournaments.mjs https://www.playchess.tech
 *
 * Exit: 0 none live · 3 at least one live (count printed) · 4 unknown (the API did not answer in a shape this script
 * reads: the deploy then refuses unless `force`, failing closed) · 2 usage. Plain Node, no dependencies (the deploy
 * job runs it from a sparse checkout without installing anything). Public, unauthenticated reads only.
 *
 * Phase 12 adapter (one place): Phase 12's list `GET /api/tournaments?tab=live` (TOU-1, public; envelope `{ data }`)
 * is tried first. Swapped at the Phase 13 merge onto dev: TOU-1 answers `ListTournamentsData` = `{ counts?: { live,
 * upcoming, finished }, items: TournamentCard[] }` (packages/contracts/src/http/tournaments.ts; `counts` on page 1), so
 * `counts.live` (every public live arena, not one page) decides, then `items.length`. Invite-only arenas are not in
 * TOU-1: the dev box's deploy job asks the socket itself (`internal.js arenas`, exact); on production this public read
 * misses a live invite-only arena (owner-actions: avoid deploys during one, or use `force` knowingly). With
 * `tournaments-v3` off TOU-1 is a 404, and the legacy list `GET /api/tournament?status=ACTIVE&count=true`
 * (`{ success, data: { count } }`) answers; once `/api/tournament/*` is tombstoned it answers 410 ("absent").
 */

/** Phase 12's public live list. */
export const P12_LIVE_PATH = "/api/tournaments?tab=live";
/** The legacy list (Phases 0-11), still live in the Early variant. */
export const LEGACY_ACTIVE_COUNT_PATH = "/api/tournament?status=ACTIVE&count=true";

const ABSENT = new Set([404, 405, 410]);

/** @typedef {{ state: "none" | "live" | "unknown", count: number | null, source: string, detail: string }} LiveResult */

/**
 * @param {unknown} v
 * @returns {v is Record<string, any>}
 */
function isRecord(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/**
 * The live count in a P12 list answer, or null when the shape is not one this script reads.
 * @param {unknown} body
 * @returns {number | null}
 */
export function countFromP12(body) {
  const data = isRecord(body) && isRecord(body.data) ? body.data : null;
  if (!data) return null;
  const live = isRecord(data.counts) ? data.counts.live : undefined;
  if (Number.isInteger(live) && live >= 0) return live;
  for (const key of ["items", "tournaments"]) {
    if (Array.isArray(data[key])) return data[key].length;
  }
  return null;
}

/**
 * The count in the legacy answer, or null.
 * @param {unknown} body
 * @returns {number | null}
 */
export function countFromLegacy(body) {
  const count = isRecord(body) && isRecord(body.data) ? body.data.count : undefined;
  return Number.isInteger(count) && count >= 0 ? count : null;
}

/**
 * @param {typeof fetch} fetchImpl
 * @param {string} url
 * @param {number} timeoutMs
 * @returns {Promise<{ status: number, body: unknown }>}
 */
async function getJson(fetchImpl, url, timeoutMs) {
  const res = await fetchImpl(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(timeoutMs) });
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  return { status: res.status, body };
}

/**
 * @param {string} origin e.g. https://www.playchess.tech
 * @param {{ fetchImpl?: typeof fetch, timeoutMs?: number }} [options]
 * @returns {Promise<LiveResult>}
 */
export async function liveTournaments(origin, { fetchImpl = fetch, timeoutMs = 10_000 } = {}) {
  const base = origin.replace(/\/+$/, "");
  /** @type {(count: number, source: string) => LiveResult} */
  const verdict = (count, source) => ({ state: count > 0 ? "live" : "none", count, source, detail: `${count} live` });
  try {
    const p12 = await getJson(fetchImpl, base + P12_LIVE_PATH, timeoutMs);
    if (p12.status === 200) {
      const count = countFromP12(p12.body);
      if (count !== null) return verdict(count, P12_LIVE_PATH);
      return { state: "unknown", count: null, source: P12_LIVE_PATH, detail: "200 with an unreadable body" };
    }
    if (!ABSENT.has(p12.status)) {
      return { state: "unknown", count: null, source: P12_LIVE_PATH, detail: `HTTP ${p12.status}` };
    }
    const legacy = await getJson(fetchImpl, base + LEGACY_ACTIVE_COUNT_PATH, timeoutMs);
    if (legacy.status === 200) {
      const count = countFromLegacy(legacy.body);
      if (count !== null) return verdict(count, LEGACY_ACTIVE_COUNT_PATH);
      return { state: "unknown", count: null, source: LEGACY_ACTIVE_COUNT_PATH, detail: "200 with an unreadable body" };
    }
    return { state: "unknown", count: null, source: LEGACY_ACTIVE_COUNT_PATH, detail: `HTTP ${legacy.status}` };
  } catch (error) {
    return { state: "unknown", count: null, source: base, detail: error instanceof Error ? error.name : "error" };
  }
}

/**
 * @param {string[]} argv
 * @param {(line: string) => void} [out]
 * @returns {Promise<number>}
 */
export async function main(argv, out = console.log) {
  const [origin] = argv;
  if (!origin || !/^https?:\/\/[^/]+\/?$/.test(origin)) {
    out("usage: oci-live-tournaments.mjs <origin, e.g. https://www.playchess.tech>");
    return 2;
  }
  const result = await liveTournaments(origin);
  out(`live tournaments: ${result.state} (${result.detail}; ${result.source})`);
  return result.state === "none" ? 0 : result.state === "live" ? 3 : 4;
}

if (process.argv[1] && /oci-live-tournaments\.mjs$/.test(process.argv[1])) {
  main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}

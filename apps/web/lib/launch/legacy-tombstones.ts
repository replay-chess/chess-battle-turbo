// Legacy API tombstones (phase-13 plan §5.5, §7.1 R4; interface check R10; owner P13-G). Middleware answers the old
// client's API calls (a tab still running the pre-launch bundle) with 410 `gone` before Clerk and before any handler, so
// they cost no handshake, no function and no database work, and the old tab's next navigation loads the new app.
//
// The list is the §5.5 list MINUS every prefix something in this repository still calls (R10): a tombstone must never
// break a live surface (LEGACY_NOT_FOUND: a deleted route an earlier phase pins to 404). LEGACY_KEPT records each §5.5 prefix that stays live and why; tombstone-callers.test.ts greps the
// client sources and the socket/worker sources and fails when a tombstoned prefix gains a caller, or when a kept prefix
// has lost its last caller (then it moves to LEGACY_TOMBSTONES). `/api/subscription` is never tombstoned (P1 keeps it).
// Matching is by whole path segments: `/api/tournament` never matches `/api/tournaments/…`.
//
// No Sentry metric here (plan §5.5 "legacy.api_call{path}"): the metrics helper loads the Sentry SDK, which would add far
// more than the middleware's 2 KB allowance (plan §9.4). The 410s are counted from the platform's request logs instead
// (status 410 with the `x-rc-reload` header).
import { REQUEST_ID_HEADER } from "@/lib/api/request-id";
import { productionRolloutOf } from "@/lib/flags/registry/p13";

type Env = Readonly<Record<string, string | undefined>>;

/** Prefixes answered 410 (exact path or anything below it). */
export const LEGACY_TOMBSTONES: readonly string[] = [
  "/api/user/sync",
  "/api/chess/create-ai-game",
];

/**
 * §5.5 prefixes whose route is already deleted and must stay a plain 404: P1's PII rule (security.spec.ts "PII routes
 * answer 404", "the email route only ever answers about the caller") pins `/api/user/email/*` to the same 404 as any
 * unknown path, so a tombstone's 410 is never sent there.
 */
export const LEGACY_NOT_FOUND: Readonly<Record<string, string>> = {
  "/api/user/email": "deleted PII route; 404 pinned by security.spec.ts (P1)",
};

/**
 * §5.5 prefixes that stay live in this release, each with the code that still calls it (R10). The early variant also
 * keeps `/api/tournament/*` (Phase 12's `/api/tournaments/*` replaces it only in the full variant).
 */
export const LEGACY_KEPT: Readonly<Record<string, string>> = {
  "/api/chess/game-by-ref": "socket server v1 apiClient and the legacy game/join pages",
  "/api/chess/move": "socket server v1 apiClient (internal token route)",
  "/api/chess/game-state": "socket server v1 apiClient (internal token route)",
  "/api/chess/game-over": "socket server v1 apiClient (internal token route)",
  "/api/chess/create-game": "legacy play pages (play-hub-v3 off)",
  "/api/chess/join": "legacy join page (play-hub-v3 off)",
  "/api/chess/cancel-game": "legacy play pages (play-hub-v3 off)",
  "/api/matchmaking": "legacy queue page and useMatchmaking (play-hub-v3 off)",
  "/api/analysis": "legacy analysis page (308 to the review while the P3 redirect is on)",
  "/api/legends/search": "legacy pickers",
  "/api/position": "legacy position page",
  "/api/tournament": "tournaments until Phase 12 (early variant)",
};

/**
 * The variant rule of R10 ("the §5.5 list minus every prefix a launch-variant surface still calls"; verify-1
 * plan-completeness F2): a kept prefix whose every caller is a legacy surface that the variant's production rollout
 * retires is tombstoned too, in production. `flags`: all must be in the rollout (lib/flags/registry/p13.ts, defaults ON
 * in production with the switch on); `switches`: build/deploy switches that must hold the value (the legacy Learn copies
 * answer the public URLs only while LEARN_PUBLIC_V3 is off). A killed flag does not bring these routes back: the legacy
 * play and game pages speak the v1 protocol, which the production socket refuses, so they cannot work there anyway.
 * The callers behind each entry are the ones tombstone-callers.test.ts finds.
 */
export const LEGACY_RETIRED_BY: Readonly<Record<string, { flags: readonly string[]; switches?: Readonly<Record<string, string>> }>> = {
  // LegacyPlayPage, LegacyChallengeNewPage, the legacy game page, the legacy analysis share modal, the legacy legend and
  // position pages
  "/api/chess/create-game": { flags: ["play-hub-v3", "game-v3", "analysis-redirect", "learn-v3"], switches: { LEARN_PUBLIC_V3: "on" } },
  "/api/chess/cancel-game": { flags: ["play-hub-v3", "game-v3", "analysis-redirect", "learn-v3"], switches: { LEARN_PUBLIC_V3: "on" } },
  // LegacyJoinPage
  "/api/chess/join": { flags: ["play-hub-v3"] },
  // LegacyQueuePage (useMatchmaking)
  "/api/matchmaking": { flags: ["play-hub-v3"] },
  // the legacy analysis page (every /analysis/* URL 308s to the review with the redirect on)
  "/api/analysis": { flags: ["analysis-redirect"] },
  // the legacy position page
  "/api/position": { flags: ["learn-v3"], switches: { LEARN_PUBLIC_V3: "on" } },
  // Phase 12's /api/tournaments/* replaces it in the full variant (adapter AD-5: the flag is absent until P12 merges)
  "/api/tournament": { flags: ["tournaments-v3"] },
  // the legacy game page (GamePageContent) and LegacyJoinPage; the socket server's v1 client is its third caller, and
  // keeps it through TOMBSTONE_EXCEPT_HEADER (verify-1 re-run N10: old tabs got a database read instead of the 410)
  "/api/chess/game-by-ref": { flags: ["game-v3", "play-hub-v3"] },
};

/**
 * A request that carries this header is never answered 410 for the prefix: the socket server's v1 client sends
 * `x-internal-token` on every call (apps/web-socket/src/v1/utils/apiClient.ts), and the route checks the token itself.
 * Production runs the socket with PROTOCOL_V1=off, so nothing sends it there; the exception keeps a v1 rollback working.
 * An old browser tab never sends the header, so it still gets the tombstone (the header grants nothing: without a
 * valid token the route answers its public invite projection, as it does today).
 */
export const TOMBSTONE_EXCEPT_HEADER: Readonly<Record<string, string>> = {
  "/api/chess/game-by-ref": "x-internal-token",
};

/** The tombstones of a deployment: LEGACY_TOMBSTONES plus the kept prefixes its rollout retires. */
export function tombstonesFor(rollout: ReadonlySet<string>, env: Env): readonly string[] {
  const retired = Object.entries(LEGACY_RETIRED_BY)
    .filter(([, r]) => r.flags.every((f) => rollout.has(f)) && Object.entries(r.switches ?? {}).every(([k, v]) => (env[k] ?? "").trim() === v))
    .map(([prefix]) => prefix);
  return [...LEGACY_TOMBSTONES, ...retired];
}

/** The tombstones of the running deployment (read once from its env). */
export function activeTombstones(env: Env): readonly string[] {
  return tombstonesFor(productionRolloutOf(env), env);
}

export const GONE_MESSAGE = "ReplayChess has been updated. Reload the page.";
/** Tells an old tab (and the request logs) that a reload fixes the call. */
export const RELOAD_HEADER = "x-rc-reload";

/**
 * True when `pathname` is a tombstoned legacy API path. `headers` (the request's): a prefix with an exception header
 * (TOMBSTONE_EXCEPT_HEADER) is not tombstoned for a request that carries it.
 */
export function isLegacyTombstone(pathname: string, list: readonly string[] = LEGACY_TOMBSTONES, headers?: Pick<Headers, "get">): boolean {
  return list.some((p) => {
    if (pathname !== p && !pathname.startsWith(`${p}/`)) return false;
    const except = TOMBSTONE_EXCEPT_HEADER[p];
    return !(except && headers && headers.get(except) !== null);
  });
}

/** The 410 answer (plan §7.1 R4): error envelope `gone`, `Cache-Control: no-store`, `x-rc-reload: 1`. */
export function legacyGoneResponse(requestId: string): Response {
  return new Response(JSON.stringify({ error: { code: "gone", message: GONE_MESSAGE, requestId } }), {
    status: 410,
    headers: {
      "content-type": "application/json",
      "Cache-Control": "no-store",
      [RELOAD_HEADER]: "1",
      [REQUEST_ID_HEADER]: requestId,
    },
  });
}

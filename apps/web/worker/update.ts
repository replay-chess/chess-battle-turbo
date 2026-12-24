// The service worker's update rules (phase-11 plan §7.6 `./update`, §8.8, D13).
//
// 1. The update prompt's Refresh: the waiting worker activates when a page posts `{ type: "SKIP_WAITING" }`
//    (lib/pwa/useUpdate.ts), so a deploy never swaps the worker under a live game.
// 2. fix-r2 (staging 2026-12-04 M2/F2): the prompt lives only in the signed-in `(app)` shell, so a visitor who only
//    ever sees public pages kept the OLD worker for good (the new one sat "waiting"), and that old worker answered a
//    failed navigation with the old build's /offline page and its dead chunk URLs. A new worker now takes over at once
//    (`skipWaiting` at install) when every open window is a page where nothing can be lost by it — the public site,
//    the auth pages and the system pages (SAFE_PAGE). Any `(app)` page open (a game, a drill, a lesson, a form…) keeps
//    the plan's rule: wait for the prompt. Taking over never reloads a page; the next navigation gets the new worker.
//    fix-r4 (staging 2026-12-15 finding 6): that rule was checked only at install. A window that was not public at that
//    moment (the app page a navigation was leaving, another tab of the app shell) kept the new worker waiting for
//    good: nothing asked again once it was gone (> 3 min on /, /pricing, /about until a member pressed Refresh). Every
//    page now asks a waiting worker again (`{ type: "TAKE_OVER_IF_SAFE" }`, lib/pwa/take-over.ts: after each page
//    load, when the page becomes visible, and every 30 s while it is visible) and the worker re-lists the windows.
// 3. On activate, the public-document cache `rc-public` is emptied: its pages were rendered by the previous build and
//    name that build's chunks, which the deploy removed (the next visit stores the new build's copy).
import { isWorkerMessage, serviceWorkerScope, type ClientsLike } from "./sw-types";

/** True when the message asks the waiting worker to take over. */
export function wantsSkipWaiting(data: unknown): boolean {
  return isWorkerMessage(data) && data.type === "SKIP_WAITING";
}

/** Pages a worker swap can never hurt: public, auth and system pages (no game, no drill, no form draft of a member). */
export const SAFE_PAGE =
  /^\/(?:$|(?:pricing|about|help|contact|terms|privacy|cookies|licenses|delete-account|press|careers|community|how-we-grade|offline|maintenance|too-many-requests)\/?$|(?:blog|legends|openings|sign-in|sign-up|r)(?:\/|$))/;

export function isSafePage(url: string): boolean {
  try {
    return SAFE_PAGE.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

/** Whether a newly installed worker may take over at once: every open window (controlled or not) is a SAFE_PAGE. */
export async function mayTakeOverNow(clients: Pick<ClientsLike, "matchAll">): Promise<boolean> {
  try {
    const windows = await clients.matchAll({ type: "window", includeUncontrolled: true });
    return windows.every((w) => isSafePage(w.url));
  } catch {
    return false;
  }
}

/** True when a page asks a waiting worker to check the open windows again (lib/pwa/take-over.ts). */
export function wantsTakeOverCheck(data: unknown): boolean {
  return isWorkerMessage(data) && data.type === "TAKE_OVER_IF_SAFE";
}

/** Takes over (skipWaiting) when every open window is a SAFE_PAGE; returns whether it did. */
export async function takeOverIfSafe(scope: { clients: Pick<ClientsLike, "matchAll">; skipWaiting(): Promise<void> }): Promise<boolean> {
  if (!(await mayTakeOverNow(scope.clients))) return false;
  await scope.skipWaiting();
  return true;
}

/** The documents of the previous build (config/pwa/p11.mjs `rc-public`). */
export const PUBLIC_DOCUMENTS_CACHE = "rc-public";

const scope = serviceWorkerScope();
if (scope) {
  scope.addEventListener("message", (event) => {
    if (wantsSkipWaiting(event.data)) event.waitUntil(scope.skipWaiting());
    else if (wantsTakeOverCheck(event.data)) event.waitUntil(takeOverIfSafe(scope).catch(() => false));
  });
  scope.addEventListener("install", (event) => {
    event.waitUntil(takeOverIfSafe(scope).catch(() => false));
  });
  scope.addEventListener("activate", (event) => {
    event.waitUntil(scope.caches.delete(PUBLIC_DOCUMENTS_CACHE).catch(() => false));
  });
}

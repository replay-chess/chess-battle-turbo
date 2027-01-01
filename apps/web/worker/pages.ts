// The offline allow-list: a member's own pages, cached per member (phase-11 plan §7.6 `./pages`, D11, S19).
//
// A navigation to one of OFFLINE_ALLOW is answered here, ahead of Workbox's routes (this file is importScripts'd
// before them, so its fetch listener runs first and only claims these navigations):
//   - no current user (./user.ts: nobody said who is signed in, Clerk says nobody is, or the session changed since):
//     a plain network fetch, never read from or written to any cache; a failed fetch → ./navigation.ts (retries while
//     the browser is online, then the precached /offline page);
//   - a current user: NetworkFirst in `rc-pages:u:<ref>`, one entry per path (the query is ignored, so `/play?tab=bot`
//     hits the cached `/play`). Only a 200 that was not redirected is stored; a maintenance answer (503 +
//     x-rc-maintenance) counts as a failure (./maintenance.ts), so the cached page is served and never overwritten; with
//     nothing cached the maintenance page itself is shown.
//
// fix-r2 (staging 2026-12-04 F3): every allow-listed page shows live state (Play: the rating, the "game in progress"
// banner that blocks Find Opponent; the bank: what is due), so a saved copy is never served just because the network is
// slow while the browser is online. The plan's 4 s `networkTimeoutSeconds` served a 14-minute-old /play (old rating, no
// game banner, Find Opponent enabled) during a 4 s stall. Now:
//   - online: the network's answer, however slow, up to ONLINE_GUARD_MS; a fetch that rejects is retried
//     (./navigation.ts) before anything else; fix-r3: one with no response headers after NAV_HEDGE_MS gets a hedged
//     second fetch (./navigation.ts hedgedNavigationFetch), the first answer wins;
//   - the saved copy answers only when the network truly failed (offline, every retry rejected, maintenance, or no
//     answer within ONLINE_GUARD_MS) and it is MARKED: `data-rc-saved-copy="<when it was saved>"` on <html> and the
//     x-rc-saved-copy header, so the page says "You're looking at a saved copy" (components/pwa/SavedCopyBanner.tsx);
//   - browser offline: the saved copy (marked) after NETWORK_TIMEOUT_MS at most (a fetch rejects at once offline).
// Pure core `handlePage(request, deps)` (worker/pages.test.ts); the listener at the bottom wires it to the worker.
import { isMaintenanceResponse } from "./maintenance";
import { hedgedNavigationFetch, recoverNavigation } from "./navigation";
import { serviceWorkerScope, type CachesLike, type ExtendableEventLike } from "./sw-types";
import { currentUser, pagesCacheName } from "./user";

/** The member pages that work offline (plan §7.6): the bank, its drill, and Play (the bot tab). */
export const OFFLINE_ALLOW: readonly string[] = ["/train/bank", "/train/bank/session", "/play"];
/** Browser offline: the network's last chance before the saved copy. */
export const NETWORK_TIMEOUT_MS = 4_000;
/** Browser online: the longest a navigation waits for the network before a (marked) saved copy answers. */
export const ONLINE_GUARD_MS = 12_000;
/** The <html> attribute and the header a saved copy carries (the page shows a notice for it). */
export const SAVED_COPY_ATTR = "data-rc-saved-copy";
export const SAVED_COPY_HEADER = "x-rc-saved-copy";
/** The precached fallback document (next-pwa `fallbacks.document`, config/pwa/p11.mjs). */
export const OFFLINE_FALLBACK = "/offline";

export type RequestLike = Pick<Request, "url" | "method" | "mode">;

/** True for a same-origin GET navigation to an allow-listed path. */
export function isAllowListedNavigation(request: RequestLike, origin: string): boolean {
  if (request.method !== "GET" || request.mode !== "navigate") return false;
  let url: URL;
  try {
    url = new URL(request.url);
  } catch {
    return false;
  }
  return url.origin === origin && OFFLINE_ALLOW.includes(url.pathname);
}

/** The cache key of a page: the path without its query (one entry per page). */
export function pageKey(url: string): string {
  const u = new URL(url);
  return `${u.origin}${u.pathname}`;
}

/** A network answer worth keeping: a 200 of this very path, not a redirect, not the maintenance page. */
export function isStorable(res: Response): boolean {
  return res.status === 200 && !res.redirected && res.type !== "opaqueredirect" && !isMaintenanceResponse(res);
}

export interface PageDeps {
  caches: CachesLike;
  fetch: (request: Request) => Promise<Response>;
  /** The user the page may be cached for (./user.ts `currentUser`). */
  user: () => Promise<string | null>;
  /** Background work that must outlive the response (event.waitUntil). */
  waitUntil: (p: Promise<unknown>) => void;
  timeoutMs?: number;
  /** ONLINE_GUARD_MS (tests). */
  onlineGuardMs?: number;
  /** Injectable timer (tests). */
  delay?: (ms: number) => Promise<void>;
  /** `navigator.onLine !== false` (./navigation.ts: retries only while online). Default: online. */
  online?: () => boolean;
  /** The retry waits of ./navigation.ts (tests). */
  retryDelay?: (ms: number) => Promise<void>;
  /** The hedge's wait (./navigation.ts NAV_HEDGE_MS; tests). */
  hedgeDelay?: (ms: number) => Promise<void>;
}

async function offlineFallback(caches: CachesLike): Promise<Response> {
  const page = await caches.match(OFFLINE_FALLBACK, { ignoreSearch: true }).catch(() => undefined);
  return page ?? new Response(null, { status: 504, statusText: "Gateway Timeout", headers: { "x-rc-sw": "network-error" } });
}

type NetResult = { kind: "response"; res: Response } | { kind: "failed"; res: Response | null; error?: unknown };

/** When a stored page was saved (its `date` header), as an ISO string, or "" when unknown. */
function savedAtOf(res: Response): string {
  const at = Date.parse(res.headers.get("date") ?? "");
  return Number.isFinite(at) ? new Date(at).toISOString() : "";
}

/** A stored page marked as a saved copy (<html data-rc-saved-copy="…">, x-rc-saved-copy). Never rejects. */
export async function markSavedCopy(res: Response): Promise<Response> {
  const savedAt = savedAtOf(res);
  const headers = new Headers(res.headers);
  headers.set(SAVED_COPY_HEADER, savedAt || "1");
  headers.delete("content-length");
  let body: string;
  try {
    body = await res.text();
  } catch {
    return new Response(null, { status: 504, statusText: "Gateway Timeout", headers: { "x-rc-sw": "network-error" } });
  }
  const marked = body.replace(/<html(?=[\s>])/i, `<html ${SAVED_COPY_ATTR}="${savedAt || "1"}"`);
  return new Response(marked, { status: res.status, statusText: res.statusText, headers });
}

/**
 * A failed fetch: ./navigation.ts retries while online, then the saved copy (marked) when there is one, else the
 * /offline page.
 */
function recover(request: Request, error: unknown, deps: PageDeps, saved: Response | undefined): Promise<Response> {
  return recoverNavigation(request, error, {
    fetch: deps.fetch,
    online: deps.online ?? (() => true),
    fallback: () => (saved ? markSavedCopy(saved) : offlineFallback(deps.caches)),
    delay: deps.retryDelay,
  });
}

/** Answers an allow-listed navigation. Never rejects. */
export async function handlePage(request: Request, deps: PageDeps): Promise<Response> {
  // fix-r3: a navigation with no response headers after NAV_HEDGE_MS gets a second fetch while online; first answer wins.
  const online = deps.online ?? (() => true);
  const netFetch = () => hedgedNavigationFetch(request, { fetch: deps.fetch, online, delay: deps.hedgeDelay });
  const ref = await deps.user().catch(() => null);
  if (!ref) {
    try {
      return await netFetch();
    } catch (error) {
      return recover(request, error, deps, undefined);
    }
  }

  const key = pageKey(request.url);
  const cache = await deps.caches.open(pagesCacheName(ref));
  const network: Promise<NetResult> = netFetch().then(
    async (res): Promise<NetResult> => {
      if (isMaintenanceResponse(res)) return { kind: "failed", res };
      if (!isStorable(res)) return { kind: "response", res };
      // Two responses over one body in memory, not `res.clone()`: a clone answers with a stream, and WebKit deadlocks
      // the worker when a navigation cancels one (config/pwa/p11.mjs WHOLE_BODY_ON_WEBKIT). Nothing is slower: the
      // stored copy was always written, so the whole body read, before the answer. A body cut short is a failed fetch.
      let body: Blob;
      try {
        body = await res.blob();
      } catch (error) {
        return { kind: "failed", res: null, error };
      }
      const copy = () => new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
      await cache.put(key, copy()).catch(() => undefined);
      return { kind: "response", res: copy() };
    },
    (error: unknown): NetResult => ({ kind: "failed", res: null, error }),
  );

  const delay = deps.delay ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const guardMs = online() ? (deps.onlineGuardMs ?? ONLINE_GUARD_MS) : (deps.timeoutMs ?? NETWORK_TIMEOUT_MS);
  const timedOut = delay(guardMs).then(() => "timeout" as const);
  const first = await Promise.race([network, timedOut]);
  if (first !== "timeout" && first.kind === "response") return first.res;

  const cached = await cache.match(key, { ignoreSearch: true }).catch(() => undefined);
  if (first === "timeout") {
    if (cached) {
      // No answer in time: the saved copy, marked; the network still refreshes it for next time.
      deps.waitUntil(network);
      return markSavedCopy(cached);
    }
    const settled = await network;
    if (settled.kind === "response") return settled.res;
    return settled.res ?? recover(request, settled.error, deps, undefined);
  }
  // Maintenance: the saved copy (marked) or the maintenance page itself.
  if (first.res) return cached ? markSavedCopy(cached) : first.res;
  // The fetch rejected: retried while online, then the saved copy (marked), else the offline page.
  return recover(request, first.error, deps, cached);
}

const scope = serviceWorkerScope();
if (scope) {
  const origin = scope.location.origin;
  scope.addEventListener("fetch", (event) => {
    if (!isAllowListedNavigation(event.request, origin)) return;
    const ev: ExtendableEventLike = event;
    event.respondWith(
      handlePage(event.request, {
        caches: scope.caches,
        fetch: (r) => scope.fetch(r),
        user: () => currentUser(scope.caches, origin, scope.cookieStore),
        online: () => (globalThis as { navigator?: { onLine?: boolean } }).navigator?.onLine !== false,
        waitUntil: (p) => ev.waitUntil(p.catch(() => undefined)),
      }),
    );
    // Workbox's router (registered after this file) would answer it a second time and throw InvalidStateError.
    event.stopImmediatePropagation();
  });
}

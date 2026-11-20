// The offline allow-list: a member's own pages, cached per member (phase-11 plan §7.6 `./pages`, D11, S19).
//
// A navigation to one of OFFLINE_ALLOW is answered here, ahead of Workbox's routes (this file is importScripts'd
// before them, so its fetch listener runs first and only claims these navigations):
//   - no current user (./user.ts: nobody said who is signed in, Clerk says nobody is, or the session changed since):
//     a plain network fetch, never read from or written to any cache; offline → the precached /offline page;
//   - a current user: NetworkFirst in `rc-pages:u:<ref>` with a 4 s network timeout, one entry per path (the query is
//     ignored, so `/play?tab=bot` hits the cached `/play`). Only a 200 that was not redirected is stored; a maintenance
//     answer (503 + x-rc-maintenance) counts as a failure (./maintenance.ts), so the cached page is served and never
//     overwritten; with nothing cached the maintenance page itself is shown.
// Pure core `handlePage(request, deps)` (worker/pages.test.ts); the listener at the bottom wires it to the worker.
import { isMaintenanceResponse } from "./maintenance";
import { serviceWorkerScope, type CachesLike, type ExtendableEventLike } from "./sw-types";
import { currentUser, pagesCacheName } from "./user";

/** The member pages that work offline (plan §7.6): the bank, its drill, and Play (the bot tab). */
export const OFFLINE_ALLOW: readonly string[] = ["/train/bank", "/train/bank/session", "/play"];
export const NETWORK_TIMEOUT_MS = 4_000;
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
  /** Injectable timer (tests). */
  delay?: (ms: number) => Promise<void>;
}

async function offlineFallback(caches: CachesLike): Promise<Response> {
  const page = await caches.match(OFFLINE_FALLBACK, { ignoreSearch: true }).catch(() => undefined);
  return page ?? new Response(null, { status: 504, statusText: "Gateway Timeout", headers: { "x-rc-sw": "network-error" } });
}

type NetResult = { kind: "response"; res: Response } | { kind: "failed"; res: Response | null };

/** Answers an allow-listed navigation. Never rejects. */
export async function handlePage(request: Request, deps: PageDeps): Promise<Response> {
  const ref = await deps.user().catch(() => null);
  if (!ref) {
    try {
      return await deps.fetch(request);
    } catch {
      return offlineFallback(deps.caches);
    }
  }

  const key = pageKey(request.url);
  const cache = await deps.caches.open(pagesCacheName(ref));
  const network: Promise<NetResult> = deps.fetch(request).then(
    async (res): Promise<NetResult> => {
      if (isMaintenanceResponse(res)) return { kind: "failed", res };
      if (isStorable(res)) await cache.put(key, res.clone()).catch(() => undefined);
      return { kind: "response", res };
    },
    (): NetResult => ({ kind: "failed", res: null }),
  );

  const delay = deps.delay ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const timedOut = delay(deps.timeoutMs ?? NETWORK_TIMEOUT_MS).then(() => "timeout" as const);
  const first = await Promise.race([network, timedOut]);
  if (first !== "timeout" && first.kind === "response") return first.res;

  const cached = await cache.match(key, { ignoreSearch: true }).catch(() => undefined);
  if (cached) {
    // A slow network still refreshes the copy for next time.
    if (first === "timeout") deps.waitUntil(network);
    return cached;
  }
  const settled = first === "timeout" ? await network : first;
  if (settled.kind === "response") return settled.res;
  // Nothing cached: the maintenance page if that is what the server said, else the offline page.
  return settled.res ?? offlineFallback(deps.caches);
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
        waitUntil: (p) => ev.waitUntil(p.catch(() => undefined)),
      }),
    );
    // Workbox's router (registered after this file) would answer it a second time and throw InvalidStateError.
    event.stopImmediatePropagation();
  });
}

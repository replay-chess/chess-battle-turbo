// When a page navigation's network fetch fails (phase-11 plan §7.6, S19; staging pass 8-9-11 M2).
//
// Every navigation the worker answers goes to the network (Workbox `NetworkOnly` "rc-nav", the `rc-public` pages, the
// member allow-list in ./pages.ts). Before this module, the first fetch that threw while the browser was online (a
// connection reset on a reused socket, a stalled request the platform gave up on) answered the precached /offline
// page at once: "You're Offline" on an ordinary click, with the server answering the same URL in 100 ms. The browser
// itself retries such a navigation when no worker is involved; the worker now does the same, and only then gives up:
//
//   - a response is always the answer, whatever its status: a slow page is waited for (no timeout here), a 5xx shows
//     the server's own error page. Only a fetch that rejects comes here;
//   - the browser says it is offline (`navigator.onLine === false`) → the /offline page at once;
//   - a cancelled navigation (AbortError: the visitor went elsewhere) → the /offline page, which nobody sees;
//   - otherwise up to NAV_RETRY_DELAYS_MS.length more tries, after 0.5 s then 1.5 s (stopping early if the browser
//     goes offline); the first answer wins; when every try failed, the /offline page (its own probe then tells a dead
//     connection from a server that answers, components/system/OfflineView.tsx).
//
// Workbox calls it from the routes' `handlerDidError` plugin (config/pwa/p11.mjs): the plugin is copied into sw.js as
// source and cannot import, so this module publishes `self.rcRecoverNavigation`, as next-pwa's fallback worker
// publishes `self.fallback`. ./pages.ts calls `recoverNavigation` directly. Pure core for worker/navigation.test.ts.
import { serviceWorkerScope } from "./sw-types";

/** The waits before each extra try: two retries, 2 s in all (the user is looking at the previous page meanwhile). */
export const NAV_RETRY_DELAYS_MS: readonly number[] = [500, 1_500];

export interface RecoverDeps {
  fetch: (request: Request) => Promise<Response>;
  /** `navigator.onLine !== false`. */
  online: () => boolean;
  /** The precached /offline document (next-pwa `self.fallback`, or ./pages.ts `offlineFallback`). */
  fallback: (request: Request) => Promise<Response>;
  /** Injectable timer (tests). */
  delay?: (ms: number) => Promise<void>;
}

function isAbort(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { name?: unknown }).name === "AbortError";
}

/** The answer to a navigation whose first network fetch rejected with `error`. Never rejects. */
export async function recoverNavigation(request: Request, error: unknown, deps: RecoverDeps): Promise<Response> {
  const delay = deps.delay ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  if (!isAbort(error) && deps.online()) {
    for (const ms of NAV_RETRY_DELAYS_MS) {
      await delay(ms);
      if (!deps.online()) break;
      try {
        return await deps.fetch(request);
      } catch (e) {
        if (isAbort(e)) break;
      }
    }
  }
  try {
    return await deps.fallback(request);
  } catch {
    return new Response(null, { status: 504, statusText: "Gateway Timeout", headers: { "x-rc-sw": "network-error" } });
  }
}

// ── The hedge (fix-r3; the listener for non-allow-listed navigations is ./hedge.ts) ──────────────────────────────

/** No response headers by then → the second fetch. */
export const NAV_HEDGE_MS = 4_000;

export interface HedgeDeps {
  fetch: (request: Request) => Promise<Response>;
  /** `navigator.onLine !== false`: no hedge while offline (the fetch rejects at once there). */
  online: () => boolean;
  /** Injectable timer (tests). */
  delay?: (ms: number) => Promise<void>;
  hedgeMs?: number;
}

/** The second fetch: the same navigation, uncached, abortable. */
export function hedgeRequest(request: Request, signal: AbortSignal): Request {
  return new Request(request, { cache: "no-store", signal });
}

function discard(res: Response): void {
  res.body?.cancel().catch(() => undefined);
}

/**
 * The navigation's response from the first of two fetches to answer (see the header). Rejects like fetch when the
 * first fetch rejects before the hedge, or when every fetch that ran rejected.
 */
export function hedgedNavigationFetch(request: Request, deps: HedgeDeps): Promise<Response> {
  const delay = deps.delay ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  return new Promise<Response>((resolve, reject) => {
    let settled = false;
    let hedged = false;
    let pending = 0;
    let second: AbortController | null = null;
    const answer = (res: Response, which: 1 | 2) => {
      if (settled) {
        discard(res);
        return;
      }
      settled = true;
      if (which === 1) second?.abort();
      resolve(res);
    };
    const failed = (error: unknown) => {
      pending--;
      if (settled) return;
      // Before the hedge: today's path (./navigation.ts retries). After it: only when both failed.
      if (!hedged || pending === 0) {
        settled = true;
        second?.abort();
        reject(error);
      }
    };
    pending++;
    deps.fetch(request).then((res) => answer(res, 1), failed);
    void delay(deps.hedgeMs ?? NAV_HEDGE_MS).then(() => {
      if (settled || !deps.online()) return;
      hedged = true;
      pending++;
      second = new AbortController();
      let req: Request;
      try {
        req = hedgeRequest(request, second.signal);
      } catch (error) {
        failed(error);
        return;
      }
      deps.fetch(req).then((res) => answer(res, 2), failed);
    });
  });
}

/** The `handlerDidError` context Workbox passes. */
export type HandlerDidErrorContext = { request: Request; error?: unknown };

type WorkerGlobal = {
  navigator?: { onLine?: boolean };
  fallback?: (request: Request) => Promise<Response>;
  rcRecoverNavigation?: (ctx: HandlerDidErrorContext) => Promise<Response>;
};

const scope = serviceWorkerScope();
if (scope) {
  const g = globalThis as unknown as WorkerGlobal;
  g.rcRecoverNavigation = (ctx) =>
    recoverNavigation(ctx.request, ctx.error, {
      fetch: (r) => scope.fetch(r),
      online: () => g.navigator?.onLine !== false,
      // next-pwa's fallback resolves undefined when /offline is not precached: a 504, like a network error.
      fallback: async (r) => (g.fallback ? await g.fallback(r) : undefined) ?? new Response(null, { status: 504, statusText: "Gateway Timeout", headers: { "x-rc-sw": "network-error" } }),
    });
}

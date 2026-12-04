// A hedged page navigation (fix-r3, staging 2026-12-04 stalls: `/play?tab=friend` through the worker sent its request
// at 2 ms and got the response at 10,768 ms; `/home` took 19.3 s; Server-Timing said the function spent 4–6 ms. A curl
// from the same machine once completed TLS and got no byte in 40 s while the server answered everyone else: a share of
// requests is lost between the client and the function after the connection is up).
//
// Rounds 1–2 retried a navigation only when its fetch REJECTED (./navigation.ts). A lost request does not reject: it
// hangs. Now, while the browser is online, a navigation that has no response headers after NAV_HEDGE_MS gets a second
// fetch of the same URL (`cache: "no-store"`), and whichever answers first is the page; the other is aborted (the
// first fetch cannot be aborted from here: its late answer's body is cancelled unread). A first fetch that rejects
// before the hedge goes to ./navigation.ts's retries as before. At most two fetches.
//
// Used by ./pages.ts (the member allow-list, where the 12 s saved-copy rule still applies on top) and, through the
// listener below, by every other same-origin page navigation, ahead of Workbox's NetworkOnly "rc-nav" route (the
// public static documents keep Workbox's StaleWhileRevalidate `rc-public`; config/pwa/p11.mjs).
import { hedgedNavigationFetch, recoverNavigation } from "./navigation";
import { isAllowListedNavigation } from "./pages";
import { serviceWorkerScope } from "./sw-types";

/** The v3 public static documents (`rc-public`, config/pwa/p11.mjs PUBLIC_DOCUMENT_SOURCE): Workbox answers them. */
const PUBLIC_DOCUMENT = /^\/(?:about|help|contact|terms|privacy|cookies|licenses|press|careers|community|how-we-grade|blog(?:\/.*)?)\/?$/;

type WorkerGlobal = {
  navigator?: { onLine?: boolean };
  fallback?: (request: Request) => Promise<Response>;
};

const scope = serviceWorkerScope();
if (scope) {
  const origin = scope.location.origin;
  const g = globalThis as unknown as WorkerGlobal;
  const online = () => g.navigator?.onLine !== false;
  scope.addEventListener("fetch", (event) => {
    const request = event.request;
    if (request.method !== "GET" || request.mode !== "navigate") return;
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return;
    }
    // Other origins, the public static documents (Workbox's rc-public) and the member allow-list (./pages.ts, whose
    // listener runs first and stops the event) are not ours.
    if (url.origin !== origin || PUBLIC_DOCUMENT.test(url.pathname) || isAllowListedNavigation(request, origin)) return;
    const fetchIt = (r: Request) => scope.fetch(r);
    event.respondWith(
      hedgedNavigationFetch(request, { fetch: fetchIt, online }).catch((error: unknown) =>
        // Exactly what the Workbox route's handlerDidError did (config/pwa/p11.mjs RECOVER_NAVIGATION).
        recoverNavigation(request, error, {
          fetch: fetchIt,
          online,
          fallback: async (r) =>
            (g.fallback ? await g.fallback(r) : undefined) ??
            new Response(null, { status: 504, statusText: "Gateway Timeout", headers: { "x-rc-sw": "network-error" } }),
        }),
      ),
    );
    // Workbox's router (registered after this file) would answer it a second time and throw InvalidStateError.
    event.stopImmediatePropagation();
  });
}

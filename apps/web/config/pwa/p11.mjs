/* global process */
// Service-worker build config (phase-11 plan §7.6, D11; owner WP-E). next.config.js imports `pwaOptions()` for
// `withPWAInit(...)` and `pwaHeaders()` for the `/workers/*`, `/sw.js` and manifest response headers.
//
// WP0-SHELL moved today's options here UNCHANGED (byte for byte, below) so WP-E can rewrite the worker behind the
// `NEXT_PUBLIC_PWA_V3` switch without editing next.config.js. While the switch is off (the default, interface check
// R0.1) both functions must return exactly today's config: lib/p11/switches.test.ts pins that. The switch rule is
// config/build/p11.mjs `p11SwitchesOf` (next.config.js cannot import lib/p11/switches.ts).
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { p11SwitchesOf } from "../build/p11.mjs";

const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

// The service worker (phase-01 plan 9.3 H8; optimization plan 4.8; P11 D11 owns the offline shell).
//
// Precache: nothing until P11. A custom `workboxOptions.exclude` REPLACES next-pwa's default excludes (source maps,
// non-preload woff2, manifest*.js); with only [/\.wasm$/] here, 148 `.js.map` entries went into the precache, Sentry
// deletes the maps after its upload, they 404, and every install failed ("bad-precaching-response"): the worker never
// activated and every page load registered it again. The defaults are back, and the keep-list below admits nothing:
// the plan precaches only the offline shell (P11: `/offline`, its chunks, fonts, pieces; budget 600 KB), which does
// not exist yet. Precaching every chunk and public/ file (≈ 10 MB, ≈ 400 requests per visitor and per deploy) is what
// optimization plan 0.1 row 6 removes. scripts/check-sw-precache.mjs checks the built list (CI, after the build).
const PRECACHE_KEEP = []; // RegExps over webpack asset names (e.g. "static/chunks/app/layout-<hash>.js"); P11 fills it

// A route whose fetch fails (network lost, connection reset) with nothing cached answers 504, the way a gateway
// reports an unreachable upstream: the element fails exactly as on a network error (a script's or stylesheet's
// `error` event, a rejected FontFace.load(), `!res.ok` for the engine's fetch) and the browser logs an ordinary
// "Failed to load resource". Without this Workbox throws `no-response`, the rejected respondWith reaches the page,
// and WebKit reports it there as uncaught errors per request ("no-response :: [{url: …woff2}]" and
// "/localhost:…/x.woff2.", CI run 43246907343). Response.error() is no better on WebKit: it logs "Response served by
// service worker is an error" and "Cannot load ." as JavaScript errors. The function is copied into sw.js as source,
// so it uses nothing from this file.
const NETWORK_ERROR_ON_FAILURE = {
  handlerDidError: async () =>
    new Response(null, { status: 504, statusText: "Gateway Timeout", headers: { "x-rc-sw": "network-error" } }),
};

/**
 * WebKit only: a file's whole body is read before Workbox stores and answers it (fix-r33, sw-webkit-cancel-deadlock).
 *
 * Workbox clones every response it stores (`fetchAndCachePut`). A clone of a response that is still loading turns
 * both copies into streams, and when a navigation cancels such a load WebKit (26.0) deadlocks its service-worker
 * thread: WebServiceWorkerFetchTaskClient::doCancel holds a lock, ReadableStream::cancel calls didFinish in the same
 * call, and didFinish waits for that lock. The worker then answers nothing, so every later navigation hangs until the
 * browser ends the worker (WebKit bug 305769, fixed on its trunk in January 2026). Leaving a page while its files
 * still load is enough (CI run 53052466359: `page.goto` timed out after 60 s on /admin pages; locally 5 of 24 runs
 * hung, 0 of 24 with this plugin).
 *
 * A body already in memory is cloned without a stream, so there is nothing to cancel. Other browsers keep streaming.
 * Opaque answers and answers that may have no body pass through. Copied into sw.js as source: no closure.
 */
export const WHOLE_BODY_ON_WEBKIT = {
  fetchDidSucceed: async ({ response }) => {
    const ua = self.navigator.userAgent;
    if (!/AppleWebKit\//.test(ua) || /Chrom(?:e|ium)\//.test(ua)) return response;
    if (response.type === "opaque" || [204, 205, 304].includes(response.status)) return response;
    const body = await response.blob();
    return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
  },
};

/**
 * Options for `withPWAInit` (@ducanh2912/next-pwa). Off: today's options. WP-E adds the `PWA_V3` branch (§7.6).
 * @param {Record<string, string | undefined>} env
 */
export function pwaOptions(env = process.env) {
  if (p11SwitchesOf(env).pwaV3) return pwaV3Options(env);
  return {
    dest: "public",
    // The service worker never caches signed-in HTML, RSC payloads or /api/*
    // responses: those are per-user documents (phase-01 plan 9.3 H8, 11.3).
    cacheOnFrontEndNav: false,
    aggressiveFrontEndNavCaching: false,
    // The online chip replaces the reload (SPEC D18).
    reloadOnOnline: false,
    disable: process.env.NODE_ENV === "development",
    // Registration is ours (app/components/ServiceWorkerRegistration.tsx, lib/pwa/registerServiceWorker.ts): the
    // plugin's `window.workbox.register()` left its promise unhandled, so a navigation that cancelled the sw.js load
    // (WebKit: "SecurityError: Script …/sw.js load failed") surfaced as an uncaught page error.
    register: false,
    // No public/ file is precached (see PRECACHE_KEEP above); they load, and runtime-cache, when a page uses them.
    publicExcludes: ["!**/*"],
    // The plugin's "start-url" route is a NetworkFirst cache of `/` registered
    // ahead of everything else (dynamicStartUrl prepends it; cacheStartUrl would
    // precache it); `/` renders per-user chrome, so both are off.
    cacheStartUrl: false,
    dynamicStartUrl: false,
    // Only the routes below; none of the plugin's defaults. Their catch-alls ("apis", "pages", "pages-rsc*",
    // "cross-origin") are NetworkFirst caches that store 200s whatever the Cache-Control. Every rule here matches a
    // static asset by its request destination and path, so a document (any navigation), a fetch/XHR (destination "",
    // RSC and /api/* included), a socket.io poll and anything else unlisted gets no route at all: the worker does not
    // answer it and the browser loads it exactly as without a service worker (phase-01 plan 9.3: the SW never stores
    // authenticated JSON or HTML). Each urlPattern is copied into sw.js as source, so it may use nothing from this
    // file. scripts/check-sw-routes.mjs checks the built sw.js (CI, after the build).
    extendDefaultRuntimeCaching: false,
    workboxOptions: {
      disableDevLogs: true,
      // A new deploy's worker takes over at once (next-pwa's defaults, stated): it holds no documents and no
      // precache, so nothing an open page relies on changes under it; the page moves to the new build on its next
      // document load, which always comes from the network.
      skipWaiting: true,
      clientsClaim: true,
      exclude: [
        // next-pwa's defaults (a custom list replaces them): source maps (deleted after the Sentry upload), fonts
        // the page does not preload, build manifests.
        /\/_next\/static\/.*(?<!\.p)\.woff2/,
        /\.map$/,
        /^manifest.*\.js$/,
        // The 7 MB engine: runtime-cached by its hashed folder (rc-engine-v18) when a bot game needs it.
        /\.wasm$/,
        ({ asset }) => !PRECACHE_KEEP.some((re) => re.test(asset.name)),
      ],
      runtimeCaching: [
        {
          // The engine (P2 plan 9.3): the hashed same-origin folder and R2's /engine/sf18-<hash>/ are immutable, so
          // cache-first. The worker fetches the wasm with destination "", so this rule is not limited by destination.
          urlPattern: ({ url }) => /\/sf18-[0-9a-f]{12}\//.test(url.pathname),
          handler: "CacheFirst",
          options: {
            cacheName: "rc-engine-v18",
            plugins: [NETWORK_ERROR_ON_FAILURE, WHOLE_BODY_ON_WEBKIT],
            expiration: { maxEntries: 10 },
            cacheableResponse: { statuses: [0, 200] },
          },
        },
        {
          // Next's hashed build output (optimization plan 4.8: runtime only, max 200 entries).
          urlPattern: ({ request, url, sameOrigin }) =>
            sameOrigin &&
            url.pathname.startsWith("/_next/static/") &&
            ["script", "style", "font", "worker"].includes(request.destination),
          handler: "CacheFirst",
          options: {
            cacheName: "next-static",
            plugins: [NETWORK_ERROR_ON_FAILURE, WHOLE_BODY_ON_WEBKIT],
            expiration: { maxEntries: 200, maxAgeSeconds: 30 * 24 * 60 * 60 },
            cacheableResponse: { statuses: [200] },
          },
        },
        {
          urlPattern: ({ request, url, sameOrigin }) =>
            sameOrigin && request.destination === "image" && url.pathname === "/_next/image",
          handler: "StaleWhileRevalidate",
          options: {
            cacheName: "next-image",
            plugins: [NETWORK_ERROR_ON_FAILURE, WHOLE_BODY_ON_WEBKIT],
            expiration: { maxEntries: 64, maxAgeSeconds: 24 * 60 * 60 },
            cacheableResponse: { statuses: [200] },
          },
        },
        {
          // Image files from public/ (and their R2 redirects). Not /api/* or /og/*: generated images can be private
          // or revoked (share pages).
          urlPattern: ({ request, url, sameOrigin }) =>
            sameOrigin &&
            request.destination === "image" &&
            /\.(?:png|jpe?g|gif|svg|webp|avif|ico)$/i.test(url.pathname) &&
            !url.pathname.startsWith("/api/") &&
            !url.pathname.startsWith("/og/"),
          handler: "StaleWhileRevalidate",
          options: {
            cacheName: "static-image-assets",
            plugins: [NETWORK_ERROR_ON_FAILURE, WHOLE_BODY_ON_WEBKIT],
            expiration: { maxEntries: 64, maxAgeSeconds: 30 * 24 * 60 * 60 },
            cacheableResponse: { statuses: [200] },
          },
        },
        {
          urlPattern: ({ request, url }) => request.destination === "font" && url.hostname === "fonts.gstatic.com",
          handler: "CacheFirst",
          options: {
            cacheName: "google-fonts-webfonts",
            plugins: [NETWORK_ERROR_ON_FAILURE, WHOLE_BODY_ON_WEBKIT],
            expiration: { maxEntries: 4, maxAgeSeconds: 365 * 24 * 60 * 60 },
            cacheableResponse: { statuses: [0, 200] },
          },
        },
      ],
    },
  };
}

/**
 * Response headers of the worker files (next.config.js `headers()`): today's three rules, in today's order. WP-E adds
 * the `PWA_V3` rules (`/sw.js` + `swe-worker-*` no-cache, hashed `stockfish-<sha8>` immutable; §7.6 last paragraph).
 * @param {Record<string, string | undefined>} env
 */
export function pwaHeaders(env = process.env) {
  const v3 = p11SwitchesOf(env).pwaV3
    ? [
        // The worker's imported scripts (§7.6 last paragraph): the custom worker, the fallback worker and Workbox's
        // runtime are fetched by importScripts on every update check; no-cache, so a new deploy's files are seen at
        // once and the emergency SW_KILL_SWITCH build reaches every browser on its next navigation.
        ...["/worker-:hash.js", "/fallback-:hash.js", "/swe-worker-:hash.js", "/workbox-:hash.js"].map((source) => ({
          source,
          headers: [{ key: "Cache-Control", value: "public, max-age=0, must-revalidate" }],
        })),
      ]
    : [];
  return [
    ...v3,
    // Workers (Stockfish WASM + JS) — no cache (prevent stale WASM/JS mismatch)
    {
      source: "/workers/:path*",
      headers: [
        {
          key: "Cache-Control",
          value: "public, max-age=0, must-revalidate",
        },
      ],
    },
    // Hashed engine folders (/workers/sf18-<hash>/, phase-02 plan 0.2 and WP-H): the hash changes with the
    // files, so they are immutable. Listed after the rule above so its Cache-Control wins for these paths.
    {
      source: "/workers/sf18-:hash/:path*",
      headers: [
        {
          key: "Cache-Control",
          value: "public, max-age=31536000, immutable",
        },
      ],
    },
    // Service worker + manifest — no cache (need immediate updates)
    {
      source: "/(sw.js|manifest.json)",
      headers: [
        {
          key: "Cache-Control",
          value: "public, max-age=0, must-revalidate",
        },
      ],
    },
  ];
}

// ── NEXT_PUBLIC_PWA_V3 (phase-11 plan §7.6, D11, D13, §9.1, §14.3; owner WP-E) ───────────────────────────────────────
//
// The worker gains the offline shell, a per-user page cache and an update prompt:
//   - customWorkerSrc "worker" (worker/index.ts: SET_USER, the offline allow-list per user, SKIP_WAITING, PURGE_USER,
//     Background Sync), importScripts'd ahead of Workbox's routes; SW_KILL_SWITCH=1 builds "worker-kill" instead
//     (unregister, delete every cache, reload the tabs) and register no route and no precache (§14.3);
//   - precache = the offline shell only (≤ 600 KB, scripts/check-sw-precache.mjs): the webpack runtime, framework and
//     main-app chunks, the root and (system) layouts, the /offline (and /maintenance once it exists) page entries with
//     their CSS and preloaded fonts, plus the two documents. Nothing else;
//   - every navigation goes through one NetworkOnly route whose failure goes to RECOVER_NAVIGATION (a retry while the
//     browser is online, then the precached /offline, next-pwa `fallbacks.document`); the member pages of the
//     allow-list are answered earlier by worker/pages.ts; documents are never stored by Workbox;
//   - public static documents (the v3 marketing pages that never render per-user HTML: the `public_static` route
//     class, NEXT_PUBLIC_PUBLIC_V3 only) are StaleWhileRevalidate in `rc-public` (30 entries, 7 days). `/`, `/pricing`
//     and the catalogue (`/legends`, `/openings`, `/learn`) are NOT: in this base they render per-user chrome (the
//     (app) shell for members; Clerk on `/` and `/pricing`), and a shared cache would hand one member's page to the
//     next visitor. P8's static catalogue pages add their paths here when they merge (cross-phase note);
//   - /api/*, RSC payloads, /monitoring and /ingest, fetches and socket polls get no route (the browser handles them:
//     SSE streams stay abortable, nothing per-user is stored); hashed engine folders, Next's static files and public
//     images keep today's rules;
//   - skipWaiting/clientsClaim off: a new deploy's worker waits for the update prompt (lib/pwa/useUpdate.ts → Refresh
//     → SKIP_WAITING), so a game is never cut by a worker swap.

/** Webpack entrypoints whose files make the offline shell (the /offline document's scripts and styles). */
export const OFFLINE_SHELL_ENTRIES = ["main-app", "app/layout", "app/(system)/layout", "app/(system)/offline/page", "app/(system)/maintenance/page"];

/** Built files that never belong in the precache (fetched only by old browsers, or not needed offline). */
const SHELL_SKIP = /(?:^|\/)polyfills-[^/]*\.js$/;

/**
 * Keeps only the offline shell in the precache manifest (`workboxOptions.manifestTransforms`; workbox passes the
 * webpack compilation). Exported for config tests. `entries[].url` is `/_next/static/…` for build files and the
 * document URLs for additionalManifestEntries.
 * @param {{ url: string, revision: string | null, size: number }[]} entries
 * @param {{ entrypoints?: Map<string, { getFiles(): string[] }> } | undefined} compilation
 */
export function keepOfflineShell(entries, compilation) {
  const files = new Set();
  for (const name of OFFLINE_SHELL_ENTRIES) {
    const ep = compilation?.entrypoints?.get(name);
    for (const f of ep ? ep.getFiles() : []) if (!SHELL_SKIP.test(f) && !f.endsWith(".map")) files.add(f);
  }
  const manifest = entries.filter((e) => {
    const pathname = e.url.split("?")[0] ?? "";
    if (pathname === "/offline" || pathname === "/maintenance") return true;
    if (/^\/_next\/static\/media\/[^/]+\.p\.woff2$/.test(pathname)) return true; // preloaded fonts (the root layout's)
    return pathname.startsWith("/_next/") && files.has(pathname.slice("/_next/".length));
  });
  return { manifest, warnings: [] };
}

/**
 * A navigation whose network fetch rejected (staging pass 8-9-11 M2: one failed fetch used to show "You're Offline" to
 * an online visitor). `self.rcRecoverNavigation` is worker/navigation.ts (importScripts'd ahead of sw.js): it retries
 * while the browser is online and answers the precached /offline page only when every try failed or the browser is
 * offline. Without it (an old worker file), next-pwa's own `self.fallback`. Copied into sw.js as source: no closure.
 */
export const RECOVER_NAVIGATION = {
  handlerDidError: async (ctx) => (typeof self.rcRecoverNavigation === "function" ? self.rcRecoverNavigation(ctx) : self.fallback(ctx.request)),
};

/** The kill build's only route: never matches (its cacheName marks the kill worker for scripts/check-sw-routes.mjs). */
export const KILL_NO_ROUTE = { urlPattern: () => false, handler: "NetworkOnly", options: { cacheName: "rc-kill" } };

/** True for the documents `rc-public` may store: v3 marketing pages that are the same for every visitor. */
export const PUBLIC_DOCUMENT_SOURCE =
  "^/(?:about|help|contact|terms|privacy|cookies|licenses|press|careers|community|how-we-grade|blog(?:/.*)?)/?$";

/** @param {Record<string, string | undefined>} env */
export function pwaV3Options(env = process.env) {
  const kill = env.SW_KILL_SWITCH === "1";
  const switches = p11SwitchesOf(env);
  const maintenancePage = existsSync(path.join(WEB_DIR, "app/(system)/maintenance/page.tsx"));
  const revision = env.NEXT_PUBLIC_BUILD_ID || env.NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA || env.VERCEL_GIT_COMMIT_SHA || String(Date.now());
  // A navigation answered by NetworkOnly (no timeout: a slow page is waited for, a 5xx is shown as the server sent it).
  // A fetch that rejects goes to RECOVER_NAVIGATION (worker/navigation.ts: retries while the browser is online, then the
  // precached /offline page); because the route has its own handlerDidError, next-pwa adds no second fallback.
  const navigationRoute = {
    urlPattern: ({ request }) => request.mode === "navigate",
    handler: "NetworkOnly",
    options: { cacheName: "rc-nav", plugins: [RECOVER_NAVIGATION] },
  };
  // Copied into sw.js as source: the path list is written inline (no closure over this file).
  const publicDocuments = {
    urlPattern: ({ request, url, sameOrigin }) =>
      sameOrigin &&
      request.mode === "navigate" &&
      /^\/(?:about|help|contact|terms|privacy|cookies|licenses|press|careers|community|how-we-grade|blog(?:\/.*)?)\/?$/.test(url.pathname),
    handler: "StaleWhileRevalidate",
    options: {
      cacheName: "rc-public",
      expiration: { maxEntries: 30, maxAgeSeconds: 7 * 24 * 60 * 60 },
      cacheableResponse: { statuses: [200] },
      plugins: [RECOVER_NAVIGATION, WHOLE_BODY_ON_WEBKIT],
    },
  };
  const today = pwaOptions({ ...env, NEXT_PUBLIC_PWA_V3: "off" });
  const assetRoutes = today.workboxOptions.runtimeCaching;
  return {
    dest: "public",
    register: false, // ours: lib/pwa/registerServiceWorker.ts (root layout), as today
    disable: process.env.NODE_ENV === "development",
    cacheOnFrontEndNav: false,
    aggressiveFrontEndNavCaching: false,
    reloadOnOnline: false,
    cacheStartUrl: false,
    dynamicStartUrl: false,
    customWorkerSrc: kill ? "worker-kill" : "worker",
    customWorkerPrefix: "worker",
    fallbacks: kill ? undefined : { document: "/offline" },
    extendDefaultRuntimeCaching: false,
    publicExcludes: ["!**/*"],
    workboxOptions: {
      disableDevLogs: true,
      // The kill worker takes over at once (skipWaiting) but claims no page: the tabs the old worker controlled move to
      // it and are reloaded once; a page that registers it afresh (no worker before) is not controlled, so it is not
      // reloaded again (with clientsClaim every load would register, claim, reload: a loop).
      skipWaiting: kill,
      clientsClaim: false,
      exclude: [/\/_next\/static\/.*(?<!\.p)\.woff2/, /\.map$/, /^manifest.*\.js$/, /\.wasm$/, /\/admin\//, /\.ps1$/, ...(kill ? [() => true] : [])],
      manifestTransforms: [kill ? () => ({ manifest: [], warnings: [] }) : keepOfflineShell],
      additionalManifestEntries: kill || !maintenancePage ? [] : [{ url: "/maintenance", revision }],
      // Workbox refuses a worker with neither a precache nor a route, so the kill build has one route that matches
      // nothing (the browser handles every request itself).
      runtimeCaching: kill ? [KILL_NO_ROUTE] : [...(switches.publicV3 ? [publicDocuments] : []), navigationRoute, ...assetRoutes],
    },
  };
}

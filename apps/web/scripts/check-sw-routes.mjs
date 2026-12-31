#!/usr/bin/env node
/* global process */
// Service-worker route check, blocking from P1 (phase-01 plan §9.3 "Service worker" row, H8).
//
// Loads the built public/sw.js in a sandbox with a fake Workbox, records every registerRoute() in order,
// and asks Workbox's first-match rule which handler each request below would get. Fails when a request
// that can carry per-user content (a document, a fetch/XHR, /api/*, RSC, Clerk's /v1/client JSON, a share
// page or its generated image) matches any route at all (the worker must leave it to the browser, so it is
// neither stored nor answered by the worker), or when a static asset is no longer cached (a sign the rules broke).
//
//   node apps/web/scripts/check-sw-routes.mjs [--sw <path>] [--expect v3|legacy]   (default apps/web/public/sw.js)
//
// Phase 11 (plan §7.6, D11; NEXT_PUBLIC_PWA_V3): a v3 worker (it has the "rc-nav" route) is checked against the v3
// rules instead: every navigation reaches only NetworkOnly (or, for the v3 public static pages, StaleWhileRevalidate in
// `rc-public`) and a failed one answers the precached /offline page; non-navigation requests (fetch/XHR, /api/*, RSC,
// Clerk, sockets, generated images) still match no route; the worker imports its own code (worker-*.js) and the
// fallback worker, and does not skip waiting (the update prompt does). Member pages of the offline allow-list are
// answered by worker/pages.ts before Workbox (its unit tests cover them). `--expect` (or NEXT_PUBLIC_PWA_V3 in the env)
// fails the check when the built worker is not the expected one, so an off build can never ship the v3 worker.
//
// Exit 0 = ok, 1 = a request gets the wrong handler, 2 = no sw.js (run `pnpm --filter web build` first).
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const WEB_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const argIdx = process.argv.indexOf("--sw");
const SW = argIdx > 0 ? path.resolve(process.argv[argIdx + 1]) : path.join(WEB_DIR, "public/sw.js");
const expectIdx = process.argv.indexOf("--expect");
const EXPECT =
  expectIdx > 0
    ? process.argv[expectIdx + 1]
    : process.env.NEXT_PUBLIC_PWA_V3 === "on"
      ? "v3"
      : process.env.NEXT_PUBLIC_PWA_V3 !== undefined
        ? "legacy"
        : null;
const ORIGIN = "https://app.example";

/** Records the routes a built sw.js registers, in order. Exported for the unit test. */
export function loadRoutes(source) {
  const routes = [];
  const strategy = (name) =>
    class {
      constructor(opts = {}) {
        this.name = name;
        this.cacheName = opts.cacheName ?? null;
        this.plugins = opts.plugins ?? [];
      }
    };
  const workbox = new Proxy(
    {
      registerRoute: (capture, handler, method = "GET") => routes.push({ capture, handler, method }),
      NetworkOnly: strategy("NetworkOnly"),
      NetworkFirst: strategy("NetworkFirst"),
      CacheFirst: strategy("CacheFirst"),
      CacheOnly: strategy("CacheOnly"),
      StaleWhileRevalidate: strategy("StaleWhileRevalidate"),
    },
    {
      // precacheAndRoute, cleanupOutdatedCaches, clientsClaim, ExpirationPlugin, RangeRequestsPlugin, …
      get: (target, key) => (key in target ? target[key] : function noop() {}),
    },
  );
  const sandbox = {
    location: new URL(`${ORIGIN}/sw.js`),
    skipWaiting() {},
    addEventListener() {},
    importScripts() {},
    clients: { claim() {} },
    URL,
    Response,
    // next-pwa's fallback worker (importScripts'd ahead of sw.js) defines self.fallback; the stand-in answers like it.
    fallback: async () => new Response("offline page", { status: 200, headers: { "x-rc-test": "offline-fallback" } }),
  };
  sandbox.self = sandbox;
  sandbox.define = (_deps, factory) => factory(workbox);
  vm.runInNewContext(source, sandbox, { filename: "sw.js" });
  return routes;
}

/** The scripts a built sw.js imports (importScripts calls), in order. Exported for the unit test. */
export function importedScripts(source) {
  return [...source.matchAll(/importScripts\(([^)]*)\)/g)].flatMap((m) => [...m[1].matchAll(/["']([^"']+)["']/g)].map((x) => x[1]));
}

/** "kill" (SW_KILL_SWITCH=1), "v3" (NEXT_PUBLIC_PWA_V3: its navigation route "rc-nav") or "legacy". */
export function workerMode(source) {
  if (/["']rc-kill["']/.test(source)) return "kill";
  return /["']rc-nav["']/.test(source) ? "v3" : "legacy";
}

/** The kill build: no request gets a route, nothing is precached, the worker imports worker-kill and skips waiting. */
export function checkKill(routes, source) {
  const problems = [];
  for (const req of [...NEVER_CACHED, ...STILL_CACHED]) {
    const h = handlerFor(routes, req);
    console.log(`${h ? "FAIL" : "ok  "} ${req.what}: ${h ? h.name : "no route"}`);
    if (h) problems.push(`${req.what} → ${h.name} (the kill worker answers nothing)`);
  }
  if (/precacheAndRoute\(/.test(source)) problems.push("the kill worker precaches");
  if (!importedScripts(source).some((s) => /(^|\/)worker-[0-9a-zA-Z_-]+\.js$/.test(s))) problems.push("sw.js does not import the kill worker");
  if (!/(?<!&&\s*)self\.skipWaiting\(\)/.test(source)) problems.push("the kill worker does not take over at once (skipWaiting)");
  return problems;
}

/** Workbox's first-match rule (workbox-routing Router.findMatchingRoute + RegExpRoute semantics). */
export function handlerFor(routes, req) {
  const url = new URL(req.url);
  const sameOrigin = url.origin === ORIGIN;
  const request = {
    url: req.url,
    method: "GET",
    mode: req.mode ?? "cors",
    destination: req.destination ?? "",
    headers: new Headers(req.headers ?? {}),
  };
  for (const r of routes) {
    if (r.method !== "GET") continue;
    let hit = false;
    if (typeof r.capture === "string") {
      hit = new URL(r.capture, `${ORIGIN}/`).href === url.href;
    } else if (r.capture instanceof RegExp || Object.prototype.toString.call(r.capture) === "[object RegExp]") {
      const m = r.capture.exec(url.href);
      hit = Boolean(m) && (sameOrigin || m.index === 0);
    } else if (typeof r.capture === "function") {
      hit = Boolean(r.capture({ url, request, sameOrigin, event: {} }));
    }
    if (hit) return r.handler;
  }
  return null; // no route: the browser handles it, nothing is cached by the SW
}

const NEVER_CACHED = [
  { what: "member document /play", url: `${ORIGIN}/play`, mode: "navigate", destination: "document" },
  { what: "home document /", url: `${ORIGIN}/`, mode: "navigate", destination: "document" },
  { what: "profile document", url: `${ORIGIN}/profile/abc`, mode: "navigate", destination: "document" },
  { what: "GET /api/me", url: `${ORIGIN}/api/me` },
  { what: "RSC request", url: `${ORIGIN}/play?_rsc=abc`, headers: { RSC: "1" } },
  { what: "RSC prefetch", url: `${ORIGIN}/legends`, headers: { RSC: "1", "Next-Router-Prefetch": "1" } },
  { what: "same-origin fetch of a page", url: `${ORIGIN}/play` },
  { what: "Clerk /v1/client JSON", url: "https://clerk.example.com/v1/client?__clerk_api_version=1" },
  { what: "cross-origin fetch", url: "https://api.example.org/data.json" },
  { what: "share page document", url: `${ORIGIN}/r/abc123`, mode: "navigate", destination: "document" },
  { what: "PGN download", url: `${ORIGIN}/api/games/abc/pgn`, mode: "navigate", destination: "document" },
  { what: "pricing (paywall) document", url: `${ORIGIN}/pricing?reason=required`, mode: "navigate", destination: "document" },
  { what: "generated OG image", url: `${ORIGIN}/og/share/abc.png`, destination: "image" },
  { what: "image from /api", url: `${ORIGIN}/api/avatar/abc.png`, destination: "image" },
  { what: "same-origin JSON fetch", url: `${ORIGIN}/manifest.json` },
  { what: "socket.io polling", url: "https://ws.example.com/socket.io/?EIO=4&transport=polling" },
  { what: "iframe document", url: `${ORIGIN}/embed`, mode: "navigate", destination: "iframe" },
];
const STILL_CACHED = [
  { what: "same-origin image", url: `${ORIGIN}/board_icons/brilliant.png`, destination: "image" },
  { what: "Next static chunk", url: `${ORIGIN}/_next/static/chunks/main.js`, destination: "script" },
  { what: "Google font", url: "https://fonts.gstatic.com/s/x.woff2", destination: "font" },
  { what: "Next stylesheet", url: `${ORIGIN}/_next/static/css/a1b2.css`, destination: "style" },
  { what: "Next font", url: `${ORIGIN}/_next/static/media/a1b2-s.p.woff2`, destination: "font" },
  { what: "next/image", url: `${ORIGIN}/_next/image?url=%2Fimages%2Fa.png&w=64&q=75`, destination: "image" },
  { what: "engine wasm (worker fetch)", url: `${ORIGIN}/workers/sf18-1a3515d5bd9d/stockfish-18-lite-single.wasm` },
];

/**
 * A route whose fetch fails with nothing cached must answer like a network error instead of rejecting (a rejected
 * respondWith is reported as page errors by WebKit: CI run 43246907343). Returns the problems.
 */
export async function failureAnswers(routes) {
  const problems = [];
  for (const r of routes) {
    const h = r.handler;
    if (!h || h.name === "NetworkOnly") continue;
    const plugin = (h.plugins ?? []).find((p) => typeof p.handlerDidError === "function");
    if (!plugin) {
      problems.push(`${h.name}${h.cacheName ? ` "${h.cacheName}"` : ""} has no handlerDidError: a failed fetch rejects`);
      continue;
    }
    const res = await plugin.handlerDidError({ error: new Error("offline"), request: null, event: null });
    if (!res || res.status !== 504) problems.push(`${h.cacheName ?? h.name}: a failed fetch answers ${res ? res.status : "nothing"}, not 504`);
  }
  return problems;
}

const V3_NAVIGATIONS_NETWORK_ONLY = [
  { what: "member document /play", url: `${ORIGIN}/play`, mode: "navigate", destination: "document" },
  { what: "home document /", url: `${ORIGIN}/`, mode: "navigate", destination: "document" },
  { what: "profile document", url: `${ORIGIN}/profile/abc`, mode: "navigate", destination: "document" },
  { what: "share page document", url: `${ORIGIN}/r/abc123`, mode: "navigate", destination: "document" },
  { what: "PGN download", url: `${ORIGIN}/api/games/abc/pgn`, mode: "navigate", destination: "document" },
  { what: "pricing (paywall) document", url: `${ORIGIN}/pricing?reason=required`, mode: "navigate", destination: "document" },
  { what: "catalogue document (per-user chrome until P8)", url: `${ORIGIN}/legends`, mode: "navigate", destination: "document" },
  { what: "games archive", url: `${ORIGIN}/games`, mode: "navigate", destination: "document" },
];
const V3_NO_ROUTE = NEVER_CACHED.filter((r) => r.mode !== "navigate");
const V3_PUBLIC = [
  { what: "about (static marketing)", url: `${ORIGIN}/about`, mode: "navigate", destination: "document" },
  { what: "a blog post", url: `${ORIGIN}/blog/how-to-review`, mode: "navigate", destination: "document" },
];

/** The v3 rules. Returns the problems; logs one line per request. */
export async function checkV3(routes, source, { publicV3 = /["']rc-public["']/.test(source) } = {}) {
  const problems = [];
  const line = (ok, what, h) => console.log(`${ok ? "ok  " : "FAIL"} ${what}: ${h ? `${h.name}${h.cacheName ? ` (${h.cacheName})` : ""}` : "no route"}`);
  for (const req of V3_NAVIGATIONS_NETWORK_ONLY) {
    const h = handlerFor(routes, req);
    const ok = h?.name === "NetworkOnly";
    line(ok, req.what, h);
    if (!ok) problems.push(`${req.what} → ${h ? h.name : "no route"} (must be NetworkOnly: never stored, /offline when it fails)`);
    if (h) {
      const fb = (h.plugins ?? []).find((p) => typeof p.handlerDidError === "function");
      const res = fb ? await fb.handlerDidError({ request: { destination: "document", url: req.url }, error: new Error("offline") }) : null;
      if (!res || res.headers.get("x-rc-test") !== "offline-fallback") problems.push(`${req.what}: a failed navigation does not answer the /offline fallback`);
    }
  }
  for (const req of V3_NO_ROUTE) {
    const h = handlerFor(routes, req);
    line(h === null, req.what, h);
    if (h) problems.push(`${req.what} → ${h.name} (must match no route)`);
  }
  for (const req of V3_PUBLIC) {
    const h = handlerFor(routes, req);
    const ok = publicV3 ? h?.name === "StaleWhileRevalidate" && h.cacheName === "rc-public" : h?.name === "NetworkOnly";
    line(ok, req.what, h);
    if (!ok) problems.push(`${req.what} → ${h ? h.name : "no route"} (expected ${publicV3 ? "rc-public" : "NetworkOnly"})`);
  }
  for (const req of STILL_CACHED) {
    const h = handlerFor(routes, req);
    const ok = Boolean(h) && h.name !== "NetworkOnly";
    line(ok, req.what, h);
    if (!ok) problems.push(`${req.what} is no longer cached`);
  }
  // Only the asset routes must answer 504 (documents answer /offline, checked above).
  const assetRoutes = routes.filter((r) => !["rc-public", "rc-nav"].includes(r.handler?.cacheName));
  problems.push(...(await failureAnswers(assetRoutes)));
  const scripts = importedScripts(source);
  if (!scripts.some((s) => /(^|\/)worker-[0-9a-zA-Z_-]+\.js$/.test(s))) problems.push("sw.js does not import the custom worker (worker-<hash>.js)");
  if (!scripts.some((s) => /(^|\/)fallback-[0-9a-zA-Z_-]+\.js$/.test(s))) problems.push("sw.js does not import the fallback worker (fallback-<hash>.js)");
  // Workbox's generated message handler is `…"SKIP_WAITING"===e.data.type&&self.skipWaiting()`; any other call is the
  // install-time skip that `skipWaiting: true` writes.
  if (/(?<!&&\s*)self\.skipWaiting\(\)/.test(source)) {
    problems.push("sw.js skips waiting on install (the update prompt must decide)");
  }
  return problems;
}

async function main() {
  if (!existsSync(SW)) {
    console.error(`check-sw-routes: ${path.relative(process.cwd(), SW)} not found; run \`pnpm --filter web build\` first.`);
    process.exit(2);
  }
  const source = readFileSync(SW, "utf8");
  const routes = loadRoutes(source);
  const mode = workerMode(source);
  console.log(`check-sw-routes: ${mode} worker${EXPECT ? ` (expected ${EXPECT})` : ""}`);
  if (EXPECT && EXPECT !== mode && !(EXPECT === "v3" && mode === "kill" && process.env.SW_KILL_SWITCH === "1")) {
    console.error(`\ncheck-sw-routes: the built worker is ${mode}, expected ${EXPECT} (NEXT_PUBLIC_PWA_V3 and the build disagree)`);
    process.exit(1);
  }
  if (mode === "kill") {
    const problems = checkKill(routes, source);
    if (problems.length) {
      console.error(`\ncheck-sw-routes: ${problems.length} problem(s):\n- ${problems.join("\n- ")}`);
      process.exit(1);
    }
    console.log("\ncheck-sw-routes: kill worker: no route, no precache, skips waiting.");
    return;
  }
  if (mode === "v3") {
    const problems = await checkV3(routes, source);
    if (problems.length) {
      console.error(`\ncheck-sw-routes: ${problems.length} problem(s):\n- ${problems.join("\n- ")}`);
      process.exit(1);
    }
    console.log(`\ncheck-sw-routes: ${routes.length} routes (v3): navigations never stored, /offline on failure.`);
    return;
  }
  const problems = [];
  for (const req of NEVER_CACHED) {
    const h = handlerFor(routes, req);
    const ok = h === null;
    console.log(`${ok ? "ok  " : "FAIL"} ${req.what}: ${h ? `${h.name}${h.cacheName ? ` (${h.cacheName})` : ""}` : "no route"}`);
    if (!ok) problems.push(`${req.what} → ${h.name}${h.cacheName ? ` "${h.cacheName}"` : ""} (must match no route)`);
  }
  for (const req of STILL_CACHED) {
    const h = handlerFor(routes, req);
    const ok = Boolean(h) && h.name !== "NetworkOnly";
    console.log(`${ok ? "ok  " : "FAIL"} ${req.what}: ${h ? `${h.name}${h.cacheName ? ` (${h.cacheName})` : ""}` : "no route"}`);
    if (!ok) problems.push(`${req.what} is no longer cached`);
  }
  const failures = await failureAnswers(routes);
  console.log(`${failures.length ? "FAIL" : "ok  "} a failed fetch answers 504 on every caching route`);
  problems.push(...failures);
  if (problems.length) {
    console.error(`\ncheck-sw-routes: ${problems.length} problem(s):\n- ${problems.join("\n- ")}`);
    process.exit(1);
  }
  console.log(`\ncheck-sw-routes: ${routes.length} routes, per-user requests never cached.`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();

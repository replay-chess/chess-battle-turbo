// The NEXT_PUBLIC_PWA_V3 service-worker config and its build checks (phase-11 plan §7.6, D11, §9.1, §14.3): the v3
// options (custom worker, /offline fallback, no skip-waiting, the route order), the kill-switch build (no route, no
// precache, worker-kill, skip waiting), the offline-shell precache filter, the rc-public path list, the worker file
// headers, and the check scripts' v3 helpers. The off build is pinned by lib/p11/switches.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import * as pwa from "../config/pwa/p11.mjs";
import { checkOfflineShell } from "./check-sw-precache.mjs";
import { importedScripts, workerMode } from "./check-sw-routes.mjs";

type Route = { urlPattern: (o: { request: { mode: string }; url: URL; sameOrigin: boolean }) => boolean; handler: string; options?: { cacheName?: string } };
type V3 = Record<string, unknown> & { workboxOptions: Record<string, unknown> & { runtimeCaching: Route[] } };

const ON = { NEXT_PUBLIC_PWA_V3: "on", NEXT_PUBLIC_PUBLIC_V3: "on" };

describe("PWA_V3 options", () => {
  const o = pwa.pwaOptions(ON) as V3;
  it("custom worker, /offline fallback, the update prompt decides when to activate", () => {
    assert.equal(o.customWorkerSrc, "worker");
    assert.deepEqual(o.fallbacks, { document: "/offline" });
    assert.equal(o.workboxOptions.skipWaiting, false);
    assert.equal(o.workboxOptions.clientsClaim, false);
    assert.equal(o.register, false);
    assert.equal(o.reloadOnOnline, false);
    assert.deepEqual(o.publicExcludes, ["!**/*"]);
  });

  it("route order: rc-public, the navigation NetworkOnly (with its own failure plugin), then today's assets", () => {
    const names = o.workboxOptions.runtimeCaching.map((r) => r.options?.cacheName);
    assert.deepEqual(names, ["rc-public", "rc-nav", "rc-engine-v18", "next-static", "next-image", "static-image-assets", "google-fonts-webfonts"]);
    const nav = o.workboxOptions.runtimeCaching[1]!;
    assert.equal(nav.handler, "NetworkOnly");
    const u = (p: string) => new URL(`https://app.example${p}`);
    assert.equal(nav.urlPattern({ request: { mode: "navigate" }, url: u("/games"), sameOrigin: true }), true);
    assert.equal(nav.urlPattern({ request: { mode: "cors" }, url: u("/api/me"), sameOrigin: true }), false);
  });

  // regression: sw-offline-while-online (staging pass 8-9-11 M2): one rejected fetch answered "You're Offline" at once.
  it("both document routes recover a failed fetch through worker/navigation.ts (self.rcRecoverNavigation), not straight to /offline", async () => {
    for (const r of o.workboxOptions.runtimeCaching.slice(0, 2)) {
      const plugins = (r.options as { plugins?: { handlerDidError?: (ctx: unknown) => Promise<unknown> }[] }).plugins ?? [];
      assert.equal(plugins[0], pwa.RECOVER_NAVIGATION, r.options?.cacheName);
      assert.equal(plugins.filter((p) => "handlerDidError" in p).length, 1, "one failure plugin, so next-pwa adds none");
    }
    const g = globalThis as unknown as { self?: unknown };
    const had = "self" in g;
    const prev = g.self;
    const calls: string[] = [];
    try {
      g.self = { rcRecoverNavigation: async () => (calls.push("recover"), "page"), fallback: async () => (calls.push("fallback"), "offline") };
      assert.equal(await pwa.RECOVER_NAVIGATION.handlerDidError({ request: {}, error: new TypeError("x") } as never), "page");
      g.self = { fallback: async () => (calls.push("fallback"), "offline") };
      assert.equal(await pwa.RECOVER_NAVIGATION.handlerDidError({ request: {}, error: new TypeError("x") } as never), "offline", "an old worker file: next-pwa's fallback");
      assert.deepEqual(calls, ["recover", "fallback"]);
    } finally {
      if (had) g.self = prev;
      else delete g.self;
    }
  });

  // regression: sw-webkit-cancel-deadlock (CI run 53052466359: WebKit `page.goto` hung for 60 s on the admin pages).
  it("every route that stores a response reads its whole body first on WebKit, and only there", async () => {
    for (const r of o.workboxOptions.runtimeCaching) {
      const plugins = (r.options as { plugins?: unknown[] }).plugins ?? [];
      assert.equal(plugins.includes(pwa.WHOLE_BODY_ON_WEBKIT), r.handler !== "NetworkOnly", r.options?.cacheName);
    }
    const SAFARI = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1";
    const CHROME_IOS = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/140.0.0.0 Mobile/15E148 Safari/604.1";
    const CHROME = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
    const FIREFOX = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0";
    const g = globalThis as unknown as { self?: unknown };
    const had = "self" in g;
    const prev = g.self;
    const through = (userAgent: string, response: Response) => {
      g.self = { navigator: { userAgent } };
      return pwa.WHOLE_BODY_ON_WEBKIT.fetchDidSucceed({ response } as never) as Promise<Response>;
    };
    try {
      for (const ua of [SAFARI, CHROME_IOS]) {
        const net = new Response("body{}", { status: 200, headers: { "content-type": "text/css", "x-a": "1" } });
        const out = await through(ua, net);
        assert.notEqual(out, net, "a new response over the body in memory");
        assert.equal(net.bodyUsed, true);
        assert.deepEqual([out.status, out.headers.get("content-type"), out.headers.get("x-a"), await out.text()], [200, "text/css", "1", "body{}"]);
        const missing = await through(ua, new Response("no", { status: 404 }));
        assert.deepEqual([missing.status, await missing.text()], [404, "no"]);
        for (const same of [new Response(null, { status: 304 }), { type: "opaque", status: 0 } as Response]) assert.equal(await through(ua, same), same);
      }
      for (const ua of [CHROME, FIREFOX]) {
        const net = new Response("x");
        assert.equal(await through(ua, net), net, "other browsers keep streaming");
        assert.equal(net.bodyUsed, false);
      }
    } finally {
      if (had) g.self = prev;
      else delete g.self;
    }
  });

  it("rc-public holds the static marketing pages only; never /, /pricing or the per-user catalogue", () => {
    const pub = o.workboxOptions.runtimeCaching[0]!;
    const hit = (p: string) => pub.urlPattern({ request: { mode: "navigate" }, url: new URL(`https://app.example${p}`), sameOrigin: true });
    for (const p of ["/about", "/help", "/terms", "/blog", "/blog/a-post", "/how-we-grade", "/licenses"]) assert.equal(hit(p), true, p);
    for (const p of ["/", "/pricing", "/legends", "/openings/x", "/learn", "/home", "/play", "/profile/x", "/aboutx"]) assert.equal(hit(p), false, p);
    assert.equal(pub.urlPattern({ request: { mode: "cors" }, url: new URL("https://app.example/about"), sameOrigin: true }), false);
    // The inline regex (copied into sw.js as source) and the exported list agree.
    const re = new RegExp(pwa.PUBLIC_DOCUMENT_SOURCE);
    for (const p of ["/about", "/blog/x", "/", "/pricing", "/legends"]) assert.equal(re.test(p), hit(p), p);
  });

  it("no rc-public without the v3 marketing pages (legacy pages render per-user chrome)", () => {
    const names = (pwa.pwaOptions({ NEXT_PUBLIC_PWA_V3: "on" }) as V3).workboxOptions.runtimeCaching.map((r) => r.options?.cacheName);
    assert.equal(names.includes("rc-public"), false);
    assert.equal(names[0], "rc-nav");
  });

  it("SW_KILL_SWITCH=1: worker-kill, no route, no precache, takes over at once", () => {
    const k = pwa.pwaOptions({ ...ON, SW_KILL_SWITCH: "1" }) as V3;
    assert.equal(k.customWorkerSrc, "worker-kill");
    assert.equal(k.fallbacks, undefined);
    // One route that never matches (Workbox needs a route or a precache).
    assert.equal(k.workboxOptions.runtimeCaching.length, 1);
    assert.equal(k.workboxOptions.runtimeCaching[0]!.options?.cacheName, "rc-kill");
    assert.equal(k.workboxOptions.runtimeCaching[0]!.urlPattern({ request: { mode: "navigate" }, url: new URL("https://app.example/"), sameOrigin: true }), false);
    assert.deepEqual(k.workboxOptions.additionalManifestEntries, []);
    assert.equal(k.workboxOptions.skipWaiting, true);
    assert.equal(k.workboxOptions.clientsClaim, false, "no claim: a fresh page is never reloaded by the kill worker");
    const t = (k.workboxOptions.manifestTransforms as ((e: unknown[]) => { manifest: unknown[] })[])[0]!;
    assert.deepEqual(t([{ url: "/offline" }]).manifest, []);
  });

  it("the worker files are no-cache (a kill build reaches browsers on their next navigation)", () => {
    const rows = pwa.pwaHeaders(ON).map((h: { source: string; headers: { value: string }[] }) => [h.source, h.headers[0]!.value]);
    for (const src of ["/worker-:hash.js", "/fallback-:hash.js", "/swe-worker-:hash.js", "/workbox-:hash.js", "/(sw.js|manifest.json)"]) {
      assert.ok(rows.some(([s, v]: string[]) => s === src && Boolean(v?.includes("max-age=0"))), src);
    }
    // Off: exactly today's three rules.
    assert.equal(pwa.pwaHeaders({}).length, 3);
  });
});

describe("the offline-shell precache", () => {
  const compilation = {
    entrypoints: new Map([
      ["main-app", { getFiles: () => ["static/chunks/webpack-1.js", "static/chunks/framework-2.js", "static/chunks/main-app-3.js", "static/chunks/polyfills-4.js"] }],
      ["app/layout", { getFiles: () => ["static/chunks/app/layout-5.js", "static/css/a.css", "static/chunks/12-6.js.map"] }],
      ["app/(system)/offline/page", { getFiles: () => ["static/chunks/app/(system)/offline/page-7.js", "static/chunks/99-8.js"] }],
      ["app/(app)/home/page", { getFiles: () => ["static/chunks/app/(app)/home/page-9.js"] }],
    ]),
  };
  const e = (url: string) => ({ url, revision: null, size: 1 });
  it("keeps the shell entries' files, the documents and the preloaded fonts; drops the rest", () => {
    const { manifest } = pwa.keepOfflineShell(
      [
        e("/_next/static/chunks/webpack-1.js"),
        e("/_next/static/chunks/framework-2.js"),
        e("/_next/static/chunks/main-app-3.js"),
        e("/_next/static/chunks/polyfills-4.js"),
        e("/_next/static/chunks/app/layout-5.js"),
        e("/_next/static/css/a.css"),
        e("/_next/static/chunks/app/(system)/offline/page-7.js"),
        e("/_next/static/chunks/99-8.js"),
        e("/_next/static/chunks/app/(app)/home/page-9.js"),
        e("/_next/static/media/geist.p.woff2"),
        e("/offline"),
        e("/chess-logo-bnw.png"),
      ],
      compilation,
    );
    assert.deepEqual(
      manifest.map((m: { url: string }) => m.url),
      [
        "/_next/static/chunks/webpack-1.js",
        "/_next/static/chunks/framework-2.js",
        "/_next/static/chunks/main-app-3.js",
        "/_next/static/chunks/app/layout-5.js",
        "/_next/static/css/a.css",
        "/_next/static/chunks/app/(system)/offline/page-7.js",
        "/_next/static/chunks/99-8.js",
        "/_next/static/media/geist.p.woff2",
        "/offline",
      ],
    );
  });

  it("checkOfflineShell: /offline required, no other document", () => {
    const r = (url: string) => ({ url, revision: null });
    assert.deepEqual(checkOfflineShell([r("/offline?__WB_REVISION__=1"), r("/_next/static/chunks/a.js")]), []);
    assert.equal(checkOfflineShell([r("/_next/static/chunks/a.js")]).length, 1);
    assert.equal(checkOfflineShell([r("/offline"), r("/home")]).length, 1);
    assert.deepEqual(checkOfflineShell([r("/offline"), r("/maintenance")]), []);
  });
});

describe("check-sw-routes helpers", () => {
  it("reads the imported scripts and the worker mode", () => {
    const src = 'importScripts("/fallback-abc.js","/worker-def.js");define(["./workbox-1"],function(e){e.registerRoute(()=>1,new e.NetworkOnly({cacheName:"rc-nav"}))});';
    assert.deepEqual(importedScripts(src), ["/fallback-abc.js", "/worker-def.js"]);
    assert.equal(workerMode(src), "v3");
    assert.equal(workerMode('define(["./workbox-1"],function(e){e.registerRoute(()=>1,new e.CacheFirst({cacheName:"next-static"}))})'), "legacy");
  });
});

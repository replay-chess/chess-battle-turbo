// The Phase 11 deploy switches and build seams (interface check R0.1, R0.3; phase-11 plan §7.4 step 8, §7.6, §7.10).
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import * as build from "../../config/build/p11.mjs";
import * as pwa from "../../config/pwa/p11.mjs";
import { CONSENT_BAR, PUBLIC_V3, PWA_V3, SWITCH_ON, p11SwitchesOf } from "./switches";
import { VARIANT_PAIRS } from "./variants.check";

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const ALL_ON = { NEXT_PUBLIC_PUBLIC_V3: "on", NEXT_PUBLIC_CONSENT_BAR: "on", NEXT_PUBLIC_PWA_V3: "on" };

describe("switch rule (lib/p11/switches.ts ↔ config/build/p11.mjs)", () => {
  const cases: Record<string, string | undefined>[] = [
    {},
    ALL_ON,
    { NEXT_PUBLIC_PUBLIC_V3: "on" },
    { NEXT_PUBLIC_CONSENT_BAR: "on", NEXT_PUBLIC_PWA_V3: "off" },
    { NEXT_PUBLIC_PUBLIC_V3: "1", NEXT_PUBLIC_CONSENT_BAR: "true", NEXT_PUBLIC_PWA_V3: "ON" },
    { NEXT_PUBLIC_PUBLIC_V3: " on", NEXT_PUBLIC_PWA_V3: "" },
  ];

  it("only the exact value \"on\" turns a switch on", () => {
    assert.equal(SWITCH_ON, "on");
    assert.deepEqual(p11SwitchesOf({}), { publicV3: false, consentBar: false, pwaV3: false });
    assert.deepEqual(p11SwitchesOf(ALL_ON), { publicV3: true, consentBar: true, pwaV3: true });
    assert.deepEqual(p11SwitchesOf(cases[4]!), { publicV3: false, consentBar: false, pwaV3: false });
    assert.deepEqual(p11SwitchesOf(cases[5]!), { publicV3: false, consentBar: false, pwaV3: false });
  });

  it("the TypeScript and the next.config rules agree", () => {
    for (const env of cases) assert.deepEqual(build.p11SwitchesOf(env), p11SwitchesOf(env), JSON.stringify(env));
  });

  it("the constants follow the process env (off unless the test env says on)", () => {
    assert.equal(PUBLIC_V3, process.env.NEXT_PUBLIC_PUBLIC_V3 === "on");
    assert.equal(CONSENT_BAR, process.env.NEXT_PUBLIC_CONSENT_BAR === "on");
    assert.equal(PWA_V3, process.env.NEXT_PUBLIC_PWA_V3 === "on");
  });
});

describe("config/build/p11.mjs headers (§7.4 step 8)", () => {
  it("off: no header rule (the response headers are today's)", () => {
    assert.deepEqual(build.p11Headers({}), []);
    assert.deepEqual(build.p11Headers({ NEXT_PUBLIC_CONSENT_BAR: "on", NEXT_PUBLIC_PWA_V3: "on" }), []);
  });

  it("on: noindex on every auth and system page", () => {
    const rules = build.p11Headers({ NEXT_PUBLIC_PUBLIC_V3: "on" }) as { source: string; has?: unknown; headers: unknown }[];
    const pages = rules.filter((r) => !r.has);
    assert.deepEqual(
      pages.map((r) => r.source),
      ["/sign-in/:path*", "/sign-up/:path*", "/reset-password", "/sso-callback", "/offline", "/maintenance", "/too-many-requests", "/dev/:path*"],
    );
    for (const r of pages) assert.deepEqual(r.headers, [{ key: "X-Robots-Tag", value: "noindex, nofollow" }]);
  });

  it("on: a tag filter of the blog index is noindex, follow (S6, FIX-1)", () => {
    const rules = build.p11Headers({ NEXT_PUBLIC_PUBLIC_V3: "on" }) as { source: string; has?: unknown; headers: unknown }[];
    assert.deepEqual(rules.filter((r) => r.has), [
      { source: "/blog", has: [{ type: "query", key: "tag" }], headers: [{ key: "X-Robots-Tag", value: "noindex, follow" }] },
    ]);
  });
});

describe("config/build/p11.mjs variant points (R0.3)", () => {
  it("maps an OFF request to its ON sibling", () => {
    assert.equal(build.onVariantRequest("./_p11/root.p11-off"), "./_p11/root.p11-on");
    assert.equal(build.onVariantRequest("../_p11/app-pwa.pwa-off"), "../_p11/app-pwa.pwa-on");
    assert.equal(build.onVariantRequest("./ConsentMount.consent-off"), "./ConsentMount.consent-on");
    assert.equal(build.onVariantRequest("./AppProviders.p11-off.tsx"), "./AppProviders.p11-on.tsx");
    assert.equal(build.onVariantRequest("@/components/providers/AppProviders"), "@/components/providers/AppProviders");
    assert.equal(build.VARIANT_OFF_REQUEST.test("./x.p11-offline"), false);
  });

  it("off: the webpack config is untouched; on: one module-replacement plugin that swaps only the tags switched on", () => {
    class FakeReplacement {
      constructor(
        readonly re: RegExp,
        readonly fn: (r: { request?: string }) => void,
      ) {}
    }
    class FakeDefine {
      static runtimeValue = (fn: () => string, uncached: boolean) => ({ fn, uncached });
      constructor(readonly definitions: Record<string, { fn: () => string; uncached: boolean }>) {}
    }
    const webpack = { NormalModuleReplacementPlugin: FakeReplacement, DefinePlugin: FakeDefine };
    const off = { plugins: [] as unknown[] };
    assert.equal(build.p11Webpack(off, { webpack, isServer: true, nextRuntime: "nodejs" }, {}), off);
    assert.equal(off.plugins.length, 0);
    const on = { plugins: [] as unknown[] };
    build.p11Webpack(on, { webpack, isServer: false }, { NEXT_PUBLIC_PUBLIC_V3: "on" });
    assert.equal(on.plugins.length, 1, "the client compilation gets the replacement only");
    const plugin = on.plugins[0] as FakeReplacement;
    for (const [request, expected] of [
      ["./_p11/marketing.p11-off", "./_p11/marketing.p11-on"],
      ["../_p11/app-pwa.pwa-off", "../_p11/app-pwa.pwa-off"],
      ["./ConsentMount.consent-off", "./ConsentMount.consent-off"],
    ] as const) {
      const resource = { request };
      assert.ok(plugin.re.test(request));
      plugin.fn(resource);
      assert.equal(resource.request, expected, request);
    }
    const pwaOnly = { plugins: [] as unknown[] };
    build.p11Webpack(pwaOnly, { webpack, isServer: false }, { NEXT_PUBLIC_PWA_V3: "on" });
    const pwaPlugin = pwaOnly.plugins[0] as FakeReplacement;
    const a = { request: "../_p11/app-pwa.pwa-off" };
    const b = { request: "./_p11/root.p11-off" };
    pwaPlugin.fn(a);
    pwaPlugin.fn(b);
    assert.deepEqual([a.request, b.request], ["../_p11/app-pwa.pwa-on", "./_p11/root.p11-off"]);
    const server = { plugins: [] as unknown[] };
    build.p11Webpack(server, { webpack, isServer: true, nextRuntime: "nodejs" }, { NEXT_PUBLIC_PUBLIC_V3: "on" });
    assert.equal(server.plugins.length, 3, "the Node server compilation also gets the known pages and writes the switch marker");
    // INTEGRATE-3: server and edge compilations of PUBLIC_V3 builds define the app's page patterns for the classifier
    // (config/build/known-pages.mjs), re-read on every compilation; client compilations and PWA-only builds do not.
    const define = server.plugins[1] as FakeDefine;
    assert.ok(define instanceof FakeDefine);
    const known = define.definitions["process.env.P11_KNOWN_PAGES"]!;
    assert.equal(known.uncached, true);
    const list = JSON.parse(JSON.parse(known.fn())) as string[];
    assert.ok(list.includes("/") && list.includes("/home") && list.includes("/sign-in/(.*)"), "known pages read from app/");
    const edge = { plugins: [] as unknown[] };
    build.p11Webpack(edge, { webpack, isServer: true, nextRuntime: "edge" }, { NEXT_PUBLIC_PUBLIC_V3: "on" });
    assert.deepEqual(edge.plugins.map((x) => (x as object).constructor.name), ["FakeReplacement", "FakeDefine"]);
    const pwaServer = { plugins: [] as unknown[] };
    build.p11Webpack(pwaServer, { webpack, isServer: true, nextRuntime: "edge" }, { NEXT_PUBLIC_PWA_V3: "on" });
    assert.equal(pwaServer.plugins.some((x) => x instanceof FakeDefine), false, "PUBLIC_V3 off: no known pages");
  });

  it("every *.{p11,pwa,consent}-off.tsx has its -on sibling and is listed in variants.check.ts", () => {
    const found: string[] = [];
    for (const dir of ["app", "components", "lib"]) {
      for (const f of readdirSync(path.join(WEB, dir), { recursive: true }) as string[]) {
        if (/\.(p11|pwa|consent)-off\.tsx$/.test(f)) found.push(path.join(dir, f).split(path.sep).join("/"));
      }
    }
    assert.deepEqual([...found].sort(), [...VARIANT_PAIRS].sort());
    for (const off of found) {
      const on = off.replace(/-off\.tsx$/, "-on.tsx");
      assert.ok(readdirSync(path.join(WEB, path.dirname(on))).includes(path.basename(on)), on);
    }
  });
});

describe("config/pwa/p11.mjs while NEXT_PUBLIC_PWA_V3 is off (today's service worker, unchanged)", () => {
  const opts = pwa.pwaOptions({}) as Record<string, unknown> & { workboxOptions: Record<string, unknown> };

  it("keeps today's options", () => {
    assert.equal(opts.dest, "public");
    assert.equal(opts.register, false);
    assert.equal(opts.cacheOnFrontEndNav, false);
    assert.equal(opts.aggressiveFrontEndNavCaching, false);
    assert.equal(opts.reloadOnOnline, false);
    assert.equal(opts.cacheStartUrl, false);
    assert.equal(opts.dynamicStartUrl, false);
    assert.equal(opts.extendDefaultRuntimeCaching, false);
    assert.deepEqual(opts.publicExcludes, ["!**/*"]);
    assert.equal(opts.workboxOptions.skipWaiting, true);
    assert.equal(opts.workboxOptions.clientsClaim, true);
    assert.equal("customWorkerSrc" in opts, false);
    assert.equal("fallbacks" in opts, false);
  });

  it("keeps today's five runtime caches, in order", () => {
    const caches = (opts.workboxOptions.runtimeCaching as { options: { cacheName: string } }[]).map((r) => r.options.cacheName);
    assert.deepEqual(caches, ["rc-engine-v18", "next-static", "next-image", "static-image-assets", "google-fonts-webfonts"]);
  });

  it("keeps today's precache exclusions (nothing precached)", () => {
    const exclude = opts.workboxOptions.exclude as unknown[];
    assert.equal(exclude.length, 5);
    const keep = exclude[4] as (a: { asset: { name: string } }) => boolean;
    assert.equal(keep({ asset: { name: "static/chunks/app/layout-abc.js" } }), true, "every asset is excluded");
  });

  it("keeps today's worker headers, in order", () => {
    assert.deepEqual(
      pwa.pwaHeaders({}).map((h: { source: string; headers: { value: string }[] }) => [h.source, h.headers[0]!.value]),
      [
        ["/workers/:path*", "public, max-age=0, must-revalidate"],
        ["/workers/sf18-:hash/:path*", "public, max-age=31536000, immutable"],
        ["/(sw.js|manifest.json)", "public, max-age=0, must-revalidate"],
      ],
    );
  });
});

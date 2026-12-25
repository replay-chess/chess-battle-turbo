// The bundle budget gate (scripts/check-bundle-budgets.mjs) on a synthetic `next build` output.
// regression: p3-budgets-report-only (FIX-2, review round 2): the P3 route rows were `report: true`, so /review at
// 455 kB against its 300 kB budget passed the build.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), "check-bundle-budgets.mjs");
const ROUTES = [
  "/(app)/game/[ref]/page",
  "/(app)/review/[ref]/page",
  "/(app)/review/[ref]/complete/page",
  "/(app)/review/[ref]/share/page",
  "/(app)/review/[ref]/legend/page",
  "/(app)/games/page",
  "/(app)/practice/page",
  "/r/[code]/page",
  // Moved into the (marketing) route group by Phase 11 (D1).
  "/(marketing)/how-we-grade/page",
  // Phase 4 (§9.6)
  ...["welcome", "link", "confirm", "level", "goals", "plan", "activating", "done"].map((s) => `/onboarding/(flow)/${s}/page`),
  "/checkout/activating/page",
  "/(app)/settings/connected/page",
  // Phase 5 (§9.5)
  "/(app)/home/page",
  "/(app)/train/(hub)/page",
  "/(app)/train/bank/(list)/page",
  "/(app)/train/session/[ref]/summary/page",
  "/(app)/train/session/[ref]/page",
  "/(app)/train/bank/session/page",
  "/(app)/train/puzzles/page",
  // Phase 6 (§9.3)
  "/(app)/train/weakness/page",
  "/(app)/train/weakness/[pattern]/page",
  // Phase 7 (§9.1)
  "/(app)/review/[ref]/coach/page",
  "/(app)/coach/page",
  // Phase 8 (§9.5)
  ...[
    "legends/positions",
    "legends/positions/[slug]",
    "legends",
    "legends/[slug]",
    "openings",
    "openings/eco/[letter]",
    "openings/[slug]",
    "learn/legends",
    "learn/openings",
    "learn/openings/drill/[slug]",
  ].map((p) => `/(marketing)/(learn)/${p}/page`),
  "/(app)/learn/lessons/[slug]/page",
  "/(app)/play/legend/[slug]/page",
  // Phase 9 (§9.5)
  "/(app)/play/(hub)/page",
  "/(app)/play/online/page",
  "/(app)/play/friend/[code]/page",
  "/(app)/join/[code]/page",
  "/(app)/s/[code]/page",
  // Phase 10 (§9.4)
  "/(app)/u/[username]/page",
  "/(marketing)/p/[username]/page",
  "/(app)/profile/edit/page",
  ...["(all)", "board", "pieces", "appearance", "sounds", "notifications", "training", "account", "membership"].map((s) => `/(app)/settings/${s}/page`),  // Phase 12 (§9.5)
  ...["tournaments/(list)", "t/[slug]/(room)", "t/[slug]/join", "t/[slug]/results"].map((p) => `/(app)/${p}/page`),
];

/** One webpack chunk file holding one module of about `kb` kB gzipped. */
function webpackChunk(id: number, kb: number): string {
  // Incompressible like the plain chunks (the module wrapper adds ~60 bytes).
  const body = randomBytes(Math.round((kb * 1000) / 1.01)).toString("latin1");
  return `(self.webpackChunk_N_E=self.webpackChunk_N_E||[]).push([[${id}],{${id}:(e,t,r)=>{r.v="${body}"}}]);`;
}

/**
 * A dist dir where every route loads one shared 50 kB chunk plus its own chunk of `own[route]` kB (incompressible).
 * `handlers` lists routes served by a route handler instead (no page entry; server/app-paths-manifest.json).
 */
function dist(own: Record<string, number>, handlers: string[] = []): string {
  const dir = mkdtempSync(path.join(tmpdir(), "bundle-budget-"));
  mkdirSync(path.join(dir, "static", "chunks"), { recursive: true });
  let moduleId = 1000;
  const chunk = (name: string, kb: number) => {
    // Random bytes do not compress: gzip adds about 1 %, so this lands on `kb` gzipped. Wrapped as one webpack module
    // (its own id), as `next build` writes chunks: the P7 rows count modules.
    writeFileSync(path.join(dir, "static", "chunks", name), webpackChunk(moduleId++, kb));
    return `static/chunks/${name}`;
  };
  const shared = chunk("shared.js", 50);
  const pages: Record<string, string[]> = {};
  ROUTES.forEach((r, i) => {
    if (!handlers.includes(r)) pages[r] = [shared, chunk(`own-${i}.js`, own[r] ?? 10)];
  });
  writeFileSync(path.join(dir, "app-build-manifest.json"), JSON.stringify({ pages }));
  mkdirSync(path.join(dir, "server", "chunks"), { recursive: true });
  const appPaths = Object.fromEntries(handlers.map((r) => [r.replace(/\/page$/, "/route"), "app/route.js"]));
  writeFileSync(path.join(dir, "server", "app-paths-manifest.json"), JSON.stringify(appPaths));
  writeFileSync(path.join(dir, "build-manifest.json"), JSON.stringify({ rootMainFiles: [shared] }));
  return dir;
}

const run = (dir: string) => spawnSync(process.execPath, [SCRIPT, "--dist", dir], { encoding: "utf8", env: { ...process.env, GITHUB_STEP_SUMMARY: "" } });

/** A dist dir with a root layout entry: `rootKb` of root-layout code that `/onboarding/(flow)/welcome/page` reuses. */
function distWithRootLayout(rootKb: number, ownKb: number): string {
  const dir = dist({ "/onboarding/(flow)/welcome/page": ownKb });
  const manifest = JSON.parse(require("node:fs").readFileSync(path.join(dir, "app-build-manifest.json"), "utf8")) as { pages: Record<string, string[]> };
  const name = "root-layout.js";
  writeFileSync(path.join(dir, "static", "chunks", name), randomBytes(Math.round((rootKb * 1000) / 1.01)).toString("latin1"));
  const shared = manifest.pages["/onboarding/(flow)/welcome/page"]![0]!;
  manifest.pages["/layout"] = [shared, `static/chunks/${name}`];
  manifest.pages["/onboarding/(flow)/welcome/page"]!.push(`static/chunks/${name}`);
  writeFileSync(path.join(dir, "app-build-manifest.json"), JSON.stringify(manifest));
  return dir;
}

describe("check-bundle-budgets", () => {
  it("passes when every route is under its budget", () => {
    const out = run(dist({}));
    assert.equal(out.status, 0, out.stdout + out.stderr);
    assert.match(out.stdout, /\*\*OK\*\*/);
  });

  it("fails the build for a P3 route over its budget (/review ≤ 300, /games ≤ 230, /r ≤ 120, /how-we-grade ≤ 180)", () => {
    for (const [route, label, kb] of [
      ["/(app)/review/[ref]/page", "/review/[ref]", 260],
      ["/(app)/games/page", "/games", 190],
      ["/r/[code]/page", "/r/[code]", 80],
      ["/(marketing)/how-we-grade/page", "/how-we-grade", 140],
    ] as const) {
      const out = run(dist({ [route]: kb }));
      assert.equal(out.status, 1, `${label}: ${out.stdout}`);
      assert.ok(out.stdout.includes(`${label} First Load JS`) && out.stdout.includes("is over its budget"), out.stdout);
      assert.doesNotMatch(out.stdout, /not blocking|reported/);
    }
  });

  it("fails the build for a P4 route over its budget (steps ≤ 140, activating ≤ 168, done and checkout ≤ 165, Connected ≤ 230)", () => {
    for (const [route, label, kb] of [
      ["/onboarding/(flow)/link/page", "/onboarding/link", 100],
      ["/onboarding/(flow)/done/page", "/onboarding/done", 125],
      ["/onboarding/(flow)/activating/page", "/onboarding/activating", 128],
      ["/checkout/activating/page", "/checkout/activating", 125],
      ["/(app)/settings/connected/page", "/settings/connected", 190],
    ] as const) {
      const out = run(dist({ [route]: kb }));
      assert.equal(out.status, 1, `${label}: ${out.stdout}`);
      assert.ok(out.stdout.includes(`${label} First Load JS`) && out.stdout.includes("is over its budget"), out.stdout);
      assert.doesNotMatch(out.stdout, /not blocking|reported/);
    }
  });

  it("fails the build for a P9 route over its budget (/play ≤ 230, /play/online ≤ 250, friend ≤ 240, /join and /s ≤ 200)", () => {
    for (const [route, label, kb] of [
      ["/(app)/play/(hub)/page", "/play", 190],
      ["/(app)/play/online/page", "/play/online", 210],
      ["/(app)/play/friend/[code]/page", "/play/friend/[code]", 200],
      ["/(app)/join/[code]/page", "/join/[code]", 160],
      ["/(app)/s/[code]/page", "/s/[code]", 160],
    ] as const) {
      const out = run(dist({ [route]: kb }));
      assert.equal(out.status, 1, `${label}: ${out.stdout}`);
      assert.ok(out.stdout.includes(`${label} First Load JS`) && out.stdout.includes("is over its budget"), out.stdout);
      assert.doesNotMatch(out.stdout, /not blocking|reported/);
    }
  });

  it("fails the build for a P10 route over its budget (§9.4: /u ≤ 250, /p ≤ 180, Settings 230-260, /profile/edit ≤ 230)", () => {
    for (const [route, label, limit] of [
      ["/(app)/u/[username]/page", "/u/[username]", 250],
      ["/(marketing)/p/[username]/page", "/p/[username]", 180],
      ["/(app)/profile/edit/page", "/profile/edit", 230],
      ["/(app)/settings/(all)/page", "/settings", 260],
      ["/(app)/settings/board/page", "/settings/board", 260],
      ["/(app)/settings/pieces/page", "/settings/pieces", 260],
      ["/(app)/settings/appearance/page", "/settings/appearance", 260],
      ["/(app)/settings/sounds/page", "/settings/sounds", 230],
      ["/(app)/settings/notifications/page", "/settings/notifications", 230],
      ["/(app)/settings/training/page", "/settings/training", 230],
      ["/(app)/settings/account/page", "/settings/account", 240],
      ["/(app)/settings/membership/page", "/settings/membership", 240],
    ] as const) {
      // Within budget (shared 50 kB + own 10 kB) the row is reported with its budget; shared + an own chunk of the
      // whole limit is over it.
      const under = run(dist({}));
      assert.equal(under.status, 0, `${label} under: ${under.stdout}`);
      assert.match(under.stdout, new RegExp(`\\| ${label.replace(/[[\]/]/g, "\\$&")} First Load JS \\| [\\d.]+ kB \\(budget ${limit} kB`));
      const out = run(dist({ [route]: limit - 45 }));
      assert.equal(out.status, 1, `${label}: ${out.stdout}`);
      assert.ok(out.stdout.includes(`${label} First Load JS`) && out.stdout.includes(`is over its budget ${limit} kB`), out.stdout);
    }
    // A missing P10 page fails (the pages exist in every build; account-v3 decides at request time).
    const dir = dist({});
    const manifestFile = path.join(dir, "app-build-manifest.json");
    const manifest = JSON.parse(require("node:fs").readFileSync(manifestFile, "utf8")) as { pages: Record<string, string[]> };
    delete manifest.pages["/(app)/settings/membership/page"];
    writeFileSync(manifestFile, JSON.stringify(manifest));
    const missing = run(dir);
    assert.equal(missing.status, 1, missing.stdout);
    assert.ok(missing.stdout.includes("route /settings/membership (/(app)/settings/membership/page) is not in app-build-manifest.json"), missing.stdout);
  });

  it("fails the build for a P12 route over its budget (§9.5: shared ≤ 200 kB + /tournaments ≤ 26 since Clerk Core 3, /t/[slug] ≤ 45, join and results ≤ 20)", () => {
    const P12 = [
      ["/(app)/tournaments/(list)/page", "/tournaments", 26],
      ["/(app)/t/[slug]/(room)/page", "/t/[slug]", 45],
      ["/(app)/t/[slug]/join/page", "/t/[slug]/join", 20],
      ["/(app)/t/[slug]/results/page", "/t/[slug]/results", 20],
    ] as const;
    const esc = (s: string) => s.replace(/[[\]/]/g, "\\$&");
    const under = run(dist({}));
    assert.equal(under.status, 0, under.stdout);
    for (const [, label, limit] of P12) {
      assert.match(under.stdout, new RegExp(`\\| ${esc(label)} First Load JS \\| [\\d.]+ kB \\(budget ${200 + limit} kB; route [\\d.]+ kB of ${limit} kB`));
    }
    for (const [route, label, limit] of P12) {
      // The route's own files (next build's Size column) over N kB fail even though the First Load is under 200 + N.
      const own = run(dist({ [route]: limit + 5 }));
      assert.equal(own.status, 1, `${label} route: ${own.stdout}`);
      assert.ok(own.stdout.includes(`${label} route JS (next build's Size: files no other route loads)`) && own.stdout.includes(`over its budget ${limit} kB`), own.stdout);
      // A chunk the route shares with another route does not count as its Size, but it does count in its First Load.
      const dir = dist({});
      writeFileSync(path.join(dir, "static", "chunks", "big.js"), webpackChunk(9000, 200));
      const manifestFile = path.join(dir, "app-build-manifest.json");
      const manifest = JSON.parse(require("node:fs").readFileSync(manifestFile, "utf8")) as { pages: Record<string, string[]> };
      manifest.pages[route]!.push("static/chunks/big.js");
      manifest.pages["/(app)/games/page"]!.push("static/chunks/big.js");
      writeFileSync(manifestFile, JSON.stringify(manifest));
      const first = run(dir);
      assert.equal(first.status, 1, `${label} first load: ${first.stdout}`);
      assert.ok(first.stdout.includes(`${label} First Load JS`) && first.stdout.includes(`is over its budget ${200 + limit} kB`), first.stdout);
      assert.ok(!first.stdout.includes(`${label} route JS`), first.stdout);
    }
    // /tournaments, the join and the results pages refuse chess.js; the room may load it (P2's read-only board).
    const chessJs = 'throw new Error("Invalid FEN: piece data is invalid; \'/\'-delimited rows")';
    for (const [route, label, refused] of [
      ["/(app)/tournaments/(list)/page", "/tournaments", true],
      ["/(app)/t/[slug]/join/page", "/t/[slug]/join", true],
      ["/(app)/t/[slug]/results/page", "/t/[slug]/results", true],
      ["/(app)/t/[slug]/(room)/page", "/t/[slug]", false],
    ] as const) {
      const dir = dist({});
      writeFileSync(path.join(dir, "static", "chunks", "lib.js"), chessJs);
      const manifestFile = path.join(dir, "app-build-manifest.json");
      const manifest = JSON.parse(require("node:fs").readFileSync(manifestFile, "utf8")) as { pages: Record<string, string[]> };
      manifest.pages[route]!.push("static/chunks/lib.js");
      writeFileSync(manifestFile, JSON.stringify(manifest));
      const out = run(dir);
      assert.equal(out.status, refused ? 1 : 0, `${label}: ${out.stdout}`);
      if (refused) assert.ok(out.stdout.includes(`${label} loads chess.js in static/chunks/lib.js`), out.stdout);
    }
    // A missing P12 page fails (the pages exist in every build; tournaments-v3 decides at request time).
    const dir = dist({});
    const manifestFile = path.join(dir, "app-build-manifest.json");
    const manifest = JSON.parse(require("node:fs").readFileSync(manifestFile, "utf8")) as { pages: Record<string, string[]> };
    delete manifest.pages["/(app)/t/[slug]/results/page"];
    writeFileSync(manifestFile, JSON.stringify(manifest));
    const missing = run(dir);
    assert.equal(missing.status, 1, missing.stdout);
    assert.ok(missing.stdout.includes("route /t/[slug]/results (/(app)/t/[slug]/results/page) is not in app-build-manifest.json"), missing.stdout);
  });

  it("fails the build when Notifications loads web-push or the guest profile loads the shell, the socket client or chess.js", () => {
    const withChunk = (route: string, text: string) => {
      const dir = dist({});
      writeFileSync(path.join(dir, "static", "chunks", "lib.js"), text);
      const manifestFile = path.join(dir, "app-build-manifest.json");
      const manifest = JSON.parse(require("node:fs").readFileSync(manifestFile, "utf8")) as { pages: Record<string, string[]> };
      manifest.pages[route]!.push("static/chunks/lib.js");
      writeFileSync(manifestFile, JSON.stringify(manifest));
      return run(dir);
    };
    const webPush = "throw new Error('The GCM API Key should be a non-empty string or null.')";
    const notif = withChunk("/(app)/settings/notifications/page", webPush);
    assert.equal(notif.status, 1, notif.stdout);
    assert.ok(notif.stdout.includes("/settings/notifications loads web-push in static/chunks/lib.js"), notif.stdout);
    const GUEST = "/(marketing)/p/[username]/page";
    for (const [lib, text] of [
      ["socket.io-client", 'this.onError("xhr poll error",e)'],
      ["clerk", 'const p="@clerk/clerk-react";'],
      ["clerk", 'const p="@clerk/react";'],
      ["chess.js", 'throw new Error("Invalid FEN: piece data is invalid; \'/\'-delimited rows")'],
      ["posthog-js", 'console.log("[PostHog.js]",e)'],
    ] as const) {
      const out = withChunk(GUEST, text);
      assert.equal(out.status, 1, `${lib}: ${out.stdout}`);
      assert.ok(out.stdout.includes(`/p/[username] loads ${lib} in static/chunks/lib.js`), out.stdout);
    }
    // TanStack Query is allowed on the guest profile (its tabs read the public player endpoints); the signed-in
    // Settings pages may load Clerk, the socket client and Query (the (app) shell).
    assert.equal(withChunk(GUEST, 'throw new Error("Missing queryFn")').status, 0);
    assert.equal(withChunk("/(app)/settings/account/page", 'const p="@clerk/clerk-react";this.onError("xhr poll error",e)').status, 0);
  });

  it("fails the build for a P5 route over its page-specific budget (Home/Train/bank/summary ≤ 100, runners ≤ 155)", () => {
    for (const [route, label, kb, limit] of [
      ["/(app)/home/page", "/home", 110, 100],
      ["/(app)/train/(hub)/page", "/train", 110, 100],
      ["/(app)/train/bank/(list)/page", "/train/bank", 110, 100],
      ["/(app)/train/session/[ref]/summary/page", "/train/session/[ref]/summary", 110, 100],
      ["/(app)/train/bank/session/page", "/train/bank/session", 165, 155],
      ["/(app)/train/puzzles/page", "/train/puzzles", 165, 155],
    ] as const) {
      const out = run(dist({ [route]: kb }));
      assert.equal(out.status, 1, `${label}: ${out.stdout}`);
      assert.ok(out.stdout.includes(`${label} page-specific JS`) && out.stdout.includes(`over its budget ${limit} kB`), out.stdout);
    }
    // Under both limits: the runner at 120 kB of its own (≈ 140 kB gzipped as written; 200 kB in all).
    const ok = run(dist({ "/(app)/train/bank/session/page": 120 }));
    assert.equal(ok.status, 0, ok.stdout);
    assert.match(ok.stdout, /\/train\/bank\/session First Load JS \| [\d.]+ kB \(budget 300 kB; page-specific [\d.]+ kB of 155 kB/);
  });

  it("fails the build when a lazily loaded chunk carries CSS (regression: webkit-lazy-css-event)", () => {
    // webpack's runtime chunk, as next build writes it: `miniCssF` maps the lazy chunks that load a stylesheet.
    const runtime = (map: string) =>
      `a.miniCssF=e=>"static/css/"+({${map}})[e]+".css",a.g=function(){};a.f.miniCss=(t,c)=>{({${map ? "9153:1" : ""}})[t]&&c.push(t)};`;
    const lazy = dist({});
    writeFileSync(path.join(lazy, "static", "chunks", "webpack-f250f552b2f3b156.js"), runtime('3512:"d36dad424cb297f0",9153:"38040c02859d87fe"'));
    const out = run(lazy);
    assert.equal(out.status, 1, out.stdout);
    assert.match(out.stdout, /a lazily loaded chunk loads static\/css\/38040c02859d87fe\.css at runtime/);
    assert.match(out.stdout, /static\/css\/d36dad424cb297f0\.css/);
    const none = dist({});
    writeFileSync(path.join(none, "static", "chunks", "webpack-f250f552b2f3b156.js"), runtime(""));
    const ok = run(none);
    assert.equal(ok.status, 0, ok.stdout);
  });

  it("fails the build when the one lazily loaded chunk with CSS is inlined in the runtime (INTEGRATE-2: the drill kit)", () => {
    // With a single such stylesheet webpack writes its name, not a map: `miniCssF=e=>"static/css/<hash>.css"`.
    const one = dist({});
    writeFileSync(
      path.join(one, "static", "chunks", "webpack-3b6a514b2467c527.js"),
      'a.miniCssF=e=>"static/css/3f8085347a2d6024.css",a.g=function(){};a.f.miniCss=(t,c)=>{({29285:1})[t]&&c.push(t)};',
    );
    const out = run(one);
    assert.equal(out.status, 1, out.stdout);
    assert.match(out.stdout, /a lazily loaded chunk loads static\/css\/3f8085347a2d6024\.css at runtime/);
  });

  it("fails the build when a P5 route loads ts-fsrs (previews arrive in the payload; FSRS is server-only)", () => {
    const dir = dist({});
    const name = "fsrs.js";
    writeFileSync(path.join(dir, "static", "chunks", name), 'var d={request_retention:.9,maximum_interval:36500,enable_short_term:!0,learning_steps:["1m","10m"]};');
    const manifest = JSON.parse(require("node:fs").readFileSync(path.join(dir, "app-build-manifest.json"), "utf8")) as { pages: Record<string, string[]> };
    manifest.pages["/(app)/train/puzzles/page"]!.push(`static/chunks/${name}`);
    writeFileSync(path.join(dir, "app-build-manifest.json"), JSON.stringify(manifest));
    const out = run(dir);
    assert.equal(out.status, 1, out.stdout);
    assert.ok(out.stdout.includes("/train/puzzles loads ts-fsrs in static/chunks/fsrs.js"), out.stdout);
  });

  it("fails the build for a P6 route over its page-specific budget (/train/weakness and its drill route ≤ 90)", () => {
    // Under the limit: 65 kB of its own (≈ 76 kB gzipped as written).
    const ok = run(dist({ "/(app)/train/weakness/page": 65, "/(app)/train/weakness/[pattern]/page": 65 }));
    assert.equal(ok.status, 0, ok.stdout);
    for (const [route, label] of [
      ["/(app)/train/weakness/page", "/train/weakness"],
      ["/(app)/train/weakness/[pattern]/page", "/train/weakness/[pattern]"],
    ] as const) {
      const out = run(dist({ [route]: 95 }));
      assert.equal(out.status, 1, out.stdout);
      assert.ok(out.stdout.includes(`- ${label} page-specific JS`) && out.stdout.includes("over its budget 90 kB"), out.stdout);
    }
  });

  it("Phase 13 middleware row: server/middleware.js ≤ +2 kB over its baseline and ≤ 150 kB; a manifest without the file fails", () => {
    const withMiddleware = (kb: number, files = ["server/edge-runtime-webpack.js", "server/middleware.js"]) => {
      const dir = dist({});
      // Raw random bytes: gzip leaves them at their size (+ a few bytes of framing).
      writeFileSync(path.join(dir, "server", "edge-runtime-webpack.js"), randomBytes(1000));
      writeFileSync(path.join(dir, "server", "middleware.js"), randomBytes(kb * 1000 - 100));
      writeFileSync(path.join(dir, "server", "middleware-manifest.json"), JSON.stringify({ version: 3, middleware: { "/": { files } } }));
      return dir;
    };
    // Baseline 129.7 kB since the Clerk Core 3 SDK (116.5 kB before P13 + 13.2 kB of SDK growth).
    const ok = run(withMiddleware(130));
    assert.equal(ok.status, 0, ok.stdout);
    assert.match(ok.stdout, /\| Middleware \(server\/middleware\.js\) \| 13\d\.\d kB \(budget 150 kB; \+\d\.\d kB over .*budget \+2 kB; whole edge bundle/);
    const grown = run(withMiddleware(133));
    assert.equal(grown.status, 1, grown.stdout);
    // The baseline is the base before P13 (115.8 kB, verify-1 re-run N11), not a tree with P13 in it.
    assert.match(grown.stdout, /- middleware grew \d\.\d kB over its baseline 129\.7 kB @ 0492a43f \(dev before the P13 merge\) \+ the Clerk Core 3 SDK/);
    const huge = run(withMiddleware(151));
    assert.equal(huge.status, 1, huge.stdout);
    assert.match(huge.stdout, /- middleware 15\d\.\d kB is over its budget 150 kB/);
    const unlisted = run(withMiddleware(130, ["server/edge-runtime-webpack.js"]));
    assert.equal(unlisted.status, 1, unlisted.stdout);
    assert.match(unlisted.stdout, /the middleware manifest does not list server\/middleware\.js/);
    // Unit fixtures without the manifest (every other case here) skip the row.
    assert.doesNotMatch(run(dist({})).stdout, /\| Middleware/);
  });

  it("/r/[code] as a route handler has no client JS; missing altogether it fails", () => {
    const ok = run(dist({}, ["/r/[code]/page"]));
    assert.equal(ok.status, 0, ok.stdout);
    assert.match(ok.stdout, /\/r\/\[code\] First Load JS \| 0\.0 kB \(budget 120 kB, route handler, no client JS/);
    const dir = dist({}, ["/r/[code]/page"]);
    writeFileSync(path.join(dir, "server", "app-paths-manifest.json"), "{}");
    const gone = run(dir);
    assert.equal(gone.status, 1);
    assert.match(gone.stdout, /route \/r\/\[code\] \(\/r\/\[code\]\/page\) is not in app-build-manifest\.json/);
  });

  it("fails the build for a P7 coach route over 38 kB route-specific, beyond what the review route already loads", () => {
    for (const [route, label] of [
      ["/(app)/review/[ref]/coach/page", "/review/[ref]/coach"],
      ["/(app)/coach/page", "/coach"],
    ] as const) {
      const out = run(dist({ [route]: 40 }));
      assert.equal(out.status, 1, `${label}: ${out.stdout}`);
      assert.ok(out.stdout.includes(`${label} route-specific JS`) && out.stdout.includes("over its budget 38 kB"), out.stdout);
    }
    // The shell, the kit and the board come with the review route: a 120 kB module both load is not the coach's cost,
    // even when webpack puts it in a different file for each route set (module ids, not files, are compared).
    const dir = dist({ "/(app)/review/[ref]/coach/page": 20 });
    const manifest = JSON.parse(require("node:fs").readFileSync(path.join(dir, "app-build-manifest.json"), "utf8")) as { pages: Record<string, string[]> };
    const board = webpackChunk(77, 120);
    writeFileSync(path.join(dir, "static", "chunks", "board-review.js"), board);
    writeFileSync(path.join(dir, "static", "chunks", "board-coach.js"), board.replace("[[77]", "[[78]"));
    manifest.pages["/(app)/review/[ref]/page"]!.push("static/chunks/board-review.js");
    manifest.pages["/(app)/review/[ref]/coach/page"]!.push("static/chunks/board-coach.js");
    writeFileSync(path.join(dir, "app-build-manifest.json"), JSON.stringify(manifest));
    const ok = run(dir);
    assert.equal(ok.status, 0, ok.stdout);
    assert.match(ok.stdout, /\/review\/\[ref\]\/coach First Load JS \| [\d.]+ kB \(budget 300 kB; route-specific 2\d\.\d kB of 38 kB/);
  });

  it("zod is refused in every client chunk except one only /admin/** or /dev/** routes load (P12 §9.5, AP-12)", () => {
    const ZOD = '(()=>{class $ZodError extends Error{};var c="invalid_type";})();';
    const withZod = (users: string[]) => {
      const dir = dist({});
      writeFileSync(path.join(dir, "static", "chunks", "zod-1.js"), ZOD);
      const file = path.join(dir, "app-build-manifest.json");
      const m = JSON.parse(require("node:fs").readFileSync(file, "utf8")) as { pages: Record<string, string[]> };
      const shared = m.pages["/(app)/games/page"]![0]!;
      for (const r of ["/admin/tournaments/page", "/admin/tournaments/new/page", "/dev/ui/admin/page"]) m.pages[r] ??= [shared];
      for (const r of users) m.pages[r]!.push("static/chunks/zod-1.js");
      writeFileSync(file, JSON.stringify(m));
      return run(dir);
    };
    const admin = withZod(["/admin/tournaments/page", "/admin/tournaments/new/page", "/dev/ui/admin/page"]);
    assert.equal(admin.status, 0, admin.stdout + admin.stderr);
    assert.match(admin.stdout, /\(\+1 on \/dev\/\*\* or \/admin\/\*\* only, exempt\)/);
    const member = withZod(["/admin/tournaments/page", "/(app)/tournaments/(list)/page"]);
    assert.equal(member.status, 1, member.stdout);
    assert.match(member.stdout, /zod \(ZodError\) in client chunk static\/chunks\/zod-1\.js, loaded by 2 route\(s\)/);
    const lazy = withZod([]);
    assert.equal(lazy.status, 1, lazy.stdout);
    assert.match(lazy.stdout, /zod \(ZodError\) in client chunk static\/chunks\/zod-1\.js, lazy chunk/);
  });

  it("fails the build when any client chunk carries OpenRouter client code (the coach's LLM layer is server-only)", () => {
    for (const text of [": OPENROUTER PROCESSING", 'fetch("https://openrouter.ai/api/v1")', 'u+"/chat/completions"', "process.env.OPENROUTER_API_KEY"]) {
      const dir = dist({});
      writeFileSync(path.join(dir, "static", "chunks", "lazy-123.js"), `(()=>{var a=${JSON.stringify(text)};})();`);
      const out = run(dir);
      assert.equal(out.status, 1, `${text}: ${out.stdout}`);
      assert.match(out.stdout, /OpenRouter client code in client chunk static\/chunks\/lazy-123\.js/);
    }
    const clean = dist({});
    writeFileSync(path.join(clean, "static", "chunks", "lazy-123.js"), '(()=>{var a="Ask the coach";})();');
    assert.equal(run(clean).status, 0);
  });

  it("fails the build for a P8 Learn page over its page-specific budget (public ≤ 40 of 180, drill ≤ 220, lesson ≤ 260)", () => {
    for (const [route, label, kb, needle] of [
      ["/(marketing)/(learn)/legends/positions/page", "/legends/positions", 50, "page-specific JS"],
      ["/(marketing)/(learn)/openings/[slug]/page", "/openings/[slug]", 50, "page-specific JS"],
      ["/(marketing)/(learn)/learn/openings/drill/[slug]/page", "/learn/openings/drill/[slug]", 180, "First Load JS"],
      ["/(app)/learn/lessons/[slug]/page", "/learn/lessons/[slug]", 220, "First Load JS"],
    ] as const) {
      const out = run(dist({ [route]: kb }));
      assert.equal(out.status, 1, `${label}: ${out.stdout}`);
      assert.ok(out.stdout.includes(`${label} ${needle}`) && out.stdout.includes("is over its budget"), out.stdout);
    }
    // A page moved into a route group (`legends/(catalogue)/page`, to scope its loading.tsx) keeps its row.
    const grouped = dist({});
    const m = JSON.parse(require("node:fs").readFileSync(path.join(grouped, "app-build-manifest.json"), "utf8")) as { pages: Record<string, string[]> };
    m.pages["/(marketing)/(learn)/legends/(catalogue)/page"] = m.pages["/(marketing)/(learn)/legends/page"]!;
    delete m.pages["/(marketing)/(learn)/legends/page"];
    writeFileSync(path.join(grouped, "app-build-manifest.json"), JSON.stringify(m));
    const g = run(grouped);
    assert.equal(g.status, 0, g.stdout);
    assert.match(g.stdout, /\| \/legends First Load JS \| [\d.]+ kB \(budget 180 kB/);
    // Under both limits: 30 kB of its own (≈ 35 kB gzipped as written, as the P5 case notes).
    const ok = run(dist({ "/(marketing)/(learn)/legends/positions/page": 30 }));
    assert.equal(ok.status, 0, ok.stdout);
    assert.match(ok.stdout, /\/legends\/positions First Load JS \| [\d.]+ kB \(budget 180 kB; page-specific [\d.]+ kB of 40 kB/);
  });

  it("fails the build when a public Learn page loads chess.js, socket.io, motion or clerk-js, or runs the engine", () => {
    const withChunk = (route: string, name: string, text: string) => {
      const dir = dist({});
      writeFileSync(path.join(dir, "static", "chunks", name), text);
      const manifest = JSON.parse(require("node:fs").readFileSync(path.join(dir, "app-build-manifest.json"), "utf8")) as { pages: Record<string, string[]> };
      manifest.pages[route]!.push(`static/chunks/${name}`);
      writeFileSync(path.join(dir, "app-build-manifest.json"), JSON.stringify(manifest));
      return run(dir);
    };
    const S1 = "/(marketing)/(learn)/legends/positions/page";
    for (const [lib, text] of [
      ["chess.js", 'throw new Error("Invalid FEN: must contain six space-delimited fields")'],
      ["socket.io", 'this.onError("xhr poll error",e)'],
      ["motion", 'const n="framerAppearId";'],
      ["clerk-js", '"ClerkJS was loaded without a publishable key"'],
      ["clerk-js", 'throw Error("Clerk was not loaded with Ui components")'],
    ] as const) {
      const out = withChunk(S1, "lib.js", text);
      assert.equal(out.status, 1, `${lib}: ${out.stdout}`);
      assert.ok(out.stdout.includes(`/legends/positions loads ${lib} in static/chunks/lib.js`), out.stdout);
    }
    // The engine prefetch (the manifest's file names) is allowed on Learn pages; the engine's controller is not.
    const prefetch = 'return{worker:"/workers/engine-shim.js",glue:"/workers/sf18-1a3515d5bd9d/stockfish-18-lite-single.js"}';
    assert.equal(withChunk(S1, "prefetch.js", prefetch).status, 0);
    assert.equal(withChunk("/(app)/play/legend/[slug]/page", "prefetch.js", prefetch).status, 0);
    const runs = withChunk(S1, "engine.js", 'w.postMessage("uci");if(l==="uciok")w.postMessage("isready")');
    assert.equal(runs.status, 1, runs.stdout);
    assert.ok(runs.stdout.includes("/legends/positions loads the engine's controller in static/chunks/engine.js"), runs.stdout);
    // The P2/P3 rows keep the strict marker: the same prefetch strings fail /game/[ref].
    const game = withChunk("/(app)/game/[ref]/page", "prefetch.js", prefetch);
    assert.equal(game.status, 1, game.stdout);
    // The drill may load chess.js (lazily in practice; in its entry it is still under budget) but never clerk-js.
    assert.equal(withChunk("/(marketing)/(learn)/learn/openings/drill/[slug]/page", "chess.js", 'Error("must contain six space-delimited fields")').status, 0);
    assert.equal(withChunk("/(marketing)/(learn)/learn/openings/drill/[slug]/page", "clerk.js", '"ClerkJS was loaded without"').status, 1);
  });

  // FIX-2 (P4 review round 2): a route is not charged for files the root layout already loads on every route; `next
  // build`'s printed figure is reported next to it.
  it("a route's First Load JS excludes the root layout's files (reported as `next build prints`)", () => {
    // welcome reuses 40 kB of root-layout code: printed = shared + 40 + own; its cost = shared + own (≤ 140).
    const ok = run(distWithRootLayout(40, 40));
    assert.equal(ok.status, 0, ok.stdout + ok.stderr);
    const m = /\/onboarding\/welcome First Load JS \| ([\d.]+) kB \(budget 140 kB; next build prints ([\d.]+) kB/.exec(ok.stdout);
    assert.ok(m, ok.stdout);
    const [own, printed] = [Number(m[1]), Number(m[2])];
    assert.ok(printed > 140 && own <= 140, `printed ${printed} kB is over 140 but the route's own ${own} kB is not`);
    assert.ok(printed - own > 40, "the root layout's file is the difference");
    // Its own code over budget still fails, whatever the root layout weighs.
    const over = run(distWithRootLayout(40, 100));
    assert.equal(over.status, 1, over.stdout);
    assert.ok(over.stdout.includes("/onboarding/welcome First Load JS") && over.stdout.includes("is over its budget"));
  });

  // Phase 11 (phase-11 plan §9.1; build plan WP0-SHELL): the public-site rows apply to NEXT_PUBLIC_PUBLIC_V3=on builds
  // (server/chunks/p11-switches.json); since WP-I an absent or pre-v3 route fails.
  describe("Phase 11 rows", () => {
    const onBuild = (dir: string) => writeFileSync(path.join(dir, "server", "chunks", "p11-switches.json"), JSON.stringify({ publicV3: true, consentBar: true, pwaV3: true }));
    const addRoute = (dir: string, route: string, chunks: { name: string; text?: string; kb?: number }[]) => {
      const file = path.join(dir, "app-build-manifest.json");
      const manifest = JSON.parse(require("node:fs").readFileSync(file, "utf8")) as { pages: Record<string, string[]> };
      const shared = manifest.pages["/(app)/game/[ref]/page"]![0]!;
      manifest.pages[route] = [shared];
      for (const c of chunks) {
        const body = c.text ?? randomBytes(Math.round(((c.kb ?? 10) * 1000) / 1.01)).toString("latin1");
        writeFileSync(path.join(dir, "static", "chunks", c.name), body);
        manifest.pages[route].push(`static/chunks/${c.name}`);
      }
      writeFileSync(file, JSON.stringify(manifest));
    };

    it("an off build skips them (no P11 route needed)", () => {
      const out = run(dist({}));
      assert.equal(out.status, 0, out.stdout);
      assert.match(out.stdout, /Phase 11 switches .*off: P11 rows skipped/);
      assert.doesNotMatch(out.stdout, /pending until p11-qa/);
    });

    it("an on build fails on an absent route and on a route that still renders the pre-v3 page (hard rows since WP-I)", () => {
      const dir = dist({});
      onBuild(dir);
      addRoute(dir, "/(marketing)/about/page", [{ name: "legacy-about.js", text: 'x("nav",{"data-testid":"marketing-navbar"})' }]);
      const out = run(dir);
      assert.equal(out.status, 1, out.stdout);
      assert.doesNotMatch(out.stdout, /pending until p11-qa/);
      assert.ok(out.stdout.includes("route / (/(marketing)/page) is not in app-build-manifest.json"), out.stdout);
      assert.ok(out.stdout.includes("route /sign-in (/(auth)/sign-in/page) is not in app-build-manifest.json"), out.stdout);
      assert.ok(out.stdout.includes("route /about (/(marketing)/about/page) still renders the pre-v3 page"), out.stdout);
    });

    it("a v3 marketing page over 180 kB, or loading Clerk / TanStack Query / chess.js, fails", () => {
      const over = dist({});
      onBuild(over);
      addRoute(over, "/(marketing)/help/page", [{ name: "help.js", kb: 150 }]);
      const a = run(over);
      assert.equal(a.status, 1, a.stdout);
      assert.match(a.stdout, /\/help First Load JS [\d.]+ kB is over its budget 180 kB/);
      for (const [family, text] of [
        ["clerk", 'var v="@clerk/clerk-react@5.0.0";'],
        ["tanstack-query", "throw new Error(`Missing queryFn: '${e.queryHash}'`)"],
        ["chess.js", "throw Error(\"Invalid FEN: piece data does not contain 8 '/'-delimited rows\")"],
        ["posthog-js", 'console.log("[PostHog.js]",e)'],
        ["socket.io-client", 'this.onError("xhr poll error",e)'],
      ] as const) {
        const dir = dist({});
        onBuild(dir);
        addRoute(dir, "/(marketing)/contact/page", [{ name: `contact-${family}.js`, text }]);
        const out = run(dir);
        assert.equal(out.status, 1, `${family}: ${out.stdout}`);
        assert.ok(out.stdout.includes(`/contact loads ${family} in static/chunks/contact-${family}.js`), out.stdout);
      }
    });

    it("pricing may load Clerk and TanStack Query (≤ 200 kB); the root 404 may not (≤ 150 kB)", () => {
      const dir = dist({});
      onBuild(dir);
      addRoute(dir, "/(marketing)/pricing/page", [{ name: "pricing.js", text: 'var v="@clerk/clerk-react@5.0.0";Error("Missing queryFn")' }]);
      addRoute(dir, "/_not-found/page", [{ name: "nf.js", text: 'Error("Missing queryFn")' }]);
      const out = run(dir);
      assert.equal(out.status, 1, out.stdout);
      assert.doesNotMatch(out.stdout, /\/pricing loads/);
      assert.ok(out.stdout.includes("root 404 loads tanstack-query in static/chunks/nf.js"), out.stdout);
    });

    it("on an on build, the provider layouts' shared files are the app's frame (not charged to app routes)", () => {
      // /onboarding/(flow)/welcome reuses 60 kB of provider code that every AppProviders layout loads.
      const dir = dist({ "/onboarding/(flow)/welcome/page": 40 });
      const file = path.join(dir, "app-build-manifest.json");
      const manifest = JSON.parse(require("node:fs").readFileSync(file, "utf8")) as { pages: Record<string, string[]> };
      writeFileSync(path.join(dir, "static", "chunks", "providers.js"), randomBytes(Math.round(60_000 / 1.01)).toString("latin1"));
      const shared = manifest.pages["/(app)/game/[ref]/page"]![0]!;
      for (const l of ["/(app)/layout", "/onboarding/layout", "/checkout/layout"]) manifest.pages[l] = [shared, "static/chunks/providers.js"];
      manifest.pages["/onboarding/(flow)/welcome/page"]!.push("static/chunks/providers.js");
      writeFileSync(file, JSON.stringify(manifest));
      // Off: the provider files are the route's own (shared + own 40 + providers 60 > 140).
      const off = run(dir);
      assert.equal(off.status, 1, off.stdout);
      assert.match(off.stdout, /\/onboarding\/welcome First Load JS [\d.]+ kB is over its budget 140 kB/);
      // On: the same files are the provider frame, so the route costs shared + own.
      onBuild(dir);
      const on = run(dir);
      assert.doesNotMatch(on.stdout, /\/onboarding\/welcome First Load JS [\d.]+ kB is over/);
      assert.match(on.stdout, /provider frame 2 files/, "the shared chunk and the providers chunk");
    });
  });
});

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
  "/how-we-grade/page",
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
  // Phase 9 (§9.5)
  "/(app)/play/(hub)/page",
  "/(app)/play/online/page",
  "/(app)/play/friend/[code]/page",
  "/(app)/join/[code]/page",
  "/(app)/s/[code]/page",
];

/**
 * A dist dir where every route loads one shared 50 kB chunk plus its own chunk of `own[route]` kB (incompressible).
 * `handlers` lists routes served by a route handler instead (no page entry; server/app-paths-manifest.json).
 */
function dist(own: Record<string, number>, handlers: string[] = []): string {
  const dir = mkdtempSync(path.join(tmpdir(), "bundle-budget-"));
  mkdirSync(path.join(dir, "static", "chunks"), { recursive: true });
  const chunk = (name: string, kb: number) => {
    // Random bytes do not compress: gzip adds about 1 %, so this lands on `kb` gzipped.
    writeFileSync(path.join(dir, "static", "chunks", name), randomBytes(Math.round((kb * 1000) / 1.01)).toString("latin1"));
    return `static/chunks/${name}`;
  };
  const shared = chunk("shared.js", 50);
  const pages: Record<string, string[]> = {};
  ROUTES.forEach((r, i) => {
    if (!handlers.includes(r)) pages[r] = [shared, chunk(`own-${i}.js`, own[r] ?? 10)];
  });
  writeFileSync(path.join(dir, "app-build-manifest.json"), JSON.stringify({ pages }));
  mkdirSync(path.join(dir, "server"), { recursive: true });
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
      ["/how-we-grade/page", "/how-we-grade", 140],
    ] as const) {
      const out = run(dist({ [route]: kb }));
      assert.equal(out.status, 1, `${label}: ${out.stdout}`);
      assert.ok(out.stdout.includes(`${label} First Load JS`) && out.stdout.includes("is over its budget"), out.stdout);
      assert.doesNotMatch(out.stdout, /not blocking|reported/);
    }
  });

  it("fails the build for a P4 route over its budget (steps ≤ 140, activation ≤ 165, Connected ≤ 230)", () => {
    for (const [route, label, kb] of [
      ["/onboarding/(flow)/link/page", "/onboarding/link", 100],
      ["/onboarding/(flow)/done/page", "/onboarding/done", 125],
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
});

#!/usr/bin/env node
/* global process */
// Bundle budget, blocking from P1 (phase-01 plan §9.5, §12.8, §13.4; CA AP-12).
//
// Reads a finished `next build` (app router) and fails when:
//   1. shared First Load JS (gzip) grew more than BUDGET_KB over the recorded baseline;
//   2. any client chunk contains zod (the literal class name `ZodError`) — zod response schemas must stay
//      dev/test-only (lib/api/schema.ts). Chunks loaded only by /dev/** routes are exempt: those pages are
//      404 in production builds and never load on a user route;
//   3. any client chunk contains the TanStack Query devtools (dev-only, plan §9.5);
//   4. a route in ROUTE_BUDGETS is over its First Load JS, or loads engine code it must not (phase-02 plan 12.8 /
//      DoD: `/game/[ref]` ≤ 600 kB gz, owner-approved 2026-11-06, and no engine chunk on the PvP path; the bot screen
//      and the engine stay lazy chunks; phase-03 plan §9.6 for the review, archive, practice, share and How we grade
//      routes; phase-04 plan §9.6 for onboarding, activation and Connected accounts; phase-05 plan §9.5 for Home,
//      Train, the Mistake Bank, the runners and the summary, which also cap the page-specific JS and refuse ts-fsrs;
//      phase-06 plan §9.3 for the Weakness Profile);
//      Phase 11 (phase-11 plan §9.1) adds the public-site rows: marketing pages ≤ 180 kB, /pricing ≤ 200 kB, the auth
//      pages ≤ 210 kB, /offline, /maintenance and the root 404 ≤ 150 kB, each refusing the chunks its page must not load
//      (chess.js, socket.io-client, posthog-js, Clerk, TanStack Query, zod). They apply to builds with
//      NEXT_PUBLIC_PUBLIC_V3=on only (the build writes server/chunks/p11-switches.json, config/build/p11.mjs). Since the
//      phase's QA gate (WP-I) they are hard rows: an absent route fails, and so does a route that still renders its
//      pre-v3 page (the legacy Navbar, LEGACY_PAGE_MARKER) on an on-build. (`pendingUntil` stays available to a later
//      phase's rows: such a row prints "pending" instead of failing while its route is absent or pre-v3);
//   5. a lazily loaded client chunk carries CSS (webpack's runtime has a CSS chunk map, `miniCssF`). Next inserts such a
//      stylesheet at runtime as a React 19 stylesheet resource whose load promise nothing awaits; a navigation that cuts
//      the load makes WebKit reject it with the link's error Event, an uncaught "[object Event]" on the page being left
//      (regression: webkit-lazy-css-event, /dev/ui/game-over?bank=0). Import a lazy module's CSS from its eager stub.
//
// A route's First Load JS (FIX-2, P4 review round 2) is what the route costs on top of what every route already
// downloads: the files every route loads ("First Load JS shared by all") plus the route's page-entry files, less the
// files the ROOT layout's entry loads (app/layout.tsx: providers, the toaster, the class merger, the query client, the
// API client). The root layout renders on every route, so its files are downloaded first on a hard load and are
// already there on a client navigation: a page that reuses one costs nothing for it. Phase 11 (plan D2): on a build with
// NEXT_PUBLIC_PUBLIC_V3=on Clerk and TanStack Query leave the root layout for AppProviders in the app's layouts; the
// files every such provider layout loads (their intersection) count as the app's frame the same way, so an app route
// is measured on the same basis as before the split. `next build` prints the page
// entry including those files, so a page was charged up to ~33 kB for reusing the root layout's own modules (the
// P4 onboarding steps 26 kB, the activation screens 33 kB), whatever its own code weighed. Both figures are reported
// (`printed` = what `next build` prints); the budget applies to the route's own cost.
//
//   node apps/web/scripts/check-bundle-budgets.mjs [--dist <dir>] [--markdown <file>] [--json <file>]
//   node apps/web/scripts/check-bundle-budgets.mjs --record-baseline     prints a BASELINE literal for this file
//
// --dist defaults to $NEXT_DIST_DIR, else .next (relative to apps/web). --markdown defaults to
// $GITHUB_STEP_SUMMARY when set, so CI attaches the report to the run.
// Exit 0 = within budget, 1 = over budget, 2 = no build or unreadable manifests.
//
// "Shared First Load JS" is measured the way `next build` prints "First Load JS shared by all": the gzip size
// (level 9, kB = 1000 bytes) of the JS files every app route loads. The baseline comes from this script run on
// the same kind of build (ci.yml's test-mode build), so the two numbers compare like for like.
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync, appendFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

/**
 * Recorded with --record-baseline from a ci.yml-equivalent build of the stage-A commit 9f2e480
 * (NEXT_PUBLIC_APP_ENV=test, ALLOW_TEST_HOOKS=1, blank telemetry keys). `next build` printed 333 kB, the same
 * as the plan's 0848b76 reference (§9.5, AC §10.1). Raise it only with the owner's OK in the PR.
 */
const BASELINE = {
  commit: "9f2e480",
  sharedGzipBytes: 333_101,
  sharedFiles: 6,
};
const BUDGET_KB = 25;

// zod itself: v4 core names its error class "$ZodError"; v3 has "ZodError" next to issue codes such as
// "invalid_type". The bare word alone is not enough: @sentry/nextjs's lazy zodErrors integration compares
// `error.name === "ZodError"` without shipping zod.
const isZod = (text) => text.includes("$ZodError") || (/ZodError(?![A-Za-z0-9_$])/.test(text) && text.includes("invalid_type"));
const DEVTOOLS_MARKER = /ReactQueryDevtools|TanstackQueryDevtools/;
const DEV_ONLY_ROUTE = /^\/dev(\/|$)/;
// Engine glue (features/engine): the shim path, the Stockfish build files, the hashed worker folder and the UCI
// handshake. Only lazy chunks may hold it. Product copy that names the engine ("Stockfish 18 · depth 18", the review's
// engine line) and the server analysis profile id ("sf18-v1") are not glue, so the patterns name the glue itself.
const ENGINE_MARKER = /engine-shim|stockfish-[\w.-]+\.(?:js|wasm)|\/workers\/sf18-|uciok/i;
/**
 * Phase 4 rows (phase-04 plan §9.6). The steps carry no chess.js, motion, socket.io-client or zod; Activating and Done
 * load the socket client on the first hold; /settings/connected is the (app) shell + ≤ 25 kB (the shell routes measure
 * 175–245 kB, so the row uses /games's 230). Measured as the route's own cost (header comment, FIX-2).
 */
const P4_STEP_KB = 140;
const P4_ACTIVATION_KB = 165;
const P4_CONNECTED_KB = 230;
const P4_ONBOARDING_STEPS = ["welcome", "link", "confirm", "level", "goals", "plan"];
const P4_ROUTE_BUDGETS = [
  ...P4_ONBOARDING_STEPS.map((step) => ({ route: `/onboarding/(flow)/${step}/page`, label: `/onboarding/${step}`, maxKB: P4_STEP_KB, noEngine: true })),
  ...["activating", "done"].map((step) => ({ route: `/onboarding/(flow)/${step}/page`, label: `/onboarding/${step}`, maxKB: P4_ACTIVATION_KB, noEngine: true })),
  { route: "/checkout/activating/page", label: "/checkout/activating", maxKB: P4_ACTIVATION_KB, noEngine: true },
  { route: "/(app)/settings/connected/page", label: "/settings/connected", maxKB: P4_CONNECTED_KB, noEngine: true },
];
/**
 * Phase 5 rows (phase-05 plan §9.5). Home, the Train hub, the bank list and the summary: ≤ 100 kB page-specific (the
 * route's own cost less the files every route loads) and ≤ 260 kB in all; no chess.js need, no engine. The runners
 * (`/train/bank/session`, `/train/puzzles`): the P2 board + chess.js + the outbox, ≤ 155 kB page-specific and ≤ 300 kB
 * in all, no Stockfish. Every P5 route is also refused ts-fsrs (previews arrive in the payload; FSRS is server-only).
 */
const P5_PAGE_KB = 100;
const P5_TOTAL_KB = 260;
const P5_RUNNER_PAGE_KB = 155;
const P5_RUNNER_TOTAL_KB = 300;
const P5_ROUTE_BUDGETS = [
  { route: "/(app)/home/page", label: "/home", maxKB: P5_TOTAL_KB, maxPageKB: P5_PAGE_KB, noEngine: true, noFsrs: true },
  { route: "/(app)/train/(hub)/page", label: "/train", maxKB: P5_TOTAL_KB, maxPageKB: P5_PAGE_KB, noEngine: true, noFsrs: true },
  { route: "/(app)/train/bank/(list)/page", label: "/train/bank", maxKB: P5_TOTAL_KB, maxPageKB: P5_PAGE_KB, noEngine: true, noFsrs: true },
  { route: "/(app)/train/session/[ref]/summary/page", label: "/train/session/[ref]/summary", maxKB: P5_TOTAL_KB, maxPageKB: P5_PAGE_KB, noEngine: true, noFsrs: true },
  { route: "/(app)/train/session/[ref]/page", label: "/train/session/[ref]", maxKB: P5_TOTAL_KB, maxPageKB: P5_PAGE_KB, noEngine: true, noFsrs: true },
  { route: "/(app)/train/bank/session/page", label: "/train/bank/session", maxKB: P5_RUNNER_TOTAL_KB, maxPageKB: P5_RUNNER_PAGE_KB, noEngine: true, noFsrs: true },
  { route: "/(app)/train/puzzles/page", label: "/train/puzzles", maxKB: P5_RUNNER_TOTAL_KB, maxPageKB: P5_RUNNER_PAGE_KB, noEngine: true, noFsrs: true },
];
/**
 * Phase 6 rows (phase-06 plan §9.3): the Weakness Profile and its drill route (the same page component with the
 * pattern selected) ≤ 90 kB page-specific (rct-b §5.4: no chess.js, no Stockfish, no board component — MiniBoard is
 * plain SVG; the drill sheet is a lazy chunk; the zod schemas stay out through the NODE_ENV-guarded schema imports)
 * and ≤ 260 kB in all (P5's total), no engine, no ts-fsrs. Zod is refused in every client chunk by check 2.
 */
const P6_PAGE_KB = 90;
const P6_ROUTE_BUDGETS = [
  { route: "/(app)/train/weakness/page", label: "/train/weakness", maxKB: P5_TOTAL_KB, maxPageKB: P6_PAGE_KB, noEngine: true, noFsrs: true },
  { route: "/(app)/train/weakness/[pattern]/page", label: "/train/weakness/[pattern]", maxKB: P5_TOTAL_KB, maxPageKB: P6_PAGE_KB, noEngine: true, noFsrs: true },
];
/**
 * Phase 11 rows (phase-11 plan §9.1; build plan WP0-SHELL, hard since WP-I). `p11: true` rows apply to
 * NEXT_PUBLIC_PUBLIC_V3=on builds only, and fail when the route is absent or still the pre-v3 page (LEGACY_PAGE_MARKER).
 * `refuse` lists the chunk families the page must not load (FORBIDDEN below).
 */
const P11_MARKETING_KB = 180;
const P11_PRICING_KB = 200;
const P11_AUTH_KB = 210;
const P11_SYSTEM_KB = 150;
const P11_MARKETING_REFUSE = ["chess.js", "socket.io-client", "posthog-js", "clerk", "tanstack-query", "zod"];
const P11_SYSTEM_REFUSE = ["clerk", "tanstack-query", "zod"];
const p11Row = (route, label, maxKB, refuse) => ({ route, label, maxKB, noEngine: true, p11: true, refuse });
const P11_ROUTE_BUDGETS = [
  p11Row("/(marketing)/page", "/", P11_MARKETING_KB, P11_MARKETING_REFUSE),
  p11Row("/(marketing)/about/page", "/about", P11_MARKETING_KB, P11_MARKETING_REFUSE),
  p11Row("/(marketing)/help/page", "/help", P11_MARKETING_KB, P11_MARKETING_REFUSE),
  p11Row("/(marketing)/contact/page", "/contact", P11_MARKETING_KB, P11_MARKETING_REFUSE),
  p11Row("/(marketing)/terms/page", "/terms", P11_MARKETING_KB, P11_MARKETING_REFUSE),
  p11Row("/(marketing)/privacy/page", "/privacy", P11_MARKETING_KB, P11_MARKETING_REFUSE),
  p11Row("/(marketing)/cookies/page", "/cookies", P11_MARKETING_KB, P11_MARKETING_REFUSE),
  p11Row("/(marketing)/licenses/page", "/licenses", P11_MARKETING_KB, P11_MARKETING_REFUSE),
  p11Row("/(marketing)/blog/page", "/blog", P11_MARKETING_KB, P11_MARKETING_REFUSE),
  p11Row("/(marketing)/blog/[slug]/page", "/blog/[slug]", P11_MARKETING_KB, P11_MARKETING_REFUSE),
  // FIX-1 (verify-1 plan m4): the category pages share the index's budget (§9.1 "blog First Load JS").
  p11Row("/(marketing)/blog/category/[category]/page", "/blog/category/[category]", P11_MARKETING_KB, P11_MARKETING_REFUSE),
  p11Row("/(marketing)/blog/author/[authorId]/page", "/blog/author/[authorId]", P11_MARKETING_KB, P11_MARKETING_REFUSE),
  p11Row("/(marketing)/blog/editorial-policy/page", "/blog/editorial-policy", P11_MARKETING_KB, P11_MARKETING_REFUSE),
  p11Row("/(marketing)/pricing/page", "/pricing", P11_PRICING_KB, ["chess.js", "socket.io-client", "posthog-js", "zod"]),
  p11Row("/(auth)/sign-in/page", "/sign-in", P11_AUTH_KB, ["chess.js", "socket.io-client", "zod"]),
  p11Row("/(auth)/sign-up/page", "/sign-up", P11_AUTH_KB, ["chess.js", "socket.io-client", "zod"]),
  p11Row("/(auth)/sign-up/verify/page", "/sign-up/verify", P11_AUTH_KB, ["chess.js", "socket.io-client", "zod"]),
  p11Row("/(auth)/reset-password/page", "/reset-password", P11_AUTH_KB, ["chess.js", "socket.io-client", "zod"]),
  p11Row("/(system)/offline/page", "/offline", P11_SYSTEM_KB, P11_SYSTEM_REFUSE),
  p11Row("/(system)/maintenance/page", "/maintenance", P11_SYSTEM_KB, P11_SYSTEM_REFUSE),
  p11Row("/_not-found/page", "root 404", P11_SYSTEM_KB, P11_SYSTEM_REFUSE),
];
/**
 * Chunk families a P11 page must not load, by strings their builds keep after minification: chess.js's FEN error,
 * socket.io-client's polling error, posthog-js's log prefix, Clerk's React bindings' package name, TanStack Query's
 * missing-queryFn error, zod (isZod).
 */
const FORBIDDEN = {
  "chess.js": (t) => t.includes("'/'-delimited rows"),
  "socket.io-client": (t) => t.includes("xhr poll error"),
  "posthog-js": (t) => t.includes("[PostHog.js]"),
  clerk: (t) => /@clerk\/(?:clerk-react|nextjs|shared)/.test(t),
  "tanstack-query": (t) => t.includes("Missing queryFn"),
  zod: (t) => isZod(t),
};
/** Today's marketing Navbar (app/components/Navbar.tsx): its test id marks a page that is still the pre-v3 page. */
const LEGACY_PAGE_MARKER = "marketing-navbar";
/** Layouts that mount AppProviders (Phase 11 D2): on an ON build their shared files are the app's provider frame. */
const PROVIDER_LAYOUTS = ["/(app)/layout", "/onboarding/layout", "/checkout/layout", "/(auth)/layout", "/dev/layout", "/admin/layout"];
/** ts-fsrs in a chunk: its parameter names survive minification (property keys), and both appear in its defaults. */
const isFsrs = (text) => text.includes("request_retention") && text.includes("enable_short_term");
/** Per-route First Load budgets (app-build-manifest page entries). regression: REGRESSION-2 (the P2 row was missing). */
const ROUTE_BUDGETS = [
  { route: "/(app)/game/[ref]/page", label: "/game/[ref]", maxKB: 600, noEngine: true },
  // Phase 3 (phase-03 plan §9.6), blocking like every row (FIX-2: they were report-only while the shared First Load JS
  // was 338 kB; lazy Sentry, the shell's title slot apart from TopBar and the lean /r chrome brought every P3 route under
  // its budget). Compare, complete and share sit inside the review's budget. /practice starts the engine on mount by
  // design: its Stockfish build and WASM are lazy (hashed, immutable, SW CacheFirst), only the engine's controller is
  // eager. /r/[code] ≤ 120 kB and /how-we-grade ≤ 180 kB are the marketing budgets (OPT §5.7).
  { route: "/(app)/review/[ref]/page", label: "/review/[ref]", maxKB: 300, noEngine: true },
  { route: "/(app)/review/[ref]/complete/page", label: "/review/[ref]/complete", maxKB: 300, noEngine: true },
  { route: "/(app)/review/[ref]/share/page", label: "/review/[ref]/share", maxKB: 300, noEngine: true },
  { route: "/(app)/review/[ref]/legend/page", label: "/review/[ref]/legend", maxKB: 300, noEngine: true },
  { route: "/(app)/games/page", label: "/games", maxKB: 230, noEngine: true },
  { route: "/(app)/practice/page", label: "/practice", maxKB: 300, noEngine: false },
  // /r/[code] is a route handler answering plain HTML (app/r/[code]/route.ts, FIX-2): no client chunk at all, its one
  // script is inlined (≤ 6 kB, app/r/[code]/page.test.ts). The row checks it stays that way: an App Router page there
  // again would be measured against the same 120 kB.
  { route: "/r/[code]/page", handler: "/r/[code]/route", label: "/r/[code]", maxKB: 120, noEngine: true },
  // Moved into the (marketing) route group by Phase 11 (D1; the URL is unchanged).
  { route: "/(marketing)/how-we-grade/page", label: "/how-we-grade", maxKB: 180, noEngine: true },
  // Phase 4 (phase-04 plan §9.6): the onboarding steps, the two activation screens and Connected accounts.
  ...P4_ROUTE_BUDGETS,
  // Phase 5 (phase-05 plan §9.5): Home, Train, the Mistake Bank, the runners and the summary.
  ...P5_ROUTE_BUDGETS,
  // Phase 6 (phase-06 plan §9.3): the Weakness Profile and its drill route.
  ...P6_ROUTE_BUDGETS,
  // Phase 11 (phase-11 plan §9.1): the public site, auth and system pages (ON builds; pending until their pages exist).
  ...P11_ROUTE_BUDGETS,
];
const web = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const distDir = path.resolve(web, opt("--dist") ?? process.env.NEXT_DIST_DIR ?? ".next");
const markdownOut = opt("--markdown") ?? process.env.GITHUB_STEP_SUMMARY;
const jsonOut = opt("--json");
const recordBaseline = args.includes("--record-baseline");

function readJson(file) {
  try {
    return JSON.parse(readFileSync(path.join(distDir, file), "utf8"));
  } catch (err) {
    console.error(`check-bundle-budgets: cannot read ${path.join(distDir, file)} (${err.message}). Run \`next build\` first.`);
    process.exit(2);
  }
}

const gzipCache = new Map();
function gzipBytes(rel) {
  if (!gzipCache.has(rel)) gzipCache.set(rel, gzipSync(readFileSync(path.join(distDir, rel)), { level: 9 }).length);
  return gzipCache.get(rel);
}
const kB = (bytes) => (bytes / 1000).toFixed(1);

const appManifest = readJson("app-build-manifest.json");
const buildManifest = readJson("build-manifest.json");
const routes = Object.keys(appManifest.pages ?? {});
if (routes.length === 0) {
  console.error("check-bundle-budgets: app-build-manifest.json lists no app routes");
  process.exit(2);
}

// 1. Shared First Load JS: JS files present in every app route's list.
const routesOfFile = new Map();
for (const route of routes) {
  for (const file of new Set(appManifest.pages[route])) {
    if (!file.endsWith(".js")) continue;
    if (!routesOfFile.has(file)) routesOfFile.set(file, new Set());
    routesOfFile.get(file).add(route);
  }
}
const sharedFiles = [...routesOfFile].filter(([, r]) => r.size === routes.length).map(([f]) => f).sort();
const sharedBytes = sharedFiles.reduce((n, f) => n + gzipBytes(f), 0);
const rootMain = (buildManifest.rootMainFiles ?? []).filter((f) => f.endsWith(".js"));
const rootMainBytes = rootMain.reduce((n, f) => n + gzipBytes(f), 0);

if (recordBaseline) {
  const sha = process.env.GITHUB_SHA?.slice(0, 7) ?? "<commit>";
  console.log(`const BASELINE = {\n  commit: "${sha}",\n  sharedGzipBytes: ${sharedBytes},\n  sharedFiles: ${sharedFiles.length},\n};`);
  console.log(`(shared First Load JS ${kB(sharedBytes)} kB; rootMainFiles ${kB(rootMainBytes)} kB)`);
  process.exit(0);
}

// 2 + 3. Scan every client chunk.
const chunksDir = path.join(distDir, "static", "chunks");
const chunks = [];
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) walk(full);
    else if (name.endsWith(".js")) chunks.push(path.relative(distDir, full).split(path.sep).join("/"));
  }
})(chunksDir);

const zodHits = [];
const zodExempt = [];
const devtoolsHits = [];
const lazyCssHits = [];
// 5. webpack's runtime names the CSS of lazily loaded chunks: `miniCssF=e=>"static/css/"+({<chunk id>:"<hash>",…})[e]+".css"`.
const LAZY_CSS_MAP = /miniCssF=\w+=>"static\/css\/"\+\(\{([^}]*)\}\)/;
for (const chunk of chunks) {
  const text = readFileSync(path.join(distDir, chunk), "utf8");
  if (DEVTOOLS_MARKER.test(text)) devtoolsHits.push(chunk);
  const lazyCss = /(^|\/)webpack-[^/]*\.js$/.test(chunk) ? LAZY_CSS_MAP.exec(text) : null;
  if (lazyCss && lazyCss[1].trim()) lazyCssHits.push(...lazyCss[1].split(",").map((e) => `static/css/${e.split(":")[1]?.replace(/"/g, "")}.css`));
  if (!isZod(text)) continue;
  const users = [...(routesOfFile.get(chunk) ?? [])];
  if (users.length > 0 && users.every((r) => DEV_ONLY_ROUTE.test(r))) zodExempt.push({ chunk, routes: users });
  else zodHits.push({ chunk, routes: users });
}

const limitBytes = BASELINE.sharedGzipBytes + BUDGET_KB * 1000;
const deltaBytes = sharedBytes - BASELINE.sharedGzipBytes;
const failures = [];
if (sharedBytes > limitBytes) {
  failures.push(`shared First Load JS ${kB(sharedBytes)} kB is over the budget ${kB(limitBytes)} kB (baseline ${kB(BASELINE.sharedGzipBytes)} kB @ ${BASELINE.commit} + ${BUDGET_KB} kB)`);
}
for (const h of zodHits) {
  const where = h.routes.length ? `loaded by ${h.routes.length} route(s): ${h.routes.slice(0, 5).join(", ")}${h.routes.length > 5 ? ", …" : ""}` : "lazy chunk (dynamic import)";
  failures.push(`zod (ZodError) in client chunk ${h.chunk}, ${where}. Pass response schemas as \`process.env.NODE_ENV === "production" ? undefined : Schema\` (lib/api/schema.ts) and import contract values only there`);
}
for (const c of devtoolsHits) failures.push(`TanStack Query devtools in client chunk ${c} (must stay dev-only)`);
for (const c of lazyCssHits) {
  failures.push(`a lazily loaded chunk loads ${c} at runtime: import that CSS from the module's eager stub (WebKit reports a cut runtime stylesheet as an uncaught "[object Event]")`);
}

// 4. Route budgets. The root layout's entry (`/layout`): its files are not the route's cost (header comment).
// The ON build's marker (config/build/p11.mjs): webpack writes it next to the server chunks.
const p11Switches = (() => {
  for (const rel of [["server", "chunks", "p11-switches.json"], ["server", "p11-switches.json"]]) {
    try {
      return JSON.parse(readFileSync(path.join(distDir, ...rel), "utf8"));
    } catch {
      // try the next place
    }
  }
  return { publicV3: false, consentBar: false, pwaV3: false };
})();
const rootLayoutFiles = new Set((appManifest.pages["/layout"] ?? []).filter((f) => f.endsWith(".js")));
// Phase 11 (D2): on an ON build, the files every provider layout loads are the app's frame, like the root layout's.
const providerFiles = (() => {
  if (!p11Switches.publicV3) return new Set();
  const lists = PROVIDER_LAYOUTS.map((l) => appManifest.pages[l]).filter(Boolean).map((files) => new Set(files.filter((f) => f.endsWith(".js"))));
  if (lists.length < 2) return new Set();
  return new Set([...lists[0]].filter((f) => lists.every((set) => set.has(f))));
})();
const sharedSet = new Set(sharedFiles);
/** The route's cost: shared-by-all files plus its page-entry files the root layout (and, ON, the provider frame) does not already load. */
const routeCost = (files) => files.filter((f) => sharedSet.has(f) || (!rootLayoutFiles.has(f) && !providerFiles.has(f)));
const pendingRows = [];
const appPaths = (() => {
  try {
    return JSON.parse(readFileSync(path.join(distDir, "server", "app-paths-manifest.json"), "utf8"));
  } catch {
    return {};
  }
})();
const routeRows = [];
for (const b of ROUTE_BUDGETS) {
  if (b.p11 && !p11Switches.publicV3) continue; // P11 rows measure the v3 site (NEXT_PUBLIC_PUBLIC_V3=on builds) only.
  const files = [...new Set(appManifest.pages[b.route] ?? [])].filter((f) => f.endsWith(".js"));
  if (b.pendingUntil && files.length === 0 && !(b.handler && b.handler in appPaths)) {
    pendingRows.push({ ...b, why: "route not built yet" });
    continue;
  }
  if (b.pendingUntil && files.some((f) => readFileSync(path.join(distDir, f), "utf8").includes(LEGACY_PAGE_MARKER))) {
    pendingRows.push({ ...b, why: "still the pre-v3 page" });
    continue;
  }
  if (b.p11 && files.some((f) => readFileSync(path.join(distDir, f), "utf8").includes(LEGACY_PAGE_MARKER))) {
    failures.push(`route ${b.label} (${b.route}) still renders the pre-v3 page on a NEXT_PUBLIC_PUBLIC_V3=on build (${LEGACY_PAGE_MARKER})`);
    continue;
  }
  if (files.length === 0 && b.handler && b.handler in appPaths) {
    // A route handler: the browser gets the document and nothing from /_next/static.
    routeRows.push({ ...b, gzipBytes: 0, files: 0, engine: [], kind: "route handler, no client JS" });
    continue;
  }
  if (files.length === 0) {
    failures.push(`route ${b.label} (${b.route}) is not in app-build-manifest.json`);
    continue;
  }
  const printed = files.reduce((n, f) => n + gzipBytes(f), 0);
  const own = routeCost(files);
  const bytes = own.reduce((n, f) => n + gzipBytes(f), 0);
  // Page-specific: the route's own cost less the files every route loads (P5 rows, phase-05 plan §9.5).
  const pageBytes = own.filter((f) => !sharedSet.has(f)).reduce((n, f) => n + gzipBytes(f), 0);
  // Engine code is refused anywhere in the page entry, root layout files included.
  const engine = b.noEngine ? files.filter((f) => ENGINE_MARKER.test(readFileSync(path.join(distDir, f), "utf8"))) : [];
  const fsrs = b.noFsrs ? files.filter((f) => isFsrs(readFileSync(path.join(distDir, f), "utf8"))) : [];
  routeRows.push({ ...b, gzipBytes: bytes, pageGzipBytes: pageBytes, printedGzipBytes: printed, files: own.length, engine, fsrs });
  if (bytes > b.maxKB * 1000) failures.push(`${b.label} First Load JS ${kB(bytes)} kB is over its budget ${b.maxKB} kB`);
  if (b.maxPageKB !== undefined && pageBytes > b.maxPageKB * 1000) {
    failures.push(`${b.label} page-specific JS ${kB(pageBytes)} kB is over its budget ${b.maxPageKB} kB`);
  }
  for (const f of engine) failures.push(`${b.label} loads engine code in ${f} (the engine must stay a lazy chunk)`);
  for (const f of fsrs) failures.push(`${b.label} loads ts-fsrs in ${f} (FSRS is server-only; previews arrive in the payload)`);
  // Phase 11: the chunk families the page must not load (its own files; the root layout's are the frame every page has).
  for (const family of b.refuse ?? []) {
    const hits = files.filter((f) => FORBIDDEN[family](readFileSync(path.join(distDir, f), "utf8")));
    for (const f of hits) failures.push(`${b.label} loads ${family} in ${f} (phase-11 plan §9.1)`);
    routeRows[routeRows.length - 1].refused = (routeRows[routeRows.length - 1].refused ?? 0) + hits.length;
  }
}

// Report
const sign = deltaBytes >= 0 ? "+" : "−";
const lines = [
  "### Bundle budget (phase-01 plan §9.5)",
  "",
  `| | gzip |`,
  `|---|---|`,
  `| Shared First Load JS | **${kB(sharedBytes)} kB** (${sharedFiles.length} files) |`,
  `| Baseline (${BASELINE.commit}) | ${kB(BASELINE.sharedGzipBytes)} kB |`,
  `| Delta | ${sign}${kB(Math.abs(deltaBytes))} kB (budget +${BUDGET_KB} kB) |`,
  `| Client chunks scanned | ${chunks.length} |`,
  `| zod in client chunks | ${zodHits.length ? `**${zodHits.length}**` : "0"}${zodExempt.length ? ` (+${zodExempt.length} on /dev/** only, exempt)` : ""} |`,
  `| Query devtools in client chunks | ${devtoolsHits.length} |`,
  ...routeRows.map(
    (r) =>
      `| ${r.label} First Load JS | ${kB(r.gzipBytes)} kB (budget ${r.maxKB} kB${r.maxPageKB !== undefined ? `; page-specific ${kB(r.pageGzipBytes)} kB of ${r.maxPageKB} kB` : ""}${r.printedGzipBytes !== undefined ? `; next build prints ${kB(r.printedGzipBytes)} kB` : ""}${r.kind ? `, ${r.kind}` : ""}${r.noEngine ? `, engine chunks ${r.engine.length}` : ""}${r.noFsrs ? `, ts-fsrs chunks ${r.fsrs.length}` : ""}) |`,
  ),
  ...pendingRows.map((r) => `| ${r.label} First Load JS | pending until ${r.pendingUntil}: ${r.why} (budget ${r.maxKB} kB) |`),
  `| Phase 11 switches (p11-switches.json) | ${p11Switches.publicV3 ? "NEXT_PUBLIC_PUBLIC_V3=on: P11 rows apply" : "off: P11 rows skipped"}${providerFiles.size ? `; provider frame ${providerFiles.size} files` : ""} |`,
  "",
  "<details><summary>Shared files</summary>",
  "",
  ...sharedFiles.map((f) => `- \`${f}\` ${kB(gzipBytes(f))} kB`),
  "",
  "</details>",
  "",
  failures.length ? `**FAIL**\n\n${failures.map((f) => `- ${f}`).join("\n")}` : "**OK**",
  "",
];
const report = lines.join("\n");
console.log(report);
if (markdownOut) {
  try {
    appendFileSync(markdownOut, `${report}\n`);
  } catch (err) {
    console.error(`check-bundle-budgets: cannot write ${markdownOut}: ${err.message}`);
  }
}
if (jsonOut) {
  writeFileSync(
    jsonOut,
    `${JSON.stringify(
      {
        baseline: BASELINE,
        budgetKB: BUDGET_KB,
        sharedGzipBytes: sharedBytes,
        deltaBytes,
        sharedFiles: sharedFiles.map((f) => ({ file: f, gzipBytes: gzipBytes(f) })),
        zod: zodHits,
        zodExemptDevOnly: zodExempt,
        devtools: devtoolsHits,
        routes: routeRows,
        pending: pendingRows.map((r) => ({ route: r.route, label: r.label, pendingUntil: r.pendingUntil, why: r.why })),
        p11Switches,
        ok: failures.length === 0,
      },
      null,
      2,
    )}\n`,
  );
}
if (!existsSync(chunksDir)) process.exit(2);
process.exit(failures.length ? 1 : 0);

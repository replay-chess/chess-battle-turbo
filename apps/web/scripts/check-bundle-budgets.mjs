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
//      phase-06 plan §9.3 for the Weakness Profile; phase-08 plan §9.5 for the Learn pages, which also refuse chess.js,
//      socket.io, motion and clerk-js where listed; phase-10 plan §9.4 for the profiles, profile edit and Settings);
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
//   6. any client chunk carries OpenRouter client code (phase-07 plan §9.1, AP-12; the coach's LLM layer is server-only:
//      lib/coach/llm imports `server-only`, and the key, the base URL and the SSE parser of the provider never ship).
//      Phase 7's coach rows also cap the route-specific JS: the webpack MODULES of the route that a reference route (the
//      review: the shell, the kit and P2's board) does not load, each gzipped on its own. Modules, not files: webpack
//      groups the same shell modules into different chunk files per route set, so a file-level difference would charge
//      the coach for shell code the review gets from another file.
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
// P12 (phase-12 plan §9.5, AP-12 "admin-only form schemas"): the admin console's form schemas may ship in chunks that only
// /admin/** routes load (the console is not budgeted and is excluded from the SW precache); a chunk any member page shares
// still fails.
const ADMIN_ONLY_ROUTE = /^\/admin(\/|$)/;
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
/**
 * /onboarding/confirm only (Phase 9 review round 3, owner decision P9-FX-19 pending): 141 kB. Its modules are the same
 * as before Phase 9 (+218 B raw: two P9 endpoint ids in the P1 map and the share-code redaction patterns); the +0.5 kB
 * gzip comes from webpack regrouping them into one more shared chunk (per-chunk overhead) since the legacy /play page
 * became `next/dynamic` (which took /play from 279 to 183 kB). Measured 140.3 kB. No splitChunks change was made in a
 * review step; the owner may restore 140 with one (see build/phase9 owner-actions). Every other step keeps 140.
 */
// 2026-12-25: 142. Fix round 23 (member-access rule in the client hint) put confirm at 141.0 kB in CI (run on 3f2f35bc);
// owner: no strict gates on a rounding margin. Next whole kB above the measurement.
const P4_CONFIRM_KB = 142;
const P4_ACTIVATION_KB = 165;
/**
 * /onboarding/activating only (ci-resume 2026-12-24): 168 kB. The step grew with shipped billing work on 2026-12-24:
 * 6ef9cea3 (the activation copy never claims a saved card without the provider: `pending` with reason unpaid or
 * processing, the open checkout's Finish Checkout / See Plans, the plan aside without charge dates until confirmed;
 * ActivationCard +93 lines, activation-copy +82, ActivatingStep +75) and 7c635966 (`plan=lifetime` accepted). Measured
 * 165.2 kB on that morning's build, 167.5 kB after (verify build env, ci-resume r5). /onboarding/done and
 * /checkout/activating keep 165 (measured 160.7 and 148.7).
 * Clerk Core 3 (clerk-core3, 2026-12-25): 168 → 170 kB. The same verify build measured 167.5 kB on d1837f2e and
 * 169.5 kB with @clerk/nextjs 7.15.3 / @clerk/clerk-js 6.50.6 (no other change); /onboarding/link likewise 139.8 →
 * 140.4 kB, so the link step gets 141 kB (P4_LINK_KB) as confirm has. Next whole kB above the measurement.
 * Product analytics (fix-r28, 2026-12-31): 170 → 171 kB. The consent buffer, the first-touch reader and the person
 * properties in the shared analytics client put the step at 170.1 kB (local verify build on 39604489); same rule as
 * above, the next whole kB above the measurement.
 * Telemetry URL scrubbing and beacon sends (fix-r29, 2027-01-01): every step +0.3 kB from the shared analytics client;
 * /onboarding/link 141.0 → 141.3 kB, so 142 as confirm has (same rule).
 */
const P4_LINK_KB = 142;
const P4_ONB_ACTIVATING_KB = 171;
const P4_CONNECTED_KB = 230;
const P4_ONBOARDING_STEPS = ["welcome", "link", "confirm", "level", "goals", "plan"];
const P4_ROUTE_BUDGETS = [
  ...P4_ONBOARDING_STEPS.map((step) => ({
    route: `/onboarding/(flow)/${step}/page`,
    label: `/onboarding/${step}`,
    maxKB: step === "confirm" ? P4_CONFIRM_KB : step === "link" ? P4_LINK_KB : P4_STEP_KB,
    noEngine: true,
  })),
  { route: "/onboarding/(flow)/activating/page", label: "/onboarding/activating", maxKB: P4_ONB_ACTIVATING_KB, noEngine: true },
  { route: "/onboarding/(flow)/done/page", label: "/onboarding/done", maxKB: P4_ACTIVATION_KB, noEngine: true },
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
 * Phase 7 rows (phase-07 plan §9.1 "Coach route bundle", §12.7): the two coach screens are ≤ 35 kB gz of route-specific
 * JS on top of the shared shell and the board chunk (measured beyond the review route, which loads the shell, the kit,
 * chess.js and P2's board), ≤ 300 kB in all like the review, no engine. zod (check 2) and OpenRouter client code
 * (check 6) are refused in every client chunk.
 */
/**
 * 38 kB since ci-resume (2026-12-24; plan §9.1 set 35). Phase 7 shipped within 35; the coach rounds that followed added
 * client features the screens now carry on first load: Stop by clientId and Try again only for retryable answers, the
 * replayed-answer caption, what-if markers and the board's arrows checked against the position, the report menu's
 * trigger, voice, the 500-character counter and the stored-explanation path (coach rounds 6-11, fix rounds 8-9). Measured
 * 36.0 kB on 2026-12-03 and 37.3 kB from coach round 11 (6af8345b) on; the report menu and the renew sheet are already
 * lazy, and the bubble's notes and actions are rendered synchronously on purpose (components.test.ts renders them).
 */
const P7_COACH_OWN_KB = 38;
const P7_COACH_TOTAL_KB = 300;
const P7_REFERENCE_ROUTE = "/(app)/review/[ref]/page";
const P7_ROUTE_BUDGETS = [
  { route: "/(app)/review/[ref]/coach/page", label: "/review/[ref]/coach", maxKB: P7_COACH_TOTAL_KB, maxOwnKB: P7_COACH_OWN_KB, beyond: P7_REFERENCE_ROUTE, noEngine: true },
  { route: "/(app)/coach/page", label: "/coach", maxKB: P7_COACH_TOTAL_KB, maxOwnKB: P7_COACH_OWN_KB, beyond: P7_REFERENCE_ROUTE, noEngine: true },
];
/** Webpack's module boundaries in a chunk (`push([[id],{123:(e,t,r)=>{…},456:function(e){…}}])`). */
const MODULE_START = /[{,](\d+):(?:\([\w$,]*\)=>|function\s*\()/g;
const modulesCache = new Map();
/** Module id → gzip bytes of its own source, for one chunk file. */
function modulesOf(rel) {
  if (modulesCache.has(rel)) return modulesCache.get(rel);
  const text = readFileSync(path.join(distDir, rel), "utf8");
  const starts = [...text.matchAll(MODULE_START)].map((m) => ({ at: m.index, id: m[1] }));
  const out = new Map();
  starts.forEach((s, i) => {
    const body = text.slice(s.at + 1, i + 1 < starts.length ? starts[i + 1].at : text.length);
    out.set(s.id, (out.get(s.id) ?? 0) + gzipSync(body, { level: 9 }).length);
  });
  modulesCache.set(rel, out);
  return out;
}
/** The OpenRouter provider's own strings: its SSE keep-alive comment, its API host, the completions path, the key name. */
const OPENROUTER_MARKER = /OPENROUTER PROCESSING|openrouter\.ai|\/chat\/completions|OPENROUTER_API_KEY/;
/**
 * Phase 9 rows (phase-09 plan §9.5): the Play hub ≤ 230 kB (no chess.js, socket client or engine on load), the queue
 * screen ≤ 250 kB (socket.io-client loaded by the connection manager's dynamic import), the challenge share page
 * ≤ 240 kB (`uqr` dynamic on mount), the accept and shared-position pages ≤ 200 kB (signed out: no Clerk UI, socket
 * or TanStack Query). No engine code on any of them; the global ZodError gate above covers their chunks.
 */
const P9_ROUTE_BUDGETS = [
  { route: "/(app)/play/(hub)/page", label: "/play", maxKB: 230, noEngine: true },
  { route: "/(app)/play/online/page", label: "/play/online", maxKB: 250, noEngine: true },
  { route: "/(app)/play/friend/[code]/page", label: "/play/friend/[code]", maxKB: 240, noEngine: true },
  { route: "/(app)/join/[code]/page", label: "/join/[code]", maxKB: 200, noEngine: true },
  { route: "/(app)/s/[code]/page", label: "/s/[code]", maxKB: 200, noEngine: true },
];
/**
 * Phase 10 rows (phase-10 plan §9.4). The pages exist in every build (`account-v3` only decides at request time whether
 * they answer or 404), so the rows are hard. The own profile and other players' profiles `/u/[username]` ≤ 250 kB (the
 * rating chart is hand-written SVG; the Games tab, the Report dialog and the bulk toolbar are lazy); the guest profile
 * `/p/[username]` ≤ 180 kB, the marketing budget, without the shell (Clerk) or the socket client; the board and pieces pages ≤ 260 kB (P2's
 * board is in the app chunk, the preview is a static FEN); Sounds, Notifications, Training and Profile edit ≤ 230 kB;
 * Account and Membership ≤ 240 kB (the delete modal, the username editor and the plan switch / cancel flows are lazy).
 * The Settings index and Appearance have no §9.4 row: they get the app list cap of optimization §5.7 (≤ 260 kB) that
 * §9.4's heading names. No engine code anywhere; `web-push` is worker-only and never in a client chunk of Notifications
 * (§9.4 "no web-push on the client"). zod (check 2) and the Query devtools (check 3) are refused in every client chunk.
 */
const P10_APP_LIST_KB = 260;
const p10Row = (page, label, maxKB, refuse) => ({ route: `/(app)/${page}/page`, label, maxKB, noEngine: true, ...(refuse && { refuse }) });
const P10_ROUTE_BUDGETS = [
  p10Row("u/[username]", "/u/[username]", 250),
  // The guest profile sits in (marketing) under P11's header: the marketing refusals less TanStack Query (its tabs read
  // the public player endpoints through P8's LearnQueryProvider, as the public Learn islands do).
  { route: "/(marketing)/p/[username]/page", label: "/p/[username]", maxKB: 180, noEngine: true, refuse: ["chess.js", "socket.io-client", "posthog-js", "clerk", "zod"] },
  p10Row("profile/edit", "/profile/edit", 230),
  p10Row("settings/(all)", "/settings", P10_APP_LIST_KB),
  p10Row("settings/board", "/settings/board", 260),
  p10Row("settings/pieces", "/settings/pieces", 260),
  p10Row("settings/appearance", "/settings/appearance", P10_APP_LIST_KB),
  p10Row("settings/sounds", "/settings/sounds", 230),
  p10Row("settings/notifications", "/settings/notifications", 230, ["web-push"]),
  p10Row("settings/training", "/settings/training", 230),
  p10Row("settings/account", "/settings/account", 240),
  p10Row("settings/membership", "/settings/membership", 240),
];
/**
 * Phase 12 rows (phase-12 plan §9.5: "First Load JS, gzip, from `next build`"). The v3 tournament pages exist in every
 * build (`tournaments-v3` only decides at request time whether they answer or 404, and `/tournaments` loads its pre-P12
 * page through `next/dynamic` while the flag is off), so the rows are hard. "Shared ≤ 200 kB + route ≤ N kB" in
 * `next build`'s own terms: the route's First Load (its own cost, as every row measures it) ≤ 200 + N kB, and the
 * route's `Size` column ≤ N kB (`maxUniqueKB`: the JS files of the route's entry that no other route loads, which is
 * how `next build` computes that column; checked equal on the P12-E2 build). `/tournaments`, the join and the results
 * pages: no chess.js; no page loads engine code (zod is refused everywhere by check 2). `@tanstack/react-virtual` is a
 * `next/dynamic` chunk above 200 rows, so no row loads it on first paint.
 */
const P12_SHARED_KB = 200;
const p12Row = (page, label, routeKB, refuse) => ({
  route: `/(app)/${page}/page`,
  label,
  maxKB: P12_SHARED_KB + routeKB,
  maxUniqueKB: routeKB,
  noEngine: true,
  ...(refuse && { refuse }),
});
const P12_ROUTE_BUDGETS = [
  // The list page sits in the `(list)` route group since fix round 14b (f50faef0: its loading.tsx wraps it alone), as the
  // room does below; the URL is unchanged.
  // Clerk Core 3 (clerk-core3, 2026-12-25): route 25 → 26 kB. Its files no other route loads measured 24.7 kB on d1837f2e
  // and 25.8 kB with the Clerk Core 3 SDK, no page change: webpack regrouped shared vendor modules (the dialog
  // primitives' chunk is now this route's alone). Next whole kB above the measurement.
  p12Row("tournaments/(list)", "/tournaments", 26, ["chess.js"]),
  // The room page sits in the `(room)` route group so its loading.tsx wraps it alone (app/loading-boundaries.test.ts).
  p12Row("t/[slug]/(room)", "/t/[slug]", 45),
  p12Row("t/[slug]/join", "/t/[slug]/join", 20, ["chess.js"]),
  p12Row("t/[slug]/results", "/t/[slug]/results", 20, ["chess.js"]),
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
  // Clerk Core 3 renamed @clerk/clerk-react to @clerk/react; both names are matched (either major in a chunk).
  clerk: (t) => /@clerk\/(?:clerk-react|react|nextjs|shared)/.test(t),
  "tanstack-query": (t) => t.includes("Missing queryFn"),
  zod: (t) => isZod(t),
  // Phase 10 (§9.4): the push sender's own error text (web-push sends from the worker only).
  "web-push": (t) => t.includes("The GCM API Key should be a non-empty string"),
};
/** Today's marketing Navbar (app/components/Navbar.tsx): its test id marks a page that is still the pre-v3 page. */
const LEGACY_PAGE_MARKER = "marketing-navbar";
/** Layouts that mount AppProviders (Phase 11 D2): on an ON build their shared files are the app's provider frame. */
const PROVIDER_LAYOUTS = ["/(app)/layout", "/onboarding/layout", "/checkout/layout", "/(auth)/layout", "/dev/layout", "/admin/layout"];
/** ts-fsrs in a chunk: its parameter names survive minification (property keys), and both appear in its defaults. */
const isFsrs = (text) => text.includes("request_retention") && text.includes("enable_short_term");
/**
 * Phase 8 rows (phase-08 plan §9.5; IC §4.1). The public Learn pages (S1, S2, S5, S6, S9, S10, S12) are server-rendered
 * with SVG mini boards and small islands: ≤ 180 kB in all and ≤ 40 kB page-specific, and none of their entry files may
 * carry chess.js, Stockfish glue, socket.io, motion, clerk-js (D8-21: visitors are read from the cookie hint) or
 * ts-fsrs. The guide with the line drill (S11) loads chess.js and the interactive board through `next/dynamic` when the
 * drill mounts: ≤ 220 kB. The lesson player (S7): board + chess.js + reducer, ≤ 260 kB, no engine. The legend-game entry
 * (S14, then P2's /game for S3): P2's /game budget, ≤ 600 kB, no engine chunk (the engine is only prefetched).
 * The (learn) pages exist in every build; LEARN_PUBLIC_V3 only decides which URLs reach them (config/rewrites/p08.mjs).
 */
const P8_PUBLIC_KB = 180;
const P8_PUBLIC_PAGE_KB = 40;
const P8_DRILL_KB = 220;
const P8_LESSON_KB = 260;
const P8_LEGEND_GAME_KB = 600;
/** The markers of code the public Learn pages must not load (each string survives minification of its library). */
const P8_FORBIDDEN = {
  "chess.js": (text) => text.includes("must contain six space-delimited fields"),
  "socket.io": (text) => text.includes("xhr poll error"),
  motion: (text) => text.includes("framerAppearId"),
  // clerk-js 6 (Clerk Core 3) no longer has clerk-js 5's "ClerkJS was loaded without UI components."; its UI-less
  // build throws "Clerk was not loaded with Ui components" instead. Either string marks clerk-js in a chunk.
  "clerk-js": (text) => text.includes("Clerk was not loaded with Ui components") || text.includes("ClerkJS was loaded without"),
};
/**
 * "The engine is only ever prefetched on Learn pages, never executed" (§9.5): the Play CTAs (S1, S2, S6, S14) call P2's
 * `prefetchEngine()`, whose manifest names the engine files (the strings ENGINE_MARKER matches) without loading them.
 * These rows refuse the engine's controller instead (the UCI handshake and the worker start, which only a page that
 * runs the engine carries: /practice has them, the prefetching pages do not).
 */
const ENGINE_RUN_MARKER = /\buciok\b|\bisready\b/;
const P8_PUBLIC = { noEngineRun: true, noFsrs: true, forbid: ["chess.js", "socket.io", "motion", "clerk-js"] };
/**
 * A (learn) page by its URL path: the row matches the app-build-manifest key under `/(marketing)/(learn)` whose path,
 * less any further route groups, is `/<page>/page` (a page moved into a group such as `legends/(catalogue)/` to scope
 * its loading.tsx keeps its row).
 */
const P8_LEARN = (page) => ({ group: "/(marketing)/(learn)", page });
const P8_ROUTE_BUDGETS = [
  ...[
    ["legends/positions", "/legends/positions"],
    ["legends/positions/[slug]", "/legends/positions/[slug]"],
    ["legends", "/legends"],
    ["legends/[slug]", "/legends/[slug]"],
    ["openings", "/openings"],
    ["openings/eco/[letter]", "/openings/eco/[letter]"],
    ["openings/[slug]", "/openings/[slug]"],
    ["learn/legends", "/learn/legends"],
  ].map(([page, label]) => ({ routeOf: P8_LEARN(page), label, maxKB: P8_PUBLIC_KB, maxPageKB: P8_PUBLIC_PAGE_KB, ...P8_PUBLIC })),
  ...[
    ["learn/openings", "/learn/openings"],
    ["learn/openings/drill/[slug]", "/learn/openings/drill/[slug]"],
  ].map(([page, label]) => ({ routeOf: P8_LEARN(page), label, maxKB: P8_DRILL_KB, noEngine: true, noFsrs: true, forbid: ["socket.io", "clerk-js"] })),
  { route: "/(app)/learn/lessons/[slug]/page", label: "/learn/lessons/[slug]", maxKB: P8_LESSON_KB, noEngine: true, noFsrs: true },
  { route: "/(app)/play/legend/[slug]/page", label: "/play/legend/[slug]", maxKB: P8_LEGEND_GAME_KB, noEngineRun: true },
];
/**
 * Phase 13 row (phase-13 plan §9.4 "Middleware: + ≈ 1.5 KB … The CI bundle report must show ≤ 2 KB of total change on
 * the launch SHA"; OPT §4 middleware ≤ 150 kB with the Clerk floor ≈ 140 kB; QA package): the edge middleware module
 * `server/middleware.js` (gzip -9), as server/middleware-manifest.json names it. Baseline recorded from the verify build of
 * the Phase 13 tree before the launch (waves 1-4; P13's own growth over f2ac48ad measured +0.7 kB gzip on the e2e build);
 * the launch SHA may add at most MAX_DELTA_KB over it and never pass MAX_KB. The other edge files the manifest lists
 * (Sentry's edge instrumentation, the webpack runtime) are reported, not budgeted. Raise the baseline only with the
 * owner's OK. A dist without the manifest (unit fixtures) skips the row.
 */
const P13_MIDDLEWARE = {
  file: "server/middleware.js",
  // The base WITHOUT Phase 13 (plan §9.4: P13's own growth counts against the +2 kB; verify-1 re-run N11). Re-measured
  // at the Phase 13 merge onto dev: the dev tip 0492a43f (fix rounds 5-13 and Phase 12; 669 B over f2ac48ad's 115,849 B,
  // none of it P13's) built with the verify build's env, `server/middleware.js` gzip -9 (node zlib level 9, as below); the merged tree measured 118,072 B (+1.55 kB, P13's own).
  // Clerk Core 3 (clerk-core3, 2026-12-25): + the SDK's own growth, measured on the verify build: 118,072 B on d1837f2e
  // (as at the P13 merge) → 131,278 B with @clerk/nextjs 7.15.3 (@clerk/backend 3), no middleware change: +13,206 B.
  // P13's own +1.55 kB still counts against maxDeltaKB.
  baseline: { commit: "0492a43f (dev before the P13 merge) + the Clerk Core 3 SDK (+13,206 B)", gzipBytes: 116_518 + 13_206 },
  maxDeltaKB: 2,
  maxKB: 150,
};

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
  // Phase 7 (phase-07 plan §9.1): the coach screens.
  ...P7_ROUTE_BUDGETS,
  // Phase 8 (phase-08 plan §9.5): the public Learn pages, the drill, the lesson player and the legend-game entry.
  ...P8_ROUTE_BUDGETS,
  // Phase 9 (phase-09 plan §9.5): the Play hub, the queue, the challenge share and accept pages, shared positions.
  ...P9_ROUTE_BUDGETS,
  // Phase 10 (phase-10 plan §9.4): profiles, profile edit and the Settings pages.
  ...P10_ROUTE_BUDGETS,
  // Phase 11 (phase-11 plan §9.1): the public site, auth and system pages (ON builds; pending until their pages exist).
  ...P11_ROUTE_BUDGETS,
  // Phase 12 (phase-12 plan §9.5): the v3 tournament pages.
  ...P12_ROUTE_BUDGETS,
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
const openRouterHits = [];
// 5. webpack's runtime names the CSS of lazily loaded chunks: `miniCssF=e=>"static/css/"+({<chunk id>:"<hash>",…})[e]+".css"`.
const LAZY_CSS_MAP = /miniCssF=\w+=>"static\/css\/"\+\(\{([^}]*)\}\)/;
// With exactly one such stylesheet webpack inlines its name instead: `miniCssF=e=>"static/css/<hash>.css"` (INTEGRATE-2:
// P8's lazy drill kit carried board.css and the form above missed it; the loader cost every route +0.7 kB).
const LAZY_CSS_ONE = /miniCssF=\w+=>"(static\/css\/[^"]+\.css)"/;
for (const chunk of chunks) {
  const text = readFileSync(path.join(distDir, chunk), "utf8");
  if (DEVTOOLS_MARKER.test(text)) devtoolsHits.push(chunk);
  if (OPENROUTER_MARKER.test(text)) openRouterHits.push(chunk);
  const isRuntime = /(^|\/)webpack-[^/]*\.js$/.test(chunk);
  const lazyCss = isRuntime ? LAZY_CSS_MAP.exec(text) : null;
  if (lazyCss && lazyCss[1].trim()) lazyCssHits.push(...lazyCss[1].split(",").map((e) => `static/css/${e.split(":")[1]?.replace(/"/g, "")}.css`));
  const lazyCssOne = isRuntime ? LAZY_CSS_ONE.exec(text) : null;
  if (lazyCssOne) lazyCssHits.push(lazyCssOne[1]);
  if (!isZod(text)) continue;
  const users = [...(routesOfFile.get(chunk) ?? [])];
  if (users.length > 0 && users.every((r) => DEV_ONLY_ROUTE.test(r) || ADMIN_ONLY_ROUTE.test(r))) zodExempt.push({ chunk, routes: users });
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
for (const c of openRouterHits) failures.push(`OpenRouter client code in client chunk ${c} (the coach's LLM layer is server-only: lib/coach/llm)`);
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
/** The manifest key of a `routeOf` row (P8): under its group, the same path once nested route groups are dropped. */
const routeKeyOf = ({ group, page }) =>
  Object.keys(appManifest.pages).find(
    (key) => key.startsWith(`${group}/`) && key.slice(group.length).replace(/\/\([^/)]+\)(?=\/)/g, "") === `/${page}/page`,
  ) ?? `${group}/${page}/page`;
for (const row of ROUTE_BUDGETS) {
  if (row.p11 && !p11Switches.publicV3) continue; // P11 rows measure the v3 site (NEXT_PUBLIC_PUBLIC_V3=on builds) only.
  const b = row.routeOf ? { ...row, route: routeKeyOf(row.routeOf) } : row;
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
  // P12 rows: `next build`'s Size column, the files of the route's entry that no other route loads.
  const uniqueBytes = files.filter((f) => routesOfFile.get(f)?.size === 1).reduce((n, f) => n + gzipBytes(f), 0);
  // Beyond a reference route (P7 rows): the modules of the route's own cost that neither the reference route nor the
  // files every route loads carry (module ids, so the shell is not charged twice when webpack groups it differently).
  const referenceFiles = b.beyond ? (appManifest.pages[b.beyond] ?? []).filter((f) => f.endsWith(".js")) : null;
  if (b.beyond && referenceFiles.length === 0) failures.push(`${b.label}: its reference route ${b.beyond} is not in app-build-manifest.json`);
  let ownBytes;
  if (referenceFiles) {
    const known = new Set();
    for (const f of [...referenceFiles, ...sharedFiles, ...rootLayoutFiles]) for (const id of modulesOf(f).keys()) known.add(id);
    const counted = new Map();
    for (const f of own) for (const [id, gz] of modulesOf(f)) if (!known.has(id) && !counted.has(id)) counted.set(id, gz);
    ownBytes = [...counted.values()].reduce((n, g) => n + g, 0);
  }
  // Engine code is refused anywhere in the page entry, root layout files included.
  const engineMarker = b.noEngine ? ENGINE_MARKER : b.noEngineRun ? ENGINE_RUN_MARKER : null;
  const engine = engineMarker ? files.filter((f) => engineMarker.test(readFileSync(path.join(distDir, f), "utf8"))) : [];
  const fsrs = b.noFsrs ? files.filter((f) => isFsrs(readFileSync(path.join(distDir, f), "utf8"))) : [];
  // P8: libraries a route must not load at all (root layout files included, as for the engine).
  const forbidden = (b.forbid ?? []).flatMap((lib) =>
    files.filter((f) => P8_FORBIDDEN[lib](readFileSync(path.join(distDir, f), "utf8"))).map((f) => ({ lib, file: f })),
  );
  routeRows.push({ ...b, gzipBytes: bytes, pageGzipBytes: pageBytes, uniqueGzipBytes: uniqueBytes, ownGzipBytes: ownBytes, printedGzipBytes: printed, files: own.length, engine, fsrs, forbidden });
  if (bytes > b.maxKB * 1000) failures.push(`${b.label} First Load JS ${kB(bytes)} kB is over its budget ${b.maxKB} kB`);
  if (b.maxPageKB !== undefined && pageBytes > b.maxPageKB * 1000) {
    failures.push(`${b.label} page-specific JS ${kB(pageBytes)} kB is over its budget ${b.maxPageKB} kB`);
  }
  if (b.maxUniqueKB !== undefined && uniqueBytes > b.maxUniqueKB * 1000) {
    failures.push(`${b.label} route JS (next build's Size: files no other route loads) ${kB(uniqueBytes)} kB is over its budget ${b.maxUniqueKB} kB`);
  }
  if (b.maxOwnKB !== undefined && ownBytes !== undefined && ownBytes > b.maxOwnKB * 1000) {
    failures.push(`${b.label} route-specific JS ${kB(ownBytes)} kB (beyond ${b.beyond}) is over its budget ${b.maxOwnKB} kB`);
  }
  for (const f of engine) {
    failures.push(
      b.noEngineRun
        ? `${b.label} loads the engine's controller in ${f} (Learn pages only prefetch the engine, phase-08 plan §9.5)`
        : `${b.label} loads engine code in ${f} (the engine must stay a lazy chunk)`,
    );
  }
  for (const f of fsrs) failures.push(`${b.label} loads ts-fsrs in ${f} (FSRS is server-only; previews arrive in the payload)`);
  for (const { lib, file } of forbidden) failures.push(`${b.label} loads ${lib} in ${file} (phase-08 plan §9.5: not on this route)`);
  // Phase 11: the chunk families the page must not load (its own files; the root layout's are the frame every page has).
  for (const family of b.refuse ?? []) {
    const hits = files.filter((f) => FORBIDDEN[family](readFileSync(path.join(distDir, f), "utf8")));
    for (const f of hits) failures.push(`${b.label} loads ${family} in ${f} (phase-11 plan §9.1)`);
    routeRows[routeRows.length - 1].refused = (routeRows[routeRows.length - 1].refused ?? 0) + hits.length;
  }
}

// 6. Phase 13: the edge middleware (P13_MIDDLEWARE above).
let middlewareRow = null;
if (existsSync(path.join(distDir, "server", "middleware-manifest.json"))) {
  const mw = readJson("server/middleware-manifest.json");
  const edgeFiles = mw.middleware?.["/"]?.files ?? [];
  if (!edgeFiles.includes(P13_MIDDLEWARE.file) || !existsSync(path.join(distDir, P13_MIDDLEWARE.file))) {
    failures.push(`the middleware manifest does not list ${P13_MIDDLEWARE.file} (or the file is missing): the P13 middleware row cannot be measured`);
  } else {
    const bytes = gzipBytes(P13_MIDDLEWARE.file);
    const delta = bytes - P13_MIDDLEWARE.baseline.gzipBytes;
    const edgeBytes = edgeFiles.filter((f) => existsSync(path.join(distDir, f))).reduce((n, f) => n + gzipBytes(f), 0);
    middlewareRow = { file: P13_MIDDLEWARE.file, gzipBytes: bytes, deltaBytes: delta, edgeFiles: edgeFiles.length, edgeGzipBytes: edgeBytes };
    if (bytes > P13_MIDDLEWARE.maxKB * 1000) failures.push(`middleware ${kB(bytes)} kB is over its budget ${P13_MIDDLEWARE.maxKB} kB (OPT §4)`);
    if (delta > P13_MIDDLEWARE.maxDeltaKB * 1000) {
      failures.push(`middleware grew ${kB(delta)} kB over its baseline ${kB(P13_MIDDLEWARE.baseline.gzipBytes)} kB @ ${P13_MIDDLEWARE.baseline.commit} (budget +${P13_MIDDLEWARE.maxDeltaKB} kB, phase-13 plan §9.4)`);
    }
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
  `| zod in client chunks | ${zodHits.length ? `**${zodHits.length}**` : "0"}${zodExempt.length ? ` (+${zodExempt.length} on /dev/** or /admin/** only, exempt)` : ""} |`,
  `| Query devtools in client chunks | ${devtoolsHits.length} |`,
  `| OpenRouter client code in client chunks | ${openRouterHits.length} |`,
  ...routeRows.map(
    (r) =>
      `| ${r.label} First Load JS | ${kB(r.gzipBytes)} kB (budget ${r.maxKB} kB${r.maxPageKB !== undefined ? `; page-specific ${kB(r.pageGzipBytes)} kB of ${r.maxPageKB} kB` : ""}${r.maxOwnKB !== undefined ? `; route-specific ${kB(r.ownGzipBytes ?? 0)} kB of ${r.maxOwnKB} kB` : ""}${r.maxUniqueKB !== undefined ? `; route ${kB(r.uniqueGzipBytes ?? 0)} kB of ${r.maxUniqueKB} kB` : ""}${r.printedGzipBytes !== undefined ? `; next build prints ${kB(r.printedGzipBytes)} kB` : ""}${r.kind ? `, ${r.kind}` : ""}${r.noEngine ? `, engine chunks ${r.engine.length}` : ""}${r.noEngineRun ? `, engine-run chunks ${r.engine.length}` : ""}${r.noFsrs ? `, ts-fsrs chunks ${r.fsrs.length}` : ""}${r.forbid ? `, ${r.forbid.join("/")} chunks ${r.forbidden.length}` : ""}) |`,
  ),
  ...pendingRows.map((r) => `| ${r.label} First Load JS | pending until ${r.pendingUntil}: ${r.why} (budget ${r.maxKB} kB) |`),
  ...(middlewareRow
    ? [`| Middleware (${middlewareRow.file}) | ${kB(middlewareRow.gzipBytes)} kB (budget ${P13_MIDDLEWARE.maxKB} kB; ${middlewareRow.deltaBytes >= 0 ? "+" : "−"}${kB(Math.abs(middlewareRow.deltaBytes))} kB over ${P13_MIDDLEWARE.baseline.commit}, budget +${P13_MIDDLEWARE.maxDeltaKB} kB; whole edge bundle ${kB(middlewareRow.edgeGzipBytes)} kB in ${middlewareRow.edgeFiles} files) |`]
    : []),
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
        openRouter: openRouterHits,
        routes: routeRows,
        pending: pendingRows.map((r) => ({ route: r.route, label: r.label, pendingUntil: r.pendingUntil, why: r.why })),
        middleware: middlewareRow,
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

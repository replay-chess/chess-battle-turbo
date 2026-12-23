// Test-hook registry (phase-01 plan §11.6, CT X12).
//
// Every switch that exists only for tests is listed here: dev routes, request
// headers, env variables and fixture data. Each names its guard, and the guard
// must be one of the three functions below. Two checks read this file:
// - lib/test-hooks/registry.test.ts: every file under app/dev/**, app/api/dev/**
//   and app/api/test/** is covered by a route entry, and each guard is allowed;
// - e2e/specs/prod-guard.spec.ts: against a production-mode build started with
//   ALLOW_TEST_HOOKS=1 it proves every route 404s, every header is ignored and
//   every env hook is inert.
//
// Later phases add their hooks here (one entry per hook, never a new guard).
// This module is data only: no imports, so Node tests and Playwright can load it.

/** Where each allowed guard is defined. */
export const GUARD_SOURCES = {
  /** NEXT_PUBLIC_APP_ENV in {dev, test} AND ALLOW_TEST_HOOKS=1 (P1-13; never VERCEL_ENV). */
  testHooksEnabled: "lib/env-server.ts",
  /** NEXT_PUBLIC_APP_ENV in {dev, test}, or unset outside a production build. The only definition of this name. */
  isNonProdApp: "lib/billing/products.ts",
  /** SPEC D11: `/dev/**` fails closed. */
  devRoutesEnabled: "lib/env.ts",
  /**
   * NEXT_PUBLIC_APP_ENV=test (plan §11.6 telemetry-sink row). Client-side hooks can't read the server-only
   * ALLOW_TEST_HOOKS, so they can't use testHooksEnabled; this is their build-time guard.
   */
  isTestBuild: "lib/env.ts",
} as const;

export type HookGuard = keyof typeof GUARD_SOURCES;
export const ALLOWED_GUARDS = Object.keys(GUARD_SOURCES) as HookGuard[];

type HookBase = {
  id: string;
  /** Phase that introduced the hook. */
  phase: number;
  guard: HookGuard;
  description: string;
};

export type RouteHook = HookBase & {
  kind: "route";
  /** Glob (relative to apps/web) of the files the guard protects. */
  files: string;
  /** Concrete URLs prod-guard.spec.ts requests; each must 404 in production. */
  paths: string[];
};

export type HeaderHook = HookBase & {
  kind: "header";
  /** Headers sent together; with hooks off the response must equal the plain one. */
  headers: Record<string, string>;
  /** Request prod-guard.spec.ts sends with and without the headers. */
  probe: { method: "GET" | "POST"; path: string };
};

export type EnvHook = HookBase & {
  kind: "env";
  env: string;
  /** Value prod-guard's production build is started with. */
  prodGuardValue: string;
  /** How production inertness is proven: a request, a page check, or a unit test. */
  proof:
    | { by: "http"; method: "GET" | "POST"; path: string; headers?: Record<string, string>; expectStatus: number[] }
    | { by: "browser"; path: string; absentGlobal: string }
    | { by: "unit"; test: string };
};

export type DataHook = HookBase & {
  kind: "data";
  value: string;
  proof: { by: "unit"; test: string };
};

export type TestHook = RouteHook | HeaderHook | EnvHook | DataHook;

export const TEST_HOOKS: readonly TestHook[] = [
  {
    kind: "route",
    id: "dev-routes",
    phase: 1,
    guard: "devRoutesEnabled",
    description: "UI gallery, shell and stage demos, data-layer demo, skeleton demo, board demo (P2)",
    files: "app/dev/**",
    paths: [
      "/dev/ui",
      "/dev/ui/sections/foundations",
      "/dev/ui/sections/controls",
      "/dev/ui/sections/overlays",
      "/dev/ui/sections/shell",
      "/dev/ui/sections/layout",
      "/dev/ui/sections/learn",
      "/dev/ui/shell",
      "/dev/ui/stage",
      "/dev/ui/data",
      "/dev/ui/skeletons",
      "/dev/ui/board",
      "/dev/ui/game",
      // Phase 3 (phase-03 plan §4.10): the review, game-over and around-review demo routes.
      "/dev/ui/review",
      "/dev/ui/review/complete",
      "/dev/ui/review/share",
      "/dev/ui/game-over",
      "/dev/ui/games",
      "/dev/ui/compare",
      "/dev/ui/practice",
      // Phase 4 (phase-04 plan §4.12): the activating demo (WP-D).
      "/dev/ui/activating",
      // Phase 4 (phase-04 plan §4.12): the onboarding demo index and one step page (matches /dev/ui/onboarding/[step]).
      "/dev/ui/onboarding",
      "/dev/ui/onboarding/welcome",
      // P4 WP-G: /settings/connected in its ten board states (phase-04 plan §4.12).
      "/dev/ui/connected",
      // Phase 4 (phase-04 plan §7.7.4): the provider fault table page (also admin + testHooksEnabled() in the page).
      "/dev/import",
      // Phase 5 (phase-05 plan §2.1 "Dev demo routes", §4): the Train, runner, summary and Home demo routes
      // (`?state=`, `?stress=1`), fed by app/dev/ui/_fixtures/train.ts (WP-F, WP-G, WP-H build the pages).
      "/dev/ui/train/hub",
      "/dev/ui/train/bank",
      "/dev/ui/train/runner",
      "/dev/ui/train/puzzles",
      "/dev/ui/train/summary",
      "/dev/ui/home",
      // Phase 6 (phase-06 plan §4.1, §7.10): the Weakness Profile demo (`?state=`, `lesson=1`, `stress=1`; WP6).
      "/dev/ui/weakness",
      // Phase 7 (phase-07 plan §4.9): the coach screen in each state on the G-01 fixtures, scripted in-memory stream.
      "/dev/ui/coach",
      // Phase 8 (phase-08 plan §12.3 "Demo routes", §12.8): the Learn demo routes over the real catalogue rows.
      "/dev/ui/learn/catalogue",
      "/dev/ui/learn/game",
      "/dev/ui/learn/lesson",
      // Phase 9 (phase-09 plan §4.10, §7.9): the Play hub, queue, match-found, challenge share, accept and shared-position
      // demo routes (every state reachable with `?state=`; WP-D, WP-E, WP-F, WP-G build the pages).
      "/dev/ui/play/hub",
      "/dev/ui/play/queue",
      "/dev/ui/play/match",
      "/dev/ui/play/challenge",
      "/dev/ui/play/accept",
      "/dev/ui/play/share",
      // Phase 11 (phase-11 plan §12.0 X12, §13.2): the throwing page behind the 500 boundary specs (WP-D) and the
      // /dev/ui/p11/* board-state demos (`?state=`) of every P11 screen.
      "/dev/throw",
      "/dev/ui/p11/landing",
      "/dev/ui/p11/pricing",
      "/dev/ui/p11/paywall-soft",
      "/dev/ui/p11/blog-index",
      "/dev/ui/p11/help",
      "/dev/ui/p11/contact",
      "/dev/ui/p11/legal",
      "/dev/ui/p11/sign-in",
      "/dev/ui/p11/sign-up",
      "/dev/ui/p11/verify",
      "/dev/ui/p11/reset",
      "/dev/ui/p11/error-404",
      "/dev/ui/p11/error-500",
      "/dev/ui/p11/error-global",
      "/dev/ui/p11/offline",
      "/dev/ui/p11/pwa-update",
      "/dev/ui/p11/maintenance",
      "/dev/ui/p11/consent",
      "/dev/ui/p11/pwa-install",
      // Phase 10 (phase-10 plan §13 WP0 0.7, §7.11): the account-area demo routes (`?state=`), one per screen.
      "/dev/ui/account",
      "/dev/ui/account/profile",
      "/dev/ui/account/settings",
      "/dev/ui/account/training",
      "/dev/ui/account/membership",
      "/dev/ui/account/plan-switch",
      "/dev/ui/account/cancel",
      "/dev/ui/account/delete",
      "/dev/ui/account/notif-prompt",
      "/dev/ui/account/notify",
      "/dev/ui/account/board-sheet",
      // Phase 12 (phase-12 plan §4.16, §12.3): the tournament and admin demo routes (`?state=`; P12-E1, P12-G1).
      "/dev/ui/tournaments",
      "/dev/ui/admin",
    ],
  },
  {
    kind: "route",
    id: "dev-throw-groups",
    phase: 11,
    guard: "devRoutesEnabled",
    description:
      "P11 WP-D: one throwing page in each route group (the group's error boundary, HTTP 500); /dev/throw?where=page|marketing|auth redirects here",
    files: "app/(*)/dev/**",
    paths: ["/dev/throw/app", "/dev/throw/marketing", "/dev/throw/auth"],
  },
  {
    kind: "header",
    id: "x-rc-fault",
    phase: 1,
    guard: "testHooksEnabled",
    description: "route() answers the injected error envelope (401|402|429|500|503)",
    headers: { "x-rc-fault": "500" },
    probe: { method: "GET", path: "/api/health" },
  },
  {
    kind: "header",
    id: "x-rc-fault-429",
    phase: 1,
    guard: "testHooksEnabled",
    description: "x-rc-fault 429 with a custom Retry-After",
    headers: { "x-rc-fault": "429", "x-rc-fault-retry": "5" },
    probe: { method: "GET", path: "/api/health" },
  },
  {
    kind: "header",
    id: "x-rc-now",
    phase: 1,
    guard: "testHooksEnabled",
    description: "ctx.now from the header; also needs x-e2e-token = E2E_TEST_TOKEN",
    headers: { "x-rc-now": "946684800000", "x-e2e-token": "prod-guard-token" },
    probe: { method: "GET", path: "/api/health" },
  },
  {
    kind: "env",
    id: "flags-override",
    phase: 1,
    guard: "testHooksEnabled",
    description: "FLAGS_OVERRIDE forces flag values (e.g. shell-v3:off for the flags-off project)",
    env: "FLAGS_OVERRIDE",
    prodGuardValue: "shell-v3:on",
    proof: { by: "unit", test: "lib/flags/flags.test.ts" },
  },
  {
    kind: "env",
    id: "perf-auth-bypass",
    phase: 1,
    guard: "testHooksEnabled",
    description: "PERF_AUTH_BYPASS + x-perf-token lets k6 call member routes (H9)",
    env: "PERF_AUTH_BYPASS",
    prodGuardValue: "true",
    proof: {
      by: "http",
      method: "GET",
      path: "/api/me",
      headers: { "x-perf-token": "prod-guard-perf-token" },
      expectStatus: [401, 404],
    },
  },
  {
    kind: "env",
    id: "telemetry-sink",
    phase: 1,
    guard: "isTestBuild",
    description: "NEXT_PUBLIC_TELEMETRY_SINK=1 mirrors client events into window.__rcTelemetry (test builds only)",
    env: "NEXT_PUBLIC_TELEMETRY_SINK",
    prodGuardValue: "1",
    proof: { by: "browser", path: "/", absentGlobal: "__rcTelemetry" },
  },
  {
    kind: "data",
    id: "e2e-fixture-product",
    phase: 1,
    guard: "isNonProdApp",
    description: "subscriptionProductId 'e2e-fixture' resolves to the monthly plan outside production",
    value: "e2e-fixture",
    proof: { by: "unit", test: "lib/billing/products.test.ts" },
  },
  // ── Phase 2 (phase-02 plan 12.0 "Test hooks P2 adds"; /dev/ui/game is in the dev-routes entry above) ──
  {
    kind: "env",
    id: "timing-profile",
    phase: 2,
    guard: "isTestBuild",
    description:
      "TIMING_PROFILE=fast shrinks the socket server's study, first-move, grace, rematch and resume timers to 2–5 s. " +
      "Read only by apps/web-socket (config/env.ts), which refuses to boot with it unless APP_ENV=test; the web app never reads it. " +
      "P9 (phase-09 plan §7.9, §8.2.1) adds the matchmaking fields: widen and preset merge at 2 s, search timeout at 6 s, tick " +
      "250 ms, disconnect grace 1 s, recent-opponent window 6 s, match countdown 1 s, online join window 3 s",
    env: "TIMING_PROFILE",
    prodGuardValue: "fast",
    proof: { by: "unit", test: "../web-socket/test/config.test.ts" },
  },
  {
    kind: "data",
    id: "fixture-socket-server",
    phase: 2,
    guard: "isTestBuild",
    description:
      "e2e/fixtures/socket-server.ts: the fast (:3102) and restartable (:3103) socket servers, APP_ENV=test with a per-run " +
      "ops key; pages reach them only through the Playwright WebSocket route, so no build ships a URL to them",
    value: "ws://127.0.0.1:3102, ws://127.0.0.1:3103",
    proof: { by: "unit", test: "../web-socket/test/config.test.ts" },
  },
  {
    kind: "data",
    id: "e2e-run-claim",
    phase: 2,
    guard: "isTestBuild",
    description: "Socket token claim e2eRun (queue isolation per test pair); minting refuses it unless the token env is test",
    value: "e2eRun",
    proof: { by: "unit", test: "lib/hooks/socket-token.test.ts" },
  },
  // ── Phase 9 (phase-09 plan §7.3 "Test isolation", §7.9 test hooks; the /dev/ui/play/* routes are in dev-routes) ──
  {
    kind: "data",
    id: "e2e-run-queue-prefix",
    phase: 9,
    guard: "isTestBuild",
    description:
      "With APP_ENV=test the socket's matchmaker prefixes every bucket key with the token's e2eRun claim (P2's claim, above), " +
      "so only sockets of the same Playwright test can pair; without the claim, or outside test, the prefix is empty",
    value: "e2eRun:<group>:std | e2eRun:<group>:legend:<slug>",
    proof: { by: "unit", test: "../../packages/contracts/src/socket/test/queue.p9.test.ts" },
  },
  {
    kind: "data",
    id: "p09-persona-resets",
    phase: 9,
    guard: "isNonProdApp",
    description:
      "The P9 lease-pool personas `ratings-fresh` (no player_ratings rows, no rated games), `challenge-cap` (the daily " +
      "challenge cap reached through real create calls) and `share-cap` (20 position shares in 24 h). Applied by " +
      "scripts/dev/personas.ts on pool users only, and only to the dev endpoint or a local Docker Postgres " +
      "(prisma/seed-guards.ts); no build reads them",
    value: "ratings-fresh, challenge-cap, share-cap",
    proof: { by: "unit", test: "scripts/dev/personas.test.ts" },
  },
  // ── Phase 3 (phase-03 plan §7.9, §11.2 rule 10) ──
  {
    kind: "env",
    id: "worker-fault",
    phase: 3,
    guard: "isTestBuild",
    description:
      "WORKER_FAULT (fail_at_ply:n, stall_at_ply:n, engine_crash:n, hold_queue, pause_at:<step>:<ms>) and ENGINE=fake. Read " +
      "only by apps/analysis-worker (config/env.ts): honoured with APP_ENV dev|test, the worker refuses to boot with either " +
      "under APP_ENV=production; a kick body's one-shot fault is honoured only with APP_ENV=test. The web app never reads them",
    env: "WORKER_FAULT",
    prodGuardValue: "fail_at_ply:1",
    proof: { by: "unit", test: "../analysis-worker/src/boot.test.ts" },
  },
  {
    kind: "route",
    id: "dev-import-fault",
    phase: 4,
    guard: "testHooksEnabled",
    description:
      "The provider fault table (phase-04 plan §7.7.4): /api/dev/import-fault forwards {v:1, provider, mode, ttlSec} to the " +
      "worker's /internal/dev/fault (signed webwk). Admin session or x-e2e-token only; 404 for everyone else and in every " +
      "production build. The worker side is IMPORT_FAULTS_ALLOWED (env hook below)",
    files: "app/api/dev/import-fault/**",
    paths: ["/api/dev/import-fault"],
  },
  {
    kind: "env",
    id: "import-faults-allowed",
    phase: 4,
    guard: "testHooksEnabled",
    description:
      "IMPORT_FAULTS_ALLOWED=1 turns on the analysis worker's provider fault table (apps/analysis-worker/src/dev/faults.ts). " +
      "Read only by the worker (config/env.ts); it refuses to boot with it under APP_ENV=production. The web never reads it",
    env: "IMPORT_FAULTS_ALLOWED",
    prodGuardValue: "1",
    proof: { by: "unit", test: "../analysis-worker/src/dev/__tests__/faults.test.ts" },
  },
  // ── Phase 4 (phase-04 plan §12.4, D4-19; WP-H) ──
  {
    kind: "env",
    id: "billing-api-base-url",
    phase: 4,
    guard: "isTestBuild",
    description:
      "POLAR_API_BASE_URL points the payment adapter's REST client at the e2e billing fake (`/polar` of " +
      "e2e/mocks/upstream-server.ts, e2e/mocks/polar/). lib/billing/providers/polar/env.ts refuses it (BillingConfigError: " +
      "routes 503, the webhook refuses) unless the app env is `test` and the URL a loopback http one, so a dev or " +
      "production build never talks to anything but the real provider; never set on Vercel",
    env: "POLAR_API_BASE_URL",
    prodGuardValue: "http://127.0.0.1:4010/polar",
    proof: { by: "unit", test: "lib/billing/providers/polar/polar.test.ts" },
  },
  {
    kind: "env",
    id: "provider-base-urls",
    phase: 4,
    guard: "isNonProdApp",
    description:
      "CHESSCOM_API_BASE / LICHESS_BASE_URL point the web (and, with their own values, the worker) at the e2e upstream mock. " +
      "lib/env-providers.ts refuses anything but the real origins when the app env is production (the worker's config/env.ts " +
      "does the same); dev and production keep them unset",
    env: "CHESSCOM_API_BASE",
    prodGuardValue: "http://127.0.0.1:4010/chesscom",
    proof: { by: "unit", test: "lib/env-providers.test.ts" },
  },
  {
    kind: "data",
    id: "upstream-mock",
    phase: 4,
    guard: "isTestBuild",
    description:
      "e2e/mocks/upstream-server.ts: Chess.com, Lichess (OAuth consent, token revoke, NDJSON export) and the billing fake " +
      "(e2e/mocks/polar/: the provider's REST API, hosted checkout, portal and signed webhooks) on 4010 (+ E2E_PORT_OFFSET), " +
      "started by playwright.config.ts only; reached only through the two env hooks above, and its webhooks only verify " +
      "against a test build's per-run POLAR_WEBHOOK_SECRET",
    value: "http://127.0.0.1:4010",
    proof: { by: "unit", test: "e2e/mocks/upstream-server.test.ts" },
  },
  // ── Phase 6 (phase-06 plan §7.10; WP8) ──
  {
    kind: "route",
    id: "dev-emit",
    phase: 6,
    guard: "testHooksEnabled",
    description:
      "POST /api/dev/emit {v:1, event, data}: one registered user-room event (CT socket/user.ts USER_EVENTS, never " +
      "entitlement:changed), validated with its schema and budget, to the CALLER's own user room through the web's signed " +
      "/internal/emit (the Weakness Profile's progress milestones in computing-to-ready.spec.ts). x-e2e-token only; 404 for " +
      "everyone else and in every production build",
    files: "app/api/dev/emit/**",
    paths: ["/api/dev/emit"],
  },
  {
    kind: "env",
    id: "weakness-seed-freeze",
    phase: 6,
    guard: "isTestBuild",
    description:
      "WEAKNESS_SEED_FREEZE=on: the analysis worker's RECOMPUTE_WEAKNESS triggers leave a seeded QUEUED row due more than a " +
      "year ahead alone (@repo/db/weakness-jobs freezeSeeded). Read only by the worker (src/weakness/settings.ts); it refuses " +
      "to boot with it under APP_ENV=production. The web never reads it",
    env: "WEAKNESS_SEED_FREEZE",
    prodGuardValue: "on",
    proof: { by: "unit", test: "../analysis-worker/src/config/env.test.ts" },
  },
  {
    kind: "data",
    id: "weakness-personas",
    phase: 6,
    guard: "isNonProdApp",
    description:
      "The P6 personas (packages/db/seed/p06-personas.ts via scripts/dev/personas.ts): real CC0 games written to a pool user " +
      "or S and graded by the running worker; a crashed last attempt (weakfail) and two-year-ahead ANALYZE_GAME jobs " +
      "(weak-computing). The persona tool refuses every host but a local Postgres and the Neon dev endpoint, and A–R",
    value: "@repo/chess-fixtures/weakness/persona-games.json",
    proof: { by: "unit", test: "../../packages/db/seed/p06-personas.test.ts" },
  },
  {
    kind: "data",
    id: "billing-webhook-fixture",
    phase: 4,
    guard: "isTestBuild",
    description:
      "e2e/fixtures/billing-webhook.ts signs any payment-provider event with the server's POLAR_WEBHOOK_SECRET (Standard " +
      "Webhooks, the billing fake's signer) and posts it to /api/webhook/billing; the secret differs on every deployed site " +
      "(and per e2e run), so these specs are @local-only",
    value: "standard-webhooks(POLAR_WEBHOOK_SECRET)",
    proof: { by: "unit", test: "e2e/fixtures/billing-webhook.test.ts" },
  },
  // ── Phase 7 (phase-07 plan D22, §11.4, §12.2; interface check §1) ──
  {
    kind: "header",
    id: "x-rc-fault-coach",
    phase: 7,
    guard: "testHooksEnabled",
    description:
      "x-rc-fault coach modes on CO-3 / CO-4 (lib/coach/faults.ts): the mock provider's scripted faults (normal, " +
      "unverified_once, unverified_twice, slow, tool_round, refusal, llm_down, timeout, max_tokens, injection_echo) and " +
      "engine_down, plus x-rc-fault-at; read only with testHooksEnabled() AND x-e2e-token = E2E_TEST_TOKEN",
    headers: { "x-rc-fault": "unverified_twice", "x-rc-fault-at": "1", "x-e2e-token": "prod-guard-token" },
    probe: { method: "POST", path: "/api/coach/messages" },
  },
  {
    kind: "env",
    id: "coach-llm-provider-mock",
    phase: 7,
    guard: "isNonProdApp",
    description:
      "COACH_LLM_PROVIDER=mock: scripted G-01 answers instead of OpenRouter (unit, route, e2e, k6, local runs). " +
      "lib/coach/llm/index.ts refuses `mock` when isProductionApp() (and `openrouter` under PERF_AUTH_BYPASS); the " +
      "worker's src/llm refuses it under APP_ENV=production",
    env: "COACH_LLM_PROVIDER",
    prodGuardValue: "mock",
    proof: { by: "unit", test: "lib/coach/llm/index.test.ts" },
  },
  {
    kind: "env",
    id: "openrouter-base-url",
    phase: 7,
    guard: "testHooksEnabled",
    description:
      "OPENROUTER_BASE_URL points the coach's OpenRouter client at the local fake (e2e/mocks/openrouter-server.ts). The web " +
      "honours it only when testHooksEnabled() and otherwise ignores (and reports) it; the worker only with APP_ENV dev|test",
    env: "OPENROUTER_BASE_URL",
    prodGuardValue: "http://127.0.0.1:4713/api/v1",
    proof: { by: "unit", test: "lib/coach/llm/index.test.ts" },
  },
  {
    kind: "data",
    id: "set-membership-script",
    phase: 7,
    guard: "isNonProdApp",
    description:
      "scripts/dev/set-membership.ts: flips a pool user's membership and emits entitlement:changed (kid web); refuses unless " +
      "isNonProdApp() and the database is the Neon dev endpoint or a local Postgres (@repo/db/seed-guards)",
    value: "scripts/dev/set-membership.ts",
    proof: { by: "unit", test: "scripts/dev/set-membership.test.ts" },
  },
  // ── Phase 11 (phase-11 plan §12.0 X12, §7.9; /dev/throw and /dev/ui/p11/* are in the dev-routes entry above) ──
  {
    kind: "env",
    id: "ops-override",
    phase: 11,
    guard: "testHooksEnabled",
    description:
      "OPS_OVERRIDE (JSON {notice?: SystemNoticeV1 | null, flags?: {auth_custom_flows?: boolean}}) is laid over getOps() " +
      "(lib/system/ops.ts): the e2e switch for the auth-v3 kill switch and for maintenance notices without Edge Config. " +
      "Ignored unless testHooksEnabled(), so a production build never reads it",
    env: "OPS_OVERRIDE",
    prodGuardValue:
      '{"notice":{"v":1,"id":"prod-guard","mode":"active","startsAt":"2026-01-01T00:00:00.000Z","endsAt":"2099-01-01T00:00:00.000Z",' +
      '"message":"prod-guard","affects":["all"]},"flags":{"auth_custom_flows":true}}',
    proof: { by: "unit", test: "lib/system/ops.test.ts" },
  },
  {
    kind: "env",
    id: "contact-email-dry-run",
    phase: 11,
    guard: "testHooksEnabled",
    description:
      "CONTACT_EMAIL_DRY_RUN=1: POST /api/contact stores the support_requests row and marks it SENT without calling " +
      "Resend (lib/support/contact.server.ts, WP-B). Honoured only when testHooksEnabled(); a production build always sends",
    env: "CONTACT_EMAIL_DRY_RUN",
    prodGuardValue: "1",
    proof: { by: "unit", test: "lib/support/contact.test.ts" },
  },
  {
    kind: "env",
    id: "test-sw",
    phase: 11,
    guard: "isTestBuild",
    description:
      "window.__rcTestSw: the fake waiting service worker the update-prompt specs drive (lib/pwa, WP-E). Installed only in " +
      "test builds that also have NEXT_PUBLIC_TELEMETRY_SINK=1; absent from every production build",
    env: "NEXT_PUBLIC_TELEMETRY_SINK",
    prodGuardValue: "1",
    // A unit proof of the guard itself: the hook loads with (app) pages only, so a browser check of `/` could never see
    // it, even in a test build (verify-2 security N4).
    proof: { by: "unit", test: "lib/pwa/test-sw.test.ts" },
  },
  // ── Phase 10 (phase-10 plan §7.1 DEV-1…6, §7.11, §12.5; /dev/ui/account/* is in the dev-routes entry above). Every
  // route answers 404 unless testHooksEnabled() AND `x-e2e-token` equals E2E_TEST_TOKEN (the plan's `isNonProd()` +
  // token, with the registry's stricter guard), and acts on the CALLER's own rows only. ──
  {
    kind: "route",
    id: "dev-billing-simulate",
    phase: 10,
    guard: "testHooksEnabled",
    description:
      "DEV-1 POST /api/dev/billing/simulate?state=past_due|paused|switching|expired: a synthetic subscription snapshot " +
      "applied to the caller's row through applySubscriptionSnapshot(…, {source: \"dev\"}) (the membership states in e2e " +
      "without a payment provider). x-e2e-token only",
    files: "app/api/dev/billing/**",
    paths: ["/api/dev/billing/simulate"],
  },
  {
    kind: "route",
    id: "dev-jobs",
    phase: 10,
    guard: "testHooksEnabled",
    description: "DEV-2 GET /api/dev/jobs?mine=1: the caller's job rows (kind, status, runAt, dedupe key; no payload secrets). x-e2e-token only",
    files: "app/api/dev/jobs/**",
    paths: ["/api/dev/jobs"],
  },
  {
    kind: "route",
    id: "dev-push-sink",
    phase: 10,
    guard: "testHooksEnabled",
    description:
      "DEV-3 POST /api/dev/push-sink/{token}: the local push endpoint e2e push subscriptions point at (the worker's " +
      "web-push request lands here instead of a browser push service); the spec reads what arrived. x-e2e-token for reads",
    files: "app/api/dev/push-sink/**",
    paths: ["/api/dev/push-sink/prod-guard"],
  },
  {
    kind: "route",
    id: "dev-notifications",
    phase: 10,
    guard: "testHooksEnabled",
    description:
      "DEV-4 GET /api/dev/notifications?kind: the caller's notification rows and the email dry-run transport's records " +
      "(subject, kind, unsubscribe link; never another user's). x-e2e-token only",
    files: "app/api/dev/notifications/**",
    paths: ["/api/dev/notifications"],
  },
  {
    kind: "route",
    id: "dev-account-deletions",
    phase: 10,
    guard: "testHooksEnabled",
    description:
      "DEV-5 GET /api/dev/account-deletions/latest: the newest account_deletions row the caller's e2e run created (step " +
      "states only; hashes and sealed fields never leave the server). x-e2e-token only",
    files: "app/api/dev/account-deletions/**",
    paths: ["/api/dev/account-deletions/latest"],
  },
  {
    kind: "route",
    id: "dev-fixtures-game",
    phase: 10,
    guard: "testHooksEnabled",
    description:
      "DEV-6 POST /api/dev/fixtures/game: one finished game for the caller from a committed CC0 PGN (packages/chess-fixtures), " +
      "written through the product's own game writer, for the profile and bulk-action specs. x-e2e-token only",
    files: "app/api/dev/fixtures/**",
    paths: ["/api/dev/fixtures/game"],
  },
  {
    kind: "data",
    id: "debug-reminder",
    phase: 10,
    guard: "isNonProdApp",
    description:
      "Settings › Notifications `?debugReminder=1` adds a \"+20 min\" reminder time option (plan §7.11) so the reminder " +
      "pipeline is testable within one session; outside non-production apps the parameter is ignored",
    value: "?debugReminder=1",
    proof: { by: "unit", test: "features/notifications/debug-reminder.test.ts" },
  },
  {
    kind: "env",
    id: "r2-endpoint",
    phase: 10,
    guard: "testHooksEnabled",
    description:
      "R2_ENDPOINT points the web's presigned R2 URLs (avatars, export downloads) at a local S3-compatible fake. The web " +
      "honours it only with testHooksEnabled() (lib/p10/env.server.ts) and ignores it otherwise; the worker refuses to boot " +
      "with it under APP_ENV=production (apps/analysis-worker/src/config/env.ts)",
    env: "R2_ENDPOINT",
    prodGuardValue: "http://127.0.0.1:5024",
    proof: { by: "unit", test: "lib/p10/env.server.test.ts" },
  },
  {
    kind: "data",
    id: "p10-persona-resets",
    phase: 10,
    guard: "isNonProdApp",
    description:
      "The P10 lease-pool personas (phase-10 plan §6.10): profile, rival, username cooldown, export, notifications, trial, " +
      "paid monthly, past due, paused, switching, training and the deletion fixture. Applied by scripts/dev/personas.ts on " +
      "pool users only (never 17-24), and only to the dev endpoint or a local Docker Postgres (prisma/seed-guards.ts); no " +
      "build reads them",
    value:
      "p10-profile, p10-rival, p10-username, p10-export, p10-notify, p10-trial, p10-paid-monthly, p10-pastdue, p10-paused, " +
      "p10-switching, p10-training, p10-delete",
    proof: { by: "unit", test: "scripts/dev/personas.test.ts" },
  },
  {
    kind: "route",
    id: "test-tournament-time",
    phase: 12,
    guard: "testHooksEnabled",
    description:
      "TH-1 POST /api/test/tournaments/{slug}/time {startsInSec?, endsInSec?, lateJoinInSec?}: shifts a tournament's start / end / late entry relative to now, moves its reminders, pushes WS-7. x-e2e-token only",
    files: "app/api/test/tournaments/*/time/**",
    paths: ["/api/test/tournaments/prod-guard/time"],
  },
  {
    kind: "route",
    id: "test-tournament-delete",
    phase: 12,
    guard: "testHooksEnabled",
    description:
      "TH-2 DELETE /api/test/tournaments/{slug}: deletes a tournament an E2E spec created (its games, reminders, positions, participants). x-e2e-token only, timing-safe",
    files: "app/api/test/tournaments/**",
    paths: ["/api/test/tournaments/prod-guard"],
  },
];

/**
 * Kill switches are production operations controls, not test hooks: they are
 * allowed in production and only log a warning there (plan §11.6).
 */
export const KILL_SWITCHES = [
  { env: "BILLING_PAYWALL", off: "off", note: "Phase 0 ops switch; startup warning when off" },
  { env: "MIDDLEWARE_MEMBER_GATE", off: "off", note: "member gate in middleware" },
  { env: "LEGACY_402_MIRROR", off: "off", note: "removed in P2" },
  { env: "EDGE_DOC_LIMIT", off: "off", note: "optional middleware document limiter" },
  // Phase 5 (phase-05 plan §7.9, §13.4; interface check §0.15: no Edge Config, so the plan's `puzzles_enabled` is env).
  { env: "PUZZLES_ENABLED", off: "off", note: "puzzle sessions and the plan's puzzle step (off: 'Puzzles are taking a break.')" },
  { env: "BANK_EXTRACT_ENABLED", off: "false", note: "worker J1 mistake extraction (analysis still completes; the backfill catches up)" },
  // Phase 6 (phase-06 plan §7.7; docs/runbooks/weakness.md "Kill switch"): the worker's RECOMPUTE_WEAKNESS.
  { env: "WEAKNESS_JOBS_ENABLED", off: "off", note: "worker weakness recomputes end DONE `skipped: disabled`; the worker's own triggers no-op; pages keep the last snapshot" },
  // Phase 11 (phase-11 plan §7.9-§7.10, §14.3; X12 lists MAINTENANCE_MODE as `kind: "ops"`): the maintenance env fallback
  // of getOps() (lib/system/ops.ts). Real in production, so an ops control and not a test hook.
  { env: "MAINTENANCE_MODE", off: "off", note: "env fallback notice: active | scheduled (with MAINTENANCE_STARTS_AT / MAINTENANCE_ENDS_AT)" },
  { env: "MAINTENANCE_SOURCE", off: "edge", note: "env = never read Edge Config (the switch if reads near the Hobby quota, or Edge Config is down)" },
  // Phase 10 (phase-10 plan §7.10-§7.11): ops controls of the account area, real in production.
  { env: "NOTIFY_SENDING", off: "off", note: "worker: notification rows are still created; the dispatcher marks them SKIPPED `sending_off` (no push, no email)" },
  { env: "EMAIL_TRANSPORT", off: "dry-run", note: "worker: emails are rendered and recorded, never sent (the default until RESEND_API_KEY is set)" },
  { env: "PAUSE_MODE", off: "off", note: "web: no pause offer on the membership page or the cancel modal (D6); `defer` default, `provider` fallback" },
] as const;

/**
 * Env values prod-guard's production build is started with. The tokens match
 * the probe headers above, so a header is proven ignored even with a valid token.
 */
export function prodGuardEnv(): Record<string, string> {
  const env: Record<string, string> = {
    NEXT_PUBLIC_APP_ENV: "production",
    ALLOW_TEST_HOOKS: "1",
    E2E_TEST_TOKEN: "prod-guard-token",
    PERF_TOKEN: "prod-guard-perf-token",
  };
  for (const hook of TEST_HOOKS) if (hook.kind === "env") env[hook.env] = hook.prodGuardValue;
  return env;
}

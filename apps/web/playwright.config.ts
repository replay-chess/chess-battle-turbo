import { defineConfig, devices, type PlaywrightTestConfig } from "@playwright/test";
import { config } from "dotenv";
import { randomBytes } from "crypto";
import { readFileSync } from "fs";
import { fileURLToPath } from "url";
import path from "path";
import type { ConsoleGuardOptions } from "./e2e/fixtures/console-guard";
import type { TelemetryOptions } from "./e2e/fixtures/telemetry";
import { prodGuardEnv } from "./lib/test-hooks/registry";
import {
  DEFAULT_SINK_PORT,
  E2E_PORT_OFFSET,
  FAST_SOCKET_PORT,
  MAIN_SOCKET_PORT,
  SOCKET_SERVER_COMMAND,
  WEB_PORT,
  socketServerEnv,
} from "./e2e/fixtures/socket-server";
import { WORKER_PORT, WORKER_SERVER_COMMAND, WORKER_URL, workerFaultsHonoured, workerServerEnv } from "./e2e/fixtures/analysis-worker";
import { UPSTREAM_PORT, upstreamEnv } from "./e2e/mocks/upstream-client";
import { newWebhookSecret } from "./e2e/fixtures/billing-webhook";
import { PUZZLE_SHARDS_PORT, puzzleShardEnv } from "./e2e/mocks/puzzle-shards-client";
import { OPENROUTER_FAKE_PORT, openrouterFakeEnv } from "./e2e/mocks/openrouter-client";
import { loggedCommand } from "./e2e/fixtures/server-logs";
import { assertLocalE2eDatabases } from "./e2e/fixtures/remote-db-guard";
import { CLERK_SIGNUP_TAG, clerkSignupAllowed } from "./e2e/fixtures/clerk-signup";
import { baseDevice, zoomed } from "./e2e/devices/matrix";

const WEB_DIR = path.dirname(fileURLToPath(import.meta.url));

// Load .env.test FIRST with override so E2E tests always use the dev/E2E database,
// never prod — even if a dev server is already running or .env.local is present.
// E2E_ENV_FILE names another file (an absolute path outside the repo), e.g. .env.test with a local Docker database
// for a CI-like run on a laptop; it is loaded the same way.
config({ path: process.env.E2E_ENV_FILE || path.resolve(WEB_DIR, ".env.test"), override: true });
// Every database of the run must be on a loopback host unless E2E_ALLOW_REMOTE_DB=1 (e2e/fixtures/remote-db-guard.ts):
// regression e2e-global-setup-reached-neon (P9 WP-D / WP-L). Checked here, before any web server or the global setup.
assertLocalE2eDatabases();
// A shifted run (E2E_PORT_OFFSET, e.g. a second git worktree) points the app at its own main socket and worker. `next
// dev` reads them at runtime; a `next start` build must have been built with the same value (NEXT_PUBLIC_* is inlined).
if (E2E_PORT_OFFSET) {
  process.env.NEXT_PUBLIC_WEBSOCKET_URL = `ws://localhost:${MAIN_SOCKET_PORT}`;
  process.env.ANALYSIS_WORKER_URL = WORKER_URL;
}

// ── Targets (phase-01 plan §12.3, CT X2) ────────────────────────────────────
// E2E_BASE_URL runs the suite against a deployed site (the dev URL): no local
// servers, Vercel's automation bypass headers when the secret is present, and
// `@local-only` specs (sinks, mocks, the local socket) skipped.
// PROD_GUARD=1 runs only e2e/specs/prod-guard.spec.ts against a production-mode
// build on :3200 started with every test hook switched on (plan §11.6).
const BASE_URL = process.env.E2E_BASE_URL?.replace(/\/$/, "");
const REMOTE = Boolean(BASE_URL) && !/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(BASE_URL ?? "");
const PROD_GUARD = process.env.PROD_GUARD === "1";
const PROD_GUARD_PORT = Number(process.env.PROD_GUARD_PORT ?? 3200); // P7 FIX-2: overridable for a shifted local run
const SINK_PORT = Number(process.env.POSTHOG_SINK_PORT ?? DEFAULT_SINK_PORT);
const BYPASS = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;

// ── flags-off (plan §12.3, CT X13; 1Q·2) ─────────────────────────────────────
// `--project=flags-off` (or E2E_FLAGS_OFF=1) switches to the flags-off mode: one project, served by its
// own web server with FLAGS_OVERRIDE=shell-v3:off, that runs flags-off.spec.ts and the Phase 0 specs.
// The mode is read from argv once and pinned in the env, so worker processes (which re-read this
// config with other argv) see the same projects. Port 3110, not the plan's 3100: the devices suite
// builds and reuses a server on 3100 and must never reuse this one.
const argv = process.argv;
const FLAGS_OFF =
  process.env.E2E_FLAGS_OFF === "1" ||
  argv.some((a, i) => a === "--project=flags-off" || (a === "--project" && argv[i + 1] === "flags-off"));
if (FLAGS_OFF) process.env.E2E_FLAGS_OFF = "1";
/** play-hub-v3 on for the server under test (the FLAGS_OVERRIDE it is started with), or declared for a remote run. */
const P9_FLAGS_ON =
  /(?:^|,)\s*play-hub-v3:on\b/.test(process.env.FLAGS_OVERRIDE ?? "") || process.env.E2E_PLAY_HUB_V3 === "on";
/**
 * P10: account-v3 on for the server under test. withP4Flags() turns it on unless the env's FLAGS_OVERRIDE says
 * `account-v3:off` (P10_FLAGS=off in the phase harness), or the remote site declares it off (E2E_ACCOUNT_V3=off).
 */
const P10_FLAGS_ON =
  !/(?:^|,)\s*account-v3:off\b/.test(process.env.FLAGS_OVERRIDE ?? "") && process.env.E2E_ACCOUNT_V3 !== "off";
/**
 * P12: tournaments-v3 and admin-v3 on for the server under test. withP4Flags() turns each on unless the env's
 * FLAGS_OVERRIDE says `<flag>:off` (P12_FLAGS=off in the phase harness), or the remote site declares them off
 * (E2E_TOURNAMENTS_V3=off).
 */
const P12_FLAGS_ON =
  !/(?:^|,)\s*(?:tournaments-v3|admin-v3):off\b/.test(process.env.FLAGS_OVERRIDE ?? "") && process.env.E2E_TOURNAMENTS_V3 !== "off";
const FLAGS_OFF_PORT = Number(process.env.FLAGS_OFF_PORT ?? 3110 + E2E_PORT_OFFSET);
/**
 * A local run may serve flags-off from a production build made with every P11 switch off (FLAGS_OFF_DIST_DIR, e.g.
 * `.next-p11off`, built with NEXT_PUBLIC_*_V3/CONSENT_BAR off): `pnpm start` of that dist instead of `next dev`, the
 * way CI runs it. The build's NEXT_PUBLIC_* values are fixed at build time, so it must have been built off.
 */
const FLAGS_OFF_DIST_DIR = process.env.FLAGS_OFF_DIST_DIR || undefined;
/** The open phase's flags, switched off. Every later phase appends its own `<key>:off`. */
const FLAGS_OFF_OVERRIDE =
  "shell-v3:off,live-protocol-v2:off,game-v3:off,review-v3:off,review-share:off,onboarding-v3:off,import-v3:off," +
  // P5 (phase-05 plan 7.9): Train, Home and the bank's Remove are off with the earlier phases' flags.
  // P6 (phase-06 plan 7.8): the Weakness Profile and its lit slots (hub row, Home line, nav, ⌘K, g w, the Train dot).
  "weakness:off," +
  // P7 (phase-07 plan §12.6): the coach and the review's LLM text are off with them (template lines still render).
  "coach:off,review-llm-text:off,coach-reasoning:off,coach-legend-chip:off,coach-feedback:off,coach-hint-llm:off,coach-voice:off," +
  // P8 (phase-08 plan 7.8, IC §0.7): the member Learn surfaces are off with the earlier phases' flags.
  "learn-v3:off," +
  // P9 (phase-09 plan §12.0 X11): the Play hub, queue, challenges and shared positions are off with the earlier flags,
  // so the legacy /play, /queue and /challenge/new pages (quick-match, play-with-friend) run until the deletion PR.
  "play-hub-v3:off,online-legend-pool:off," +
  // P10 (phase-10 plan §7.11; build plan §A rule 4): the account area is off with them, so middleware, nav, the profile
  // and membership UI are exactly today's (lib/auth/route-classes/p10.ts reads the same override at the edge).
  "account-v3:off," +
  // P12 (phase-12 plan §7.10; interface check D-A, D-B): the v3 tournaments and the admin console are off with them, so
  // the legacy tournament and admin pages, today's route classes (lib/auth/route-classes/p12.ts reads the same override
  // at the edge) and the hidden notification rows are exactly today's.
  "tournaments-v3:off,admin-v3:off";
// P12: the legacy tournament lifecycle (`/tournament/<ref>`, `/api/tournament/*`): flags-off only, since with
// `tournaments-v3` on the main projects serve the v3 pages (the main projects leave it out below).
const LEGACY_TOURNAMENT_SPEC = "**/specs/tournament.spec.ts";
// Phase 0 has no @smoke tags, so its specs are listed by file. tournament (≈ 10 min) stays in the main run; the
// bot and friend games cover the game flow here. P2 plan 12.10: with live-protocol-v2 and game-v3 off, the legacy
// play-with-friend and quick-match specs pass over protocol v1 until the parity gate.
const FLAGS_OFF_SPECS = [
  "**/quick-match.spec.ts",
  "**/flags-off.spec.ts",
  "**/membership.spec.ts",
  "**/paid-only.spec.ts",
  "**/pricing.spec.ts",
  "**/play-with-bot.spec.ts",
  "**/play-with-friend.spec.ts",
  // P9: with play-hub-v3 off, /queue and /challenge/new still render the legacy pages (no 308).
  "**/play/legacy-redirects.spec.ts",
  // P12 (FIX-2, interface check D-A): the legacy tournament lifecycle runs where the legacy pages are the site.
  LEGACY_TOURNAMENT_SPEC,
];

// ── review-lapsed-read on (phase-03 plan §12.3 review-lapsed.spec.ts, P3-Q1) ─────────────────────────────────────
// The flag is off for the main run (the owner's default). `--project=lapsed-read` (or E2E_LAPSED_READ=1) switches to
// one project served by its own web server with FLAGS_OVERRIDE + review-lapsed-read:on (port 3111, the same build in
// CI) that runs only the `@lapsed-read-on` tests; the main projects leave those out. The same server also has the H3
// switch `analysis-redirect` on (FIX-1): `@analysis-redirect-on` tests (analysis-redirects.spec.ts, the R1 308s) run
// there, while the main run keeps the legacy /analysis page as stage A serves it.
const LAPSED_READ =
  process.env.E2E_LAPSED_READ === "1" ||
  argv.some((a, i) => a === "--project=lapsed-read" || (a === "--project" && argv[i + 1] === "lapsed-read"));
if (LAPSED_READ) process.env.E2E_LAPSED_READ = "1";
const LAPSED_READ_PORT = Number(process.env.LAPSED_READ_PORT ?? 3111 + E2E_PORT_OFFSET);
const LAPSED_READ_TAG = /@lapsed-read-on\b/;
const ANALYSIS_REDIRECT_TAG = /@analysis-redirect-on\b/;
const FLAG_SERVER_TAGS = /@lapsed-read-on\b|@analysis-redirect-on\b/;

// ── coach-off (phase-07 plan §12.6, §14.3: the coach's rollback proof) ──────────────────────────────────────────────
// `--project=coach-off` (or E2E_COACH_OFF=1): one project served by its own web server with ONLY the P7 flags off (every
// other phase's flags as in the main run), that runs the P3 review specs (summary, moments, complete, share image and /r/,
// compare), the P2 game-over spec (review-live), the P1 shell and palette suite and the `@coach-off` spec (no coach
// entry point anywhere, every coach route a 404). The main projects leave `@coach-off` out. Port 3112 (+ offset).
const COACH_OFF =
  process.env.E2E_COACH_OFF === "1" ||
  argv.some((a, i) => a === "--project=coach-off" || (a === "--project" && argv[i + 1] === "coach-off"));
if (COACH_OFF) process.env.E2E_COACH_OFF = "1";
const COACH_OFF_PORT = Number(process.env.COACH_OFF_PORT ?? 3112 + E2E_PORT_OFFSET);
const COACH_OFF_TAG = /@coach-off\b/;
const COACH_OFF_SPECS = [
  "**/coach/coach-off.spec.ts",
  "**/shell.spec.ts",
  "**/review/review-walkthrough.spec.ts",
  "**/review/review-keyboard.spec.ts",
  "**/review/review-clean.spec.ts",
  // review-share.spec.ts is left out: it compares the share link with the page's origin, and the link's base is the
  // build's NEXT_PUBLIC_SITE_URL (the main web's port), not this server's. share-image covers /r/ here.
  "**/review/share-image.spec.ts",
  "**/review/legend-compare.spec.ts",
  "**/review/review-live.spec.ts",
];

// ── Phase 11 switches and projects (phase-11 plan §12.3; interface check R0.1) ─────────────────────────────────────────
// The three deploy switches (lib/p11/switches.ts) are ON for every main web server: the e2e builds are the v3 site
// (bin/build-e2e.sh sets them at build time; `next dev` reads them here). The flags-off server turns them OFF, proving
// today's site. `auth-v3` is the runtime switch getOps().flags.auth_custom_flows: on for the main servers through
// OPS_OVERRIDE (honoured only by test-hook builds), off for the `auth-prebuilt` server.
//   --project=sw-on (or E2E_SW_ON=1): the production build (`pnpm start` on the main port, so E2E_WEB_BUILD is implied)
//     with service workers allowed: the P11 service-worker specs, after every phase's @smoke spec (`sw-on-smoke`).
//   --project=auth-prebuilt (or E2E_AUTH_PREBUILT=1): its own web server on AUTH_PREBUILT_PORT (3112 + offset) with
//     the custom flows off, running the sign-in and sign-up specs against Clerk's prebuilt components.
const projectMode = (name: string, envName: string) => {
  const on = process.env[envName] === "1" || argv.some((a, i) => a === `--project=${name}` || (a === "--project" && argv[i + 1] === name));
  if (on) process.env[envName] = "1";
  return on;
};
const SW_ON = projectMode("sw-on", "E2E_SW_ON");
const AUTH_PREBUILT = projectMode("auth-prebuilt", "E2E_AUTH_PREBUILT");
const AUTH_PREBUILT_PORT = Number(process.env.AUTH_PREBUILT_PORT ?? 3112 + E2E_PORT_OFFSET);
/** A switch is on only for "on"; the caller's env may still say "off" for a one-off run of today's site. */
const switchValue = (name: string) => (process.env[name] === "off" ? "off" : "on");
const P11_SWITCHES_ON = {
  NEXT_PUBLIC_PUBLIC_V3: switchValue("NEXT_PUBLIC_PUBLIC_V3"),
  NEXT_PUBLIC_CONSENT_BAR: switchValue("NEXT_PUBLIC_CONSENT_BAR"),
  NEXT_PUBLIC_PWA_V3: switchValue("NEXT_PUBLIC_PWA_V3"),
};
const P11_SWITCHES_OFF = { NEXT_PUBLIC_PUBLIC_V3: "off", NEXT_PUBLIC_CONSENT_BAR: "off", NEXT_PUBLIC_PWA_V3: "off" };
const opsOverride = (authCustomFlows: boolean) => JSON.stringify({ flags: { auth_custom_flows: authCustomFlows } });
const SW_SPECS = [
  "**/system/offline.spec.ts",
  "**/system/sw-shared-device.spec.ts",
  "**/system/sw-kill.spec.ts",
  "**/system/pwa-update.spec.ts",
  // fix-r3: the worker's hedged navigation (a lost first document request).
  "**/system/sw-hedge.spec.ts",
  // fix-r4: a waiting worker takes over on public pages once no app window is open.
  "**/system/sw-public-takeover.spec.ts",
];
const AUTH_PREBUILT_SPECS = ["**/auth/sign-in.spec.ts", "**/auth/sign-up.spec.ts"];

// ── launch edge (phase-13 plan §4 S3/S5, §12.2, §12.3; QA package) ───────────────────────────────────────────────────
// `--project=launch-edge…` (or E2E_LAUNCH_EDGE=1): the main servers, with the web server `next start` of a
// NEXT_PUBLIC_LAUNCH_EDGE=on build (NEXT_DIST_DIR=<edge dist>) through e2e/scripts/launch-edge-server.ts, which sets
// PRELAUNCH_ALLOWLIST to member B's Clerk user id from the run's database. Projects: `launch-edge` (desktop 1440, every
// test), four device projects (`@launch-device` tests: the lane's 404 page and the welcome toast at desktop 125 %, iPad
// portrait, iPhone, Android) and `launch-edge-sw` (the legacy service worker spec, workers allowed). The other projects
// never run these specs: their builds have the switch off.
const LAUNCH_EDGE_MODE =
  process.env.E2E_LAUNCH_EDGE === "1" ||
  argv.some((a, i) => a.startsWith("--project=launch-edge") || (a === "--project" && (argv[i + 1] ?? "").startsWith("launch-edge")));
if (LAUNCH_EDGE_MODE) process.env.E2E_LAUNCH_EDGE = "1";
const LAUNCH_EDGE_SPECS = ["**/launch/launch-edge.spec.ts"];
const LEGACY_SW_SPECS = ["**/legacy-sw.spec.ts"];
const LAUNCH_DEVICE_TAG = /@launch-device\b/;
const launchDevice = (name: string, id: string, zoom: number) => {
  const d = zoomed(baseDevice(id), zoom);
  return { name, testMatch: LAUNCH_EDGE_SPECS, grep: LAUNCH_DEVICE_TAG, metadata: d.metadata, use: { ...d.use, serviceWorkers: "block" as const } };
};
const LAUNCH_EDGE_PROJECTS = [
  { name: "launch-edge", testMatch: LAUNCH_EDGE_SPECS, use: { ...zoomed(baseDevice("desktop-1440"), 1).use, serviceWorkers: "block" as const } },
  launchDevice("launch-edge-desktop@125", "desktop-1440", 1.25),
  launchDevice("launch-edge-ipad-portrait", "ipad-portrait", 1),
  launchDevice("launch-edge-iphone", "iphone", 1),
  launchDevice("launch-edge-android", "android", 1),
  { name: "launch-edge-sw", testMatch: LEGACY_SW_SPECS, use: { ...devices["Desktop Chrome"], serviceWorkers: "allow" as const } },
];

// ── Quarantine (CT X14) ─────────────────────────────────────────────────────
// PR CI skips quarantined tests; nightly sets E2E_INCLUDE_QUARANTINED=1 and
// reports them. An expired entry fails the run in CI.
type QuarantineEntry = { testId: string; reason: string; owner: string; expires: string; issue?: string };
function readQuarantine(): QuarantineEntry[] {
  try {
    const data = JSON.parse(readFileSync(path.join(WEB_DIR, "e2e/quarantine.json"), "utf8")) as {
      entries?: QuarantineEntry[];
    };
    return data.entries ?? [];
  } catch {
    return [];
  }
}
const quarantine = readQuarantine();
const expired = quarantine.filter((q) => !(Date.parse(`${q.expires}T23:59:59Z`) >= Date.now()));
if (expired.length) {
  const msg = `e2e/quarantine.json has expired entries: ${expired.map((q) => q.testId).join("; ")}`;
  if (process.env.CI) throw new Error(msg);
  console.warn(`[playwright] ${msg}`);
}
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** "e2e/specs/x.spec.ts › Describe › title" → matches the title path, whatever the separator. */
const quarantinePattern = (testId: string) =>
  new RegExp(
    testId
      .split("›")
      .map((s) => escapeRe(s.trim()))
      .filter(Boolean)
      .join(".*"),
  );

// ── Grep (CT X11) ───────────────────────────────────────────────────────────
// E2E_PUBLIC_ONLY=1   signed-out specs only (@public)
// E2E_PHASES=1,2      only specs tagged @p1 or @p2
// E2E_SMOKE=1         only @smoke specs, in every project that runs (the ci.yml e2e-smoke job). Use it instead of
//                     `--grep @smoke` whenever a selected project has dependencies: Playwright applies a CLI grep to
//                     the top-level projects only, so `--project=game-serial --grep @smoke` would run its dependencies
//                     (chromium, play-queue, webkit-iphone) in full. The config grep below reaches them too.
// Every condition must hold, so they compose as lookaheads.
const conditions: string[] = [];
if (process.env.E2E_PUBLIC_ONLY === "1") conditions.push("@public\\b");
if (process.env.E2E_SMOKE === "1") conditions.push("@smoke\\b");
if (process.env.E2E_PHASES) {
  const phases = process.env.E2E_PHASES.split(",").map((p) => p.trim().replace(/^p/i, "")).filter(Boolean);
  conditions.push(`@p(${phases.map(escapeRe).join("|")})\\b`);
}
const grepFor = (extra: string[] = []) => {
  const all = [...conditions, ...extra];
  return all.length ? new RegExp(`^${all.map((c) => `(?=.*${c})`).join("")}`) : undefined;
};
// `@prod-build` specs need what only a production build serves (the service worker /sw.js: next-pwa is off under
// `next dev`). They run in CI (`pnpm start` on the build), against E2E_BASE_URL and with PROD_GUARD; a local run
// serves `next dev` unless E2E_WEB_BUILD=1 (after `pnpm build`: the config then starts `pnpm start`).
const WEB_BUILD = Boolean(process.env.CI) || process.env.E2E_WEB_BUILD === "1" || SW_ON || LAUNCH_EDGE_MODE;
const DEV_SERVER = !BASE_URL && !PROD_GUARD && !WEB_BUILD;
/** The real provider's sandbox checkout run (checkout/provider-hosted.spec.ts; nightly `provider-hosted`). */
const PROVIDER_HOSTED = process.env.PROVIDER_HOSTED === "1";
const grepInvert = [
  // Specs that create a Clerk user on the shared development instance (fixtures/clerk-signup.ts) run only with
  // E2E_ALLOW_SIGNUP=1 (CI's throwaway e2e jobs). A project that sets its own grepInvert spreads THIS array, so it can
  // never re-admit them (a CLI --grep-invert is overridden by a project's grepInvert); the specs also skip themselves.
  ...(clerkSignupAllowed() ? [] : [new RegExp(`${escapeRe(CLERK_SIGNUP_TAG)}\\b`)]),
  ...(REMOTE ? [/@local-only\b/] : []),
  ...(DEV_SERVER ? [/@prod-build\b/] : []),
  // P3: kick-body faults need an APP_ENV=test worker, which runs only against a local database (CI, Docker); a run on
  // the Neon dev branch has an APP_ENV=dev worker that ignores them (fixtures/analysis-worker.ts).
  ...(REMOTE || !workerFaultsHonoured() ? [/@worker-faults\b/] : []),
  ...(LAPSED_READ ? [] : [LAPSED_READ_TAG, ANALYSIS_REDIRECT_TAG]),
  ...(COACH_OFF ? [] : [COACH_OFF_TAG]),
  // P9 (phase-09 plan §12.0 X11): the @p9 specs need play-hub-v3 on (ci.yml's P9 step, bin/e2e.sh, a remote run with
  // E2E_PLAY_HUB_V3=on). A run with it off — the earlier phases' steps, against the site as it is today — leaves them
  // out instead of failing them. The flags-off project picks its own files (legacy-redirects.spec.ts runs there).
  ...(FLAGS_OFF || P9_FLAGS_ON ? [] : [/@p9\b/]),
  // P10 (phase-10 plan §12.5): the @p10 specs need account-v3 on (every e2e server has it through withP4Flags unless the
  // env turns it off); a run with it off leaves them out instead of failing them. E2E_PHASES=10 selects them.
  ...(FLAGS_OFF || P10_FLAGS_ON ? [] : [/@p10\b/]),
  // P12 (phase-12 plan §12.3): the @p12 specs need tournaments-v3 and admin-v3 on (every e2e server has them through
  // withP4Flags unless the env turns them off); a run with them off leaves them out instead of failing them.
  ...(FLAGS_OFF || P12_FLAGS_ON ? [] : [/@p12\b/]),
  // The legacy /play flows the Play hub replaces (phase-09 plan §3, §12.4; verify-1 plan M3): quick-match and
  // play-with-friend (replaced by queue-match.spec / challenge.spec), P2's friend-full (a friend game is a challenge
  // link now: challenge.spec plays one to its end) and shell 13 (the legacy friend modal). They need the legacy page, so
  // a run with play-hub-v3 on leaves them out; with the flag off (every earlier phase's step) they run as before. The
  // flags-off project serves play-hub-v3:off whatever the env file says, so it keeps them (verify-2 tests-quality N2).
  ...(P9_FLAGS_ON && !FLAGS_OFF ? [/@legacy-play\b/] : []),
  // P4: the real provider's sandbox checkout (checkout/provider-hosted.spec.ts) runs only with PROVIDER_HOSTED=1: nightly's
  // provider-hosted job, or a local run whose web talks to the sandbox (providerSandboxEnv below).
  ...(PROVIDER_HOSTED ? [] : [/@provider-hosted\b/]),
  // Real-timing copies of the timer specs (*.real.spec.ts) run nightly only (P2 plan 12.6).
  ...(process.env.E2E_SLOW === "1" ? [] : [/@slow\b/]),
  // P8: the owner test script walks (e2e/specs/learn/owner-script*.spec.ts) run on demand only: E2E_OWNER_SCRIPT=1 on a
  // web with Learn on, E2E_OWNER_SCRIPT=learn-off on a web with `learn-v3` and LEARN_PUBLIC_V3 off.
  ...(process.env.E2E_OWNER_SCRIPT === "1"
    ? [/@owner-script-off\b/]
    : process.env.E2E_OWNER_SCRIPT === "learn-off"
      ? [/@owner-script(?!-off)\b/]
      : [/@owner-script/]),
  ...(process.env.CI && process.env.E2E_INCLUDE_QUARANTINED !== "1" ? quarantine.map((q) => quarantinePattern(q.testId)) : []),
];

// Queue specs share one matchmaking pool, so they run one at a time in their own
// project until P2's token-based isolation (plan §12.0).
const QUEUE_SPECS = ["**/quick-match.spec.ts", "**/queue-*.spec.ts"];
// Game specs that restart or replace a socket server (e2e/specs/game/serial/**) run alone, after every other project:
// a socket that boots restores every live game of the shared database (fixtures/socket-server.ts). Locally,
// `--project=game-serial --no-deps` runs them without the rest.
// P3: review/serial/** holds the specs that hold the whole e2e worker (`hold_queue`), so they also run alone, last.
// P4: onboarding/serial/** holds the spec whose upstream 429 pauses the worker's Chess.com gate for every caller.
const SERIAL_GAME_SPECS = ["**/game/serial/**/*.spec.ts", "**/review/serial/**/*.spec.ts", "**/onboarding/serial/**/*.spec.ts"];
const PROD_GUARD_SPEC = "**/prod-guard.spec.ts";
const FLAGS_OFF_SPEC = "**/flags-off.spec.ts";

const blankTelemetry = {
  NEXT_PUBLIC_POSTHOG_KEY: "",
  NEXT_PUBLIC_SENTRY_DSN: "",
  SENTRY_DSN: "",
  NEXT_PUBLIC_GA_MEASUREMENT_ID: "",
};

// The web servers Playwright starts are test builds with the sinks on (plan §10.1, §11.6): client events
// go to window.__rcTelemetry, server events to the local PostHog sink (any project key makes posthog-node
// send; POSTHOG_HOST keeps it local), and the fault hooks answer. Real telemetry keys stay blank.
// In CI the NEXT_PUBLIC_* values must also be set for `pnpm build` (ci.yml does); a reused server
// (PW_REUSE_SERVER=1) must have been started with the same values.
// ── Phase 4 (phase-04 plan §12.4, testing X3, X16) ──────────────────────────────────────────────────────────────
// The upstream mock (e2e/mocks/upstream-server.ts) on 4010 (+ offset) stands in for Chess.com, Lichess and the payment
// provider: the web reads `/chesscom`, `/lichess` and the billing fake (upstreamEnv: its base URL, a sandbox server
// setting, a dummy token and the fake's three product ids), the worker `/chesscom-worker`, `/lichess-worker` (so the
// mock tells the web's lookups from the worker's fallback), and the fake posts its signed webhooks to the web app's
// /api/webhook/billing with this run's secret (below). The onboarding and import flags are on and the paywall is on in every P4 project; the worker honours the
// import fault table (`IMPORT_FAULTS_ALLOWED=1`, refused by a production worker).
/**
 * FLAGS_OVERRIDE with the P4 flags on (unless the env already decides them). P5 (phase-05 plan 7.9) adds `train`,
 * `home` and `bank-remove`, P6 (phase-06 plan 7.8) `weakness`, P8 (phase-08 plan 7.8) `learn-v3`: on for every e2e
 * member as on dev, off in the flags-off project.
 */
function withP4Flags(override: string | undefined): string {
  const entries = (override ?? "").split(",").map((e) => e.trim()).filter(Boolean);
  // P10 (phase-10 plan §7.11, build plan §A rule 4): `account-v3` on for every e2e member, off in the flags-off project.
  for (const flag of ["onboarding-v3", "import-v3", "train", "home", "bank-remove", "weakness", "learn-v3", "account-v3"]) {
    if (!entries.some((e) => e.startsWith(`${flag}:`))) entries.push(`${flag}:on`);
  }
  // P12 (phase-12 plan §7.10): `tournaments-v3` and `admin-v3` on for every e2e server, off in the flags-off project.
  for (const flag of ["tournaments-v3", "admin-v3"]) {
    if (!entries.some((e) => e.startsWith(`${flag}:`))) entries.push(`${flag}:on`);
  }
  // P7 (phase-07 plan §12.5): the coach flags are on for every e2e member (not `coach-voice`: Web Speech has no
  // headless voice); the flags-off project turns them off (FLAGS_OFF_OVERRIDE).
  for (const flag of P07_E2E_FLAGS) {
    if (!entries.some((e) => e.startsWith(`${flag}:`))) entries.push(`${flag}:on`);
  }
  return entries.join(",");
}

// ── Phase 7 (phase-07 plan §12.2, §12.5; owner decision 2026-11-17: OpenRouter) ─────────────────────────────────────
// Every e2e run answers with the MOCK provider (COACH_LLM_PROVIDER=mock: scripted, grounded answers; never a real model
// and never a key). E2E_OPENROUTER_FAKE=1 instead serves the coach through the real OpenRouter client against the local
// OpenAI-compatible fake (e2e/mocks/openrouter-server.ts on 4013 + offset; it never calls out), for QA runs of the
// client's streaming, tool-call, usage and error paths. The worker gets the same provider and REVIEW_LLM_TEXT=on (its
// kill switch; the web's `review-llm-text` flag decides whether a review ever queues LLM text).
const P07_E2E_FLAGS = ["coach", "review-llm-text", "coach-reasoning", "coach-legend-chip", "coach-feedback", "coach-hint-llm"];
const OPENROUTER_FAKE = process.env.E2E_OPENROUTER_FAKE === "1";
const coachLlmEnv: Record<string, string> = OPENROUTER_FAKE ? openrouterFakeEnv() : { COACH_LLM_PROVIDER: "mock" };

/**
 * The billing webhook secret of this run: one made-up `whsec_` per Playwright run (or the harness env file's), shared by
 * the web (verifies), the billing fake (signs) and the specs' fixture (fixtures/billing-webhook.ts). Never a real one.
 */
process.env.POLAR_WEBHOOK_SECRET ||= newWebhookSecret();

/**
 * PROVIDER_HOSTED=1 on a local run: the web talks to the provider's real SANDBOX (never production: the adapter refuses
 * a production server outside a production app) with the POLAR_SANDBOX_* values instead of the fake, for
 * checkout/provider-hosted.spec.ts. Activation then runs through the server's own reads (the sandbox cannot reach a
 * localhost webhook). Without the sandbox token nothing changes and the spec skips itself.
 */
function providerSandboxEnv(): Record<string, string> {
  const e = process.env;
  if (!PROVIDER_HOSTED || !e.POLAR_SANDBOX_ACCESS_TOKEN) return {};
  return {
    POLAR_API_BASE_URL: "",
    POLAR_SERVER: "sandbox",
    POLAR_ACCESS_TOKEN: e.POLAR_SANDBOX_ACCESS_TOKEN,
    ...(e.POLAR_SANDBOX_WEBHOOK_SECRET ? { POLAR_WEBHOOK_SECRET: e.POLAR_SANDBOX_WEBHOOK_SECRET } : {}),
    POLAR_PRODUCT_ID_MONTHLY: e.POLAR_SANDBOX_PRODUCT_ID_MONTHLY ?? "",
    POLAR_PRODUCT_ID_YEARLY: e.POLAR_SANDBOX_PRODUCT_ID_YEARLY ?? "",
    POLAR_PRODUCT_ID_LIFETIME: e.POLAR_SANDBOX_PRODUCT_ID_LIFETIME ?? "",
  };
}

const p4WebEnv = {
  ...upstreamEnv("web"),
  ...providerSandboxEnv(),
  // P5 (phase-05 plan §9.3): puzzle shards from the CI shard server, never from R2.
  ...puzzleShardEnv(),
  FLAGS_OVERRIDE: withP4Flags(process.env.FLAGS_OVERRIDE),
  BILLING_PAYWALL: "on",
  // Checkout returns land on this server (lib/billing/return-url.ts takes the origin of this URL).
  BILLING_RETURN_ORIGIN: `http://localhost:${WEB_PORT}`,
};

/**
 * P10 WP1: the local S3-compatible fake for R2 (e2e/mocks/s3-fake-server.ts; avatar uploads, profile-edit.spec.ts).
 * Throwaway test values, never real R2: p10WebEnv honours R2_ENDPOINT only with the test hooks on outside production.
 */
const S3_FAKE_PORT = 4023 + E2E_PORT_OFFSET;
const s3FakeEnv = {
  R2_ACCOUNT_ID: "p10e2eaccount",
  R2_ACCESS_KEY_ID: "p10e2e-access-key-id",
  R2_SECRET_ACCESS_KEY: "p10e2e-not-a-secret-fake-only",
  R2_BUCKET: "media-test",
  // P10-WP5: data exports (ZIPs written by the worker's EXPORT_BUILD, downloaded through ME-13c's presigned GET).
  R2_PRIVATE_BUCKET: "private-test",
  R2_ENDPOINT: `http://127.0.0.1:${S3_FAKE_PORT}`,
  NEXT_PUBLIC_MEDIA_URL: `http://127.0.0.1:${S3_FAKE_PORT}/_media`,
};
for (const [k, v] of Object.entries(s3FakeEnv)) process.env[k] ??= v;
/**
 * P10-WP5 (account deletion and export, phase-10 plan §7.10, §8.12, §8.13): the web seals the deleted member's address
 * with ACCOUNT_DATA_KEYS and the worker's ACCOUNT_PURGE opens it for the confirmation email (dry-run transport), so both
 * processes need the same ring: one made-up test key per Playwright run (never a real key); every server inherits it.
 * WEB_APP_URL lets the worker call the web's purge steps (INT-P1, signed `wk`) and write export links; HASH_PEPPER is
 * the trial-ledger pepper the deletion hashes use (the run env normally sets it).
 */
process.env.ACCOUNT_DATA_KEYS ??= `e2e:${randomBytes(32).toString("base64")}`;
process.env.WEB_APP_URL ??= `http://localhost:${3000 + E2E_PORT_OFFSET}`;
process.env.HASH_PEPPER ??= `e2e-pepper-${randomBytes(16).toString("hex")}`;
const s3FakeServer = {
  command: loggedCommand("s3-fake", `npx tsx e2e/mocks/s3-fake-server.ts --port ${S3_FAKE_PORT}`),
  port: S3_FAKE_PORT,
  env: s3FakeEnv,
  reuseExistingServer: true,
  timeout: 15_000,
};

const testServerEnv = {
  ...blankTelemetry,
  ...s3FakeEnv,
  ...p4WebEnv,
  // Phase 11: the v3 site (the switches) with the custom auth flows (`auth-v3`), as the e2e builds are built.
  ...P11_SWITCHES_ON,
  OPS_OVERRIDE: process.env.OPS_OVERRIDE || opsOverride(true),
  // P11 contact form (WP-B): no outside mail service from a test server. The dry run is honoured only together with the
  // test hooks (ALLOW_TEST_HOOKS below); rows still go RECEIVED → SENT through the real writer.
  CONTACT_EMAIL_DRY_RUN: "1",
  SUPPORT_INBOX: process.env.SUPPORT_INBOX || "support@example.test",
  EMAIL_FROM: process.env.EMAIL_FROM || "ReplayChess <onboarding@resend.dev>",
  NEXT_PUBLIC_DEV_WIDGETS: "0",
  NEXT_PUBLIC_APP_ENV: "test",
  NEXT_PUBLIC_TELEMETRY_SINK: "1",
  ALLOW_TEST_HOOKS: "1",
  POSTHOG_HOST: `http://127.0.0.1:${SINK_PORT}`,
  POSTHOG_PROJECT_KEY: process.env.POSTHOG_PROJECT_KEY || "phc_e2e_local_sink",
  ...coachLlmEnv,
  // P8 (IC §0.6): the public Learn pages switch (build/start time); the flags-off server sets it "off". The base merge
  // had left this line in the OpenRouter fake's server object, so `next start` ran without it: the middleware (which
  // reads it at start) classed `/position/<ref>` as a member page while the build-time rewrites had the switch on.
  LEARN_PUBLIC_V3: "on",
};

/** P7: the local OpenRouter fake (only with E2E_OPENROUTER_FAKE=1). */
const openrouterFakeServer = {
  command: loggedCommand("openrouter-fake", `npx tsx e2e/mocks/openrouter-server.ts --port ${OPENROUTER_FAKE_PORT}`),
  url: `http://127.0.0.1:${OPENROUTER_FAKE_PORT}/__health`,
  reuseExistingServer: true,
  timeout: 15_000,
};

const upstreamServer = {
  // The billing fake signs its webhooks with POLAR_WEBHOOK_SECRET (inherited from this process: the per-run secret set
  // above, or the harness env file's) and posts them to the web server under test.
  command: loggedCommand("upstream-mock", `npx tsx e2e/mocks/upstream-server.ts --port ${UPSTREAM_PORT} --web http://localhost:${WEB_PORT}`),
  url: `http://127.0.0.1:${UPSTREAM_PORT}/__health`,
  reuseExistingServer: process.env.PW_REUSE_SERVER === "1",
  timeout: 15_000,
};

/** P5 (phase-05 plan §9.3): the static puzzle shard server on 4012 (+ offset), the committed fixture subset. */
const puzzleShardServer = {
  command: loggedCommand("puzzle-shards", `npx tsx e2e/mocks/puzzle-shards.ts --port ${PUZZLE_SHARDS_PORT}`),
  url: `http://127.0.0.1:${PUZZLE_SHARDS_PORT}/__health`,
  reuseExistingServer: true,
  timeout: 15_000,
};

const sinkServer = {
  // Server-side PostHog sink (plan §10.1). The web server reaches it through POSTHOG_HOST.
  command: loggedCommand("posthog-sink", `npx tsx e2e/mocks/posthog-sink.ts --port ${SINK_PORT}`),
  url: `http://127.0.0.1:${SINK_PORT}/__health`,
  reuseExistingServer: true,
  timeout: 15_000,
};

/**
 * The local socket servers (phase-02 plan 12.6, e2e/fixtures/socket-server.ts): the app's :3002 (real timings,
 * PROTOCOL_V1=on) and the fast fixture server :3102 (TIMING_PROFILE=fast, PROTOCOL_V1=off), both from source with an
 * explicit environment (APP_ENV=test, local origins, the local PostHog sink, the dev or Docker database; never
 * apps/web-socket/.env). The restartable :3103 is spawned by the `restartable` fixture in the game-serial project.
 */
const socketServer = (kind: "main" | "fast", webAppUrl: string) => ({
  command: loggedCommand(`socket-${kind}-${webAppUrl.replace(/^.*:/, "")}`, SOCKET_SERVER_COMMAND),
  url: `http://127.0.0.1:${kind === "main" ? MAIN_SOCKET_PORT : FAST_SOCKET_PORT}/ready`,
  // The flags-off and auth-prebuilt servers are origins of the same socket servers (a prebuilt sign-in lands on /train,
  // whose shell connects: FIX-2, verify-2 plan B1).
  env: socketServerEnv(kind, {
    webAppUrl,
    extraOrigins: [`http://localhost:${FLAGS_OFF_PORT}`, `http://localhost:${AUTH_PREBUILT_PORT}`],
    sinkPort: SINK_PORT,
  }),
  reuseExistingServer: process.env.PW_REUSE_SERVER === "1",
  timeout: 90_000,
});

/**
 * The e2e analysis worker (phase-03 plan §12.3; e2e/fixtures/analysis-worker.ts): from source on :3003, ENGINE=fake
 * against a local database (CI), the native Stockfish against the Neon dev branch. The web (ANALYSIS_WORKER_URL) and
 * the :3002 socket kick it; it emits analysis:* to :3002.
 */
const workerServer = () => ({
  command: loggedCommand("analysis-worker", WORKER_SERVER_COMMAND),
  url: `http://127.0.0.1:${WORKER_PORT}/ready`,
  stdout: serverStdout,
  env: {
    ...workerServerEnv({ sinkPort: SINK_PORT }),
    // P4: providers through the mock (the worker's own base), the import fault table, the shared pepper.
    ...upstreamEnv("worker"),
    // P10: the worker writes exports to (and the purge/sweep lists) the same S3 fake as the web. Explicit, like the
    // web's testServerEnv: a run env that blanks the developer's R2_* names would otherwise leave the worker without R2.
    ...s3FakeEnv,
    IMPORT_FAULTS_ALLOWED: "1",
    BILLING_PAYWALL: "on",
    ...(process.env.HASH_PEPPER ? { HASH_PEPPER: process.env.HASH_PEPPER } : {}),
    ...coachLlmEnv,
    REVIEW_LLM_TEXT: process.env.REVIEW_LLM_TEXT ?? "on",
  },
  reuseExistingServer: process.env.PW_REUSE_SERVER === "1",
  timeout: 120_000,
});

/** E2E_SERVER_LOGS=1 prints the web and worker servers' stdout (info logs: kicks, claims) next to the run. */
const serverStdout = process.env.E2E_SERVER_LOGS === "1" ? ("pipe" as const) : ("ignore" as const);

// The upstream mock starts first: the worker drains due import jobs at boot and must find the providers up.
const localServers = (): NonNullable<PlaywrightTestConfig["webServer"]> => [
  upstreamServer,
  ...(OPENROUTER_FAKE ? [openrouterFakeServer] : []),
  {
    command: loggedCommand(
      "web",
      LAUNCH_EDGE_MODE
        ? `npx tsx e2e/scripts/launch-edge-server.ts --port ${WEB_PORT}`
        : WEB_BUILD
        ? `pnpm start${WEB_PORT === 3000 ? "" : ` --port ${WEB_PORT}`}`
        : WEB_PORT === 3000
          ? "pnpm dev"
          : `node scripts/build-engine-assets.mjs && pnpm exec next dev --port ${WEB_PORT}`,
    ),
    port: WEB_PORT,
    env: testServerEnv,
    stdout: serverStdout,
    reuseExistingServer: process.env.PW_REUSE_SERVER === "1",
    timeout: process.env.CI ? 30_000 : 60_000,
  },
  socketServer("main", `http://localhost:${WEB_PORT}`),
  socketServer("fast", `http://localhost:${WEB_PORT}`),
  workerServer(),
  sinkServer,
  puzzleShardServer,
  s3FakeServer,
];

// lapsed-read: the main test build with review-lapsed-read on, on its own port (CI: `pnpm start` of the same build;
// locally a second `next dev` with its own dist dir). It shares the :3002 socket, the worker and the sink.
const lapsedReadServers = (): NonNullable<PlaywrightTestConfig["webServer"]> => [
  upstreamServer,
  {
    command: loggedCommand("web-lapsed-read", WEB_BUILD ? `pnpm start --port ${LAPSED_READ_PORT}` : `pnpm exec next dev --port ${LAPSED_READ_PORT}`),
    port: LAPSED_READ_PORT,
    env: {
      ...testServerEnv,
      FLAGS_OVERRIDE: `${withP4Flags(process.env.FLAGS_OVERRIDE)},review-lapsed-read:on,analysis-redirect:on`,
      ...(WEB_BUILD ? {} : { NEXT_DIST_DIR: ".next-lapsed" }),
    },
    reuseExistingServer: process.env.PW_REUSE_SERVER === "1",
    timeout: process.env.CI ? 60_000 : 180_000,
  },
  socketServer("main", `http://localhost:${LAPSED_READ_PORT}`),
  workerServer(),
  sinkServer,
];

// coach-off: the main test build with only the P7 flags off (CI: `pnpm start` of the same build; locally a second
// `next dev` with its own dist dir). Its own main socket (origin = this server), fast socket, worker, sink and shards.
const coachOffServers = (): NonNullable<PlaywrightTestConfig["webServer"]> => [
  upstreamServer,
  {
    command: loggedCommand("web-coach-off", WEB_BUILD ? `pnpm start --port ${COACH_OFF_PORT}` : `pnpm exec next dev --port ${COACH_OFF_PORT}`),
    port: COACH_OFF_PORT,
    env: {
      ...testServerEnv,
      // The env's override (the earlier phases' flags, as in the main run) without its P7 entries, then the P7 flags off.
      FLAGS_OVERRIDE: withP4Flags(
        [
          ...(process.env.FLAGS_OVERRIDE ?? "")
            .split(",")
            .map((e) => e.trim())
            .filter((e) => e && ![...P07_E2E_FLAGS, "coach-voice"].includes(e.split(":")[0]!)),
          ...[...P07_E2E_FLAGS, "coach-voice"].map((f) => `${f}:off`),
        ].join(","),
      ),
      ...(WEB_BUILD ? {} : { NEXT_DIST_DIR: ".next-coachoff" }),
    },
    reuseExistingServer: process.env.PW_REUSE_SERVER === "1",
    timeout: process.env.CI ? 60_000 : 180_000,
  },
  socketServer("main", `http://localhost:${COACH_OFF_PORT}`),
  socketServer("fast", `http://localhost:${COACH_OFF_PORT}`),
  workerServer(),
  sinkServer,
  puzzleShardServer,
];

// flags-off: the same test-build env plus the override, in its own dist dir (a `next dev` and a
// `next build` must not share `.next` with the main server). CI has no build for it, so it builds.
// The upstream mock too: testServerEnv points the payment provider's REST API (and the providers) at it, so without it every checkout
// of the flags-off run answered 502 (regression: flags-off-upstream-mock; membership.spec "checkout is created").
const flagsOffServers = (): NonNullable<PlaywrightTestConfig["webServer"]> => [
  upstreamServer,
  {
    command: loggedCommand(
      "web-flags-off",
      process.env.CI
        ? `pnpm build && pnpm start --port ${FLAGS_OFF_PORT}`
        : FLAGS_OFF_DIST_DIR
          ? `pnpm start --port ${FLAGS_OFF_PORT}`
          : `pnpm exec next dev --port ${FLAGS_OFF_PORT}`,
    ),
    port: FLAGS_OFF_PORT,
    env: {
      ...testServerEnv,
      FLAGS_OVERRIDE: FLAGS_OFF_OVERRIDE,
      LEARN_PUBLIC_V3: "off",
      // Phase 11 (R0.1): every P11 switch off and the prebuilt auth pages: today's site.
      ...P11_SWITCHES_OFF,
      OPS_OVERRIDE: opsOverride(false),
      NEXT_DIST_DIR: FLAGS_OFF_DIST_DIR ?? ".next-flagsoff",
    },
    reuseExistingServer: process.env.PW_REUSE_SERVER === "1",
    timeout: process.env.CI ? 600_000 : 120_000,
  },
  socketServer("main", `http://localhost:${FLAGS_OFF_PORT}`),
  sinkServer,
];

// auth-prebuilt (phase-11 plan §12.3): the main test env with `auth-v3` off, on its own port (CI: `pnpm start` of the
// same build; locally a `next dev` with its own dist dir). No worker; the main socket server, because a real sign-in
// lands on a member page whose shell connects to it (FIX-2, verify-2 plan B1).
const authPrebuiltServers = (): NonNullable<PlaywrightTestConfig["webServer"]> => [
  upstreamServer,
  socketServer("main", `http://localhost:${AUTH_PREBUILT_PORT}`),
  {
    command: loggedCommand(
      "web-auth-prebuilt",
      WEB_BUILD ? `pnpm start --port ${AUTH_PREBUILT_PORT}` : `pnpm exec next dev --port ${AUTH_PREBUILT_PORT}`,
    ),
    port: AUTH_PREBUILT_PORT,
    env: {
      ...testServerEnv,
      OPS_OVERRIDE: opsOverride(false),
      ...(WEB_BUILD ? {} : { NEXT_DIST_DIR: ".next-authprebuilt" }),
    },
    reuseExistingServer: process.env.PW_REUSE_SERVER === "1",
    timeout: process.env.CI ? 60_000 : 180_000,
  },
  sinkServer,
];

const prodGuardServer: NonNullable<PlaywrightTestConfig["webServer"]> = [
  {
    command: loggedCommand("web-prod-guard", `pnpm build && pnpm start --port ${PROD_GUARD_PORT}`),
    port: PROD_GUARD_PORT,
    env: { ...prodGuardEnv(), ...blankTelemetry, NEXT_DIST_DIR: ".next-prodcheck" },
    reuseExistingServer: process.env.PW_REUSE_SERVER === "1",
    timeout: 600_000,
  },
];

export default defineConfig<ConsoleGuardOptions & TelemetryOptions>({
  testDir: "./e2e/specs",
  fullyParallel: true,
  workers: process.env.CI ? 4 : 2,
  retries: process.env.CI ? 1 : 0,
  timeout: 180_000,
  expect: { timeout: 15_000 },
  // CI: the list (each failure's project, title, error and location in the job log), GitHub annotations, the HTML
  // report and the JSON results (uploaded by ci.yml).
  reporter: process.env.CI ? [["html"], ["json", { outputFile: "test-results/results.json" }], ["list"], ["github"]] : "list",
  use: {
    baseURL: PROD_GUARD
      ? `http://localhost:${PROD_GUARD_PORT}`
      : FLAGS_OFF
        ? `http://localhost:${FLAGS_OFF_PORT}`
        : AUTH_PREBUILT
          ? `http://localhost:${AUTH_PREBUILT_PORT}`
          : LAPSED_READ
          ? `http://localhost:${LAPSED_READ_PORT}`
          : COACH_OFF
            ? `http://localhost:${COACH_OFF_PORT}`
            : (BASE_URL ?? `http://localhost:${WEB_PORT}`),
    trace: "on-first-retry",
    screenshot: "only-on-failure",
    video: "on-first-retry",
    extraHTTPHeaders: BYPASS
      ? { "x-vercel-protection-bypass": BYPASS, "x-vercel-set-bypass-cookie": "true" }
      : undefined,
    // Console guard (CT X7): legacy specs in e2e/console-baseline.json only report.
    consoleGuard: (process.env.E2E_CONSOLE_GUARD as ConsoleGuardOptions["consoleGuard"] | undefined) ?? "enforce",
    allowConsole: [],
    // Telemetry fixture (CT X6): server events come from the local sink only.
    telemetrySinkUrl: REMOTE || PROD_GUARD ? null : `http://127.0.0.1:${SINK_PORT}`,
    telemetryCheck: true,
  },
  globalSetup: PROD_GUARD ? undefined : "./e2e/global-setup.ts",
  grep: grepFor(),
  grepInvert: grepInvert.length ? grepInvert : undefined,
  projects: PROD_GUARD
    ? [{ name: "prod-guard", testMatch: PROD_GUARD_SPEC, use: { ...devices["Desktop Chrome"] } }]
    : FLAGS_OFF
      ? [{ name: "flags-off", testMatch: FLAGS_OFF_SPECS, use: { ...devices["Desktop Chrome"] } }]
      : LAUNCH_EDGE_MODE
        ? LAUNCH_EDGE_PROJECTS
      : SW_ON
        ? [
            {
              name: "sw-on-smoke",
              testIgnore: [...QUEUE_SPECS, ...SERIAL_GAME_SPECS, PROD_GUARD_SPEC, FLAGS_OFF_SPEC, LEGACY_TOURNAMENT_SPEC, ...SW_SPECS, ...LAUNCH_EDGE_SPECS, ...LEGACY_SW_SPECS],
              grep: grepFor(["@smoke\\b"]),
              use: { ...devices["Desktop Chrome"], serviceWorkers: "allow" as const },
            },
            {
              name: "sw-on",
              testMatch: SW_SPECS,
              dependencies: ["sw-on-smoke"],
              use: { ...devices["Desktop Chrome"], serviceWorkers: "allow" as const },
            },
          ]
        : AUTH_PREBUILT
          ? [{ name: "auth-prebuilt", testMatch: AUTH_PREBUILT_SPECS, use: { ...devices["Desktop Chrome"] } }]
          : LAPSED_READ
        ? [
            {
              name: "lapsed-read",
              testMatch: ["**/review/serial/review-lapsed.spec.ts", "**/review/analysis-redirects.spec.ts"],
              grep: FLAG_SERVER_TAGS,
              use: { ...devices["Desktop Chrome"] },
            },
          ]
        : COACH_OFF
          ? [{ name: "coach-off", testMatch: COACH_OFF_SPECS, use: { ...devices["Desktop Chrome"] } }]
          : [
          {
            name: "chromium",
            // The P11 service-worker specs need the production build's worker: they run in `sw-on` only.
            testIgnore: [...QUEUE_SPECS, ...SERIAL_GAME_SPECS, PROD_GUARD_SPEC, FLAGS_OFF_SPEC, LEGACY_TOURNAMENT_SPEC, ...SW_SPECS, ...LAUNCH_EDGE_SPECS, ...LEGACY_SW_SPECS],
            use: { ...devices["Desktop Chrome"] },
          },
          {
            name: "play-queue",
            testMatch: QUEUE_SPECS,
            workers: 1,
            use: { ...devices["Desktop Chrome"] },
          },
          // The ci.yml e2e-smoke job runs `--project=chromium --project=webkit-iphone --project=game-serial` with E2E_SMOKE=1.
          // Only in CI (or E2E_WEBKIT=1), so a plain local run stays chromium-only.
          ...(process.env.CI || process.env.E2E_WEBKIT === "1"
            ? [
                {
                  name: "webkit-iphone",
                  testIgnore: [...QUEUE_SPECS, ...SERIAL_GAME_SPECS, PROD_GUARD_SPEC, FLAGS_OFF_SPEC, LEGACY_TOURNAMENT_SPEC, ...SW_SPECS, ...LAUNCH_EDGE_SPECS, ...LEGACY_SW_SPECS],
                  grep: grepFor(["@smoke\\b"]),
                  grepInvert: grepInvert.length ? grepInvert : undefined,
                  use: { ...devices["iPhone 15"] },
                },
              ]
            : []),
          {
            name: "game-serial",
            testMatch: SERIAL_GAME_SPECS,
            workers: 1,
            fullyParallel: false,
            dependencies: [
              "chromium",
              "play-queue",
              ...(process.env.CI || process.env.E2E_WEBKIT === "1" ? ["webkit-iphone"] : []),
            ],
            use: { ...devices["Desktop Chrome"] },
          },
        ],
  webServer: PROD_GUARD
    ? prodGuardServer
    : BASE_URL
      ? undefined
      : FLAGS_OFF
        ? flagsOffServers()
        : AUTH_PREBUILT
          ? authPrebuiltServers()
          : LAPSED_READ
            ? lapsedReadServers()
            : COACH_OFF
              ? coachOffServers()
              : localServers(),
});

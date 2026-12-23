// Production smoke and rehearsal suites (phase-13 plan §12.3, §11.6, §12.5, S6).
//
//   pnpm --filter web test:prod-smoke                      # @prod-smoke against PROD_SMOKE_BASE_URL
//   pnpm --filter web exec playwright test -c playwright.prod.config.ts --grep @rehearsal   # next.playchess.tech
//
// No webServer: the target is a deployed site (www.playchess.tech by default, next.playchess.tech in rehearsals, the
// deployment URL in release-prod.yml's launch mode) or a local production-mode build for a local run
// (PROD_SMOKE_BASE_URL=http://localhost:6920). A non-loopback target runs only in CI or with PROD_SMOKE_LIVE=1.
// No global setup, no database, no test hooks: the specs see what a visitor sees. Every local run passes
// --retries=0 (the config keeps the plan's one retry for the scheduled runs against a live site).
//
// Projects (P1's device list, e2e/devices/matrix.ts): prod-desktop-1440 at 100 % (and @80/@125/@150 for the
// board-bearing public pages), prod-desktop-1280, prod-ipad-landscape, prod-ipad-portrait, prod-iphone, prod-android;
// the request-level specs (redirects, authz probes, telemetry, the live and legacy-client rehearsals) run once, on
// prod-desktop-1440. P1's prod-guard spec (e2e/specs/prod-guard.spec.ts) is included by path in its own project,
// named so that `--grep @prod-smoke` selects it (Playwright matches the grep against the project name too).
//
// Rows that do not exist in the chosen launch variant are skipped by tag (e2e/prod/lib/variant-tags.ts).
// Artifacts: the JSON results only travel (CI uploads test-results/prod-results.json); no traces or videos are ever
// recorded, because a signed-in page of a production account must not end up in a public artifact. The one reporter
// (e2e/prod/lib/safe-reporter.ts) prints and stores only redacted errors: no call logs, request headers, cookies or the
// protection-bypass secret (Playwright's own list/json reporters print the call log with every request header).
import { defineConfig, devices, type Project } from "@playwright/test";
import { BASE_DEVICES, zoomed } from "./e2e/devices/matrix";
import { assertTargetAllowed, baseUrl } from "./e2e/prod/lib/target";
import { variantGrepInvert } from "./e2e/prod/lib/variant-tags";

assertTargetAllowed();
const { grepInvert } = variantGrepInvert();
const BYPASS = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;

const BOARD_SPECS = ["**/prod/public-smoke.spec.ts", "**/prod/rehearsal-member.spec.ts"];
const ONCE_SPECS = [
  "**/prod/telemetry-prod.spec.ts",
  "**/prod/redirects.spec.ts",
  "**/prod/authz-probes.spec.ts",
  "**/prod/rehearsal-live.spec.ts",
  "**/prod/rehearsal-legacy-client.spec.ts",
];

// Desktop projects get a regular desktop Chrome user agent: PostHog drops events from "HeadlessChrome" as a bot, and
// the telemetry spec reads the events the client would send.
const DESKTOP_UA = devices["Desktop Chrome"].userAgent;

function deviceProject(id: string, zoom: number, testMatch: string[]): Project {
  const d = BASE_DEVICES.find((b) => b.id === id);
  if (!d) throw new Error(`unknown device ${id}`);
  const z = zoomed(d, zoom);
  const name = zoom === 1 ? `prod-${id}` : `prod-${id}@${Math.round(zoom * 100)}`;
  return { name, testMatch, use: { ...z.use, userAgent: z.use.userAgent ?? DESKTOP_UA }, metadata: z.metadata };
}

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  workers: 2,
  retries: 1,
  timeout: 120_000,
  expect: { timeout: 20_000 },
  outputDir: "test-results/prod",
  reporter: [["./e2e/prod/lib/safe-reporter.ts", { outputFile: "test-results/prod-results.json" }]],
  grepInvert,
  use: {
    baseURL: baseUrl(),
    trace: "off",
    video: "off",
    screenshot: "only-on-failure",
    extraHTTPHeaders: BYPASS ? { "x-vercel-protection-bypass": BYPASS, "x-vercel-set-bypass-cookie": "true" } : undefined,
  },
  projects: [
    deviceProject("desktop-1440", 1, [...BOARD_SPECS, ...ONCE_SPECS]),
    deviceProject("desktop-1440", 0.8, ["**/prod/public-smoke.spec.ts"]),
    deviceProject("desktop-1440", 1.25, BOARD_SPECS),
    deviceProject("desktop-1440", 1.5, ["**/prod/public-smoke.spec.ts"]),
    deviceProject("desktop-1280", 1, ["**/prod/public-smoke.spec.ts"]),
    deviceProject("ipad-landscape", 1, ["**/prod/public-smoke.spec.ts"]),
    deviceProject("ipad-portrait", 1, BOARD_SPECS),
    deviceProject("iphone", 1, BOARD_SPECS),
    deviceProject("android", 1, BOARD_SPECS),
    { name: "prod-guard @prod-smoke", testMatch: "**/specs/prod-guard.spec.ts", use: { ...devices["Desktop Chrome"] } },
  ],
});

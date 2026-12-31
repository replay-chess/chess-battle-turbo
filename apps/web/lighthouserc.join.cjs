// Lighthouse CI for the signed-out challenge page `/join/<code>` (phase-09 plan §12.10: mobile Performance ≥ 90,
// CLS ≤ 0.05). Mobile emulation (Lighthouse's default), 3 runs, median. The code is the open challenge of the §6.8 dev
// seed (packages/db/seed/p09-dev.ts SEED_CHALLENGES.open, the same on every database it runs on). Run by nightly.yml
// (job `lighthouse-join`) against a local `next build && next start` with the test app env, the P9 flags on and a
// seeded local Postgres; locally: apply the seed to a local database, build with the same env, then
// `npx @lhci/cli@0.14.0 autorun --config=lighthouserc.join.cjs` from apps/web.
/* global module */
const SEED_OPEN_CHALLENGE = "SEEDAAA1";

module.exports = {
  ci: {
    collect: {
      url: [`http://localhost:3000/join/${SEED_OPEN_CHALLENGE}`],
      startServerCommand: "pnpm start",
      startServerReadyPattern: "Ready",
      startServerReadyTimeout: 60000,
      numberOfRuns: 3,
      settings: { chromeFlags: "--no-sandbox --headless=new" },
    },
    assert: {
      assertions: {
        "categories:performance": ["error", { minScore: 0.9, aggregationMethod: "median" }],
        "cumulative-layout-shift": ["error", { maxNumericValue: 0.05, aggregationMethod: "median" }],
        redirects: ["error", { maxLength: 0 }],
      },
    },
    upload: { target: "filesystem", outputDir: "./lhci-report-join" },
  },
};

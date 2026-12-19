// Lighthouse CI for the tournament pages (phase-12 plan §12.6 "Lighthouse CI on /tournaments and a seeded live arena
// (mobile profile: Performance ≥ 85, CLS ≤ 0.02)"; §9.6). Mobile emulation (Lighthouse's default), 3 runs, median.
// The arena is the P12 dev seed's live one (packages/db/seed/p12-dev.ts: "Friday Opera Arena", live for an hour after
// the seed runs; its slug is the same on every database). Run by nightly.yml (job `lighthouse-tournaments`) against a
// local `next build && next start` with the test app env, the P12 flags on and a seeded local Postgres; locally: apply
// the seed, build with the same env, then `npx @lhci/cli@0.14.0 autorun --config=lighthouserc.tournaments.cjs`.
/* global module */
const SEED_LIVE_ARENA = "friday-opera-arena-txc";

module.exports = {
  ci: {
    collect: {
      url: ["http://localhost:3000/tournaments", `http://localhost:3000/t/${SEED_LIVE_ARENA}`],
      startServerCommand: "pnpm start",
      startServerReadyPattern: "Ready",
      startServerReadyTimeout: 60000,
      numberOfRuns: 3,
      settings: { chromeFlags: "--no-sandbox --headless=new" },
    },
    assert: {
      assertions: {
        "categories:performance": ["error", { minScore: 0.85, aggregationMethod: "median" }],
        "cumulative-layout-shift": ["error", { maxNumericValue: 0.02, aggregationMethod: "median" }],
      },
    },
    upload: { target: "filesystem", outputDir: "./lhci-report-tournaments" },
  },
};

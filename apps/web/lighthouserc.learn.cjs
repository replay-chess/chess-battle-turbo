// Lighthouse CI for the public Learn pages (phase-08 plan §12.7 "Lighthouse mobile", §9.1; DoD P8a "Lighthouse mobile
// ≥ 90 on the four pages"). Mobile emulation with simulated 4G (Lighthouse's default), 3 runs, median: performance
// ≥ 0.90, LCP ≤ 2.0 s, CLS ≤ 0.05 on /legends, /openings, /openings/italian-game and
// /legends/positions/kasparov-topalov-1999. Against the dev deployment (stage B, after the P8 deploy), never production:
//   LHCI_BASE_URL=https://replay-chess-dev-replaychess007-1069.vercel.app npx --yes @lhci/cli@0.14.0 autorun --config=lighthouserc.learn.cjs
// or a local `next start` of a LEARN_PUBLIC_V3=on build over a database the P8 pipelines filled (LHCI_BASE_URL=http://localhost:<port>).
/* global module, process */
// Read from the shell of the person or job running Lighthouse; not a build input (so not in turbo.json).
const runEnv = { ...process.env };
const base = (runEnv.LHCI_BASE_URL || "").replace(/\/$/, "");
if (!base) throw new Error("set LHCI_BASE_URL (the dev deployment or a local next start)");
if (/(^|\.)playchess\.tech/.test(base)) throw new Error("the Learn Lighthouse run targets dev or a local server, never production");
const bypass = runEnv.VERCEL_AUTOMATION_BYPASS_SECRET;
const extraHeaders = bypass ? { "x-vercel-protection-bypass": bypass } : undefined;

module.exports = {
  ci: {
    collect: {
      url: ["/legends", "/openings", "/openings/italian-game", "/legends/positions/kasparov-topalov-1999"].map((p) => base + p),
      numberOfRuns: 3,
      settings: { chromeFlags: "--no-sandbox --headless=new", ...(extraHeaders ? { extraHeaders } : {}) },
    },
    assert: {
      assertions: {
        "categories:performance": ["error", { minScore: 0.9, aggregationMethod: "median" }],
        "largest-contentful-paint": ["error", { maxNumericValue: 2000, aggregationMethod: "median" }],
        "cumulative-layout-shift": ["error", { maxNumericValue: 0.05, aggregationMethod: "median" }],
      },
    },
    upload: { target: "filesystem", outputDir: "./lhci-report-learn" },
  },
};

/* global process */
// Rewrite registry (CF §7 "registries as directories", the same shape as ../redirects/index.mjs). next.config.js
// `rewrites()` returns allRewrites(). Each phase owns one file here (`p08.mjs`, …) exporting
// `rewrites(env) => { beforeFiles, afterFiles, fallback }`, and adds one import and one PHASES entry below; no phase
// edits another's file. The PostHog proxy rules that next.config.js always had are the P0 entry, kept first in
// `afterFiles` exactly as before.
import * as p08 from "./p08.mjs";
import * as p13 from "./p13.mjs";

/** P0: PostHog is proxied through /ingest so ad blockers don't drop events (https://posthog.com/docs/advanced/proxy/nextjs). */
const p00 = {
  rewrites: () => ({
    beforeFiles: [],
    afterFiles: [
      { source: "/ingest/static/:path*", destination: "https://us-assets.i.posthog.com/static/:path*" },
      { source: "/ingest/:path*", destination: "https://us.i.posthog.com/:path*" },
    ],
    fallback: [],
  }),
};

/** Oldest first; one line per phase file. */
const PHASES = [p00, p08, p13];

/**
 * @param {Record<string, string | undefined>} env
 * @returns {{ beforeFiles: import("next/dist/lib/load-custom-routes").Rewrite[]; afterFiles: import("next/dist/lib/load-custom-routes").Rewrite[]; fallback: import("next/dist/lib/load-custom-routes").Rewrite[] }}
 */
export function allRewrites(env = process.env) {
  const parts = PHASES.map((phase) => phase.rewrites(env));
  return {
    beforeFiles: parts.flatMap((p) => p.beforeFiles),
    afterFiles: parts.flatMap((p) => p.afterFiles),
    fallback: parts.flatMap((p) => p.fallback),
  };
}

/* global process */
// Redirect registry (phase-01 plan 13.3 1B·J, CF §7 "registries as directories"). next.config.js `redirects()`
// returns allRedirects(). Each phase owns one file here (`p06.mjs`, `p09.mjs` …) exporting
// `redirects(env) => Redirect[]`, and adds one import and one PHASES entry below; no phase edits another's file.
//
// Order matters: Next uses the first matching rule, and PHASES is concatenated oldest first, so the host
// canonicalisation in p00 always runs before any path rule. A later phase that needs a 307 on dev and a 308 in
// production sets `permanent: env.APP_ENV === "production"` (P8 D8-5).
import * as p00 from "./p00-legacy.mjs";
import * as p03 from "./p03.mjs";
import * as p06 from "./p06.mjs";
import * as p08 from "./p08.mjs";
import * as p09 from "./p09.mjs";
import * as p10 from "./p10.mjs";
import * as p11 from "./p11.mjs";
import * as p12 from "./p12.mjs";

/** Oldest first; one line per phase file. */
// P12 sits before P11 (merge order, as P10 did): P11's switch-on rule only ever appends at the end
// (test/qa/p11-marketing-routing.test.ts), and no P12 source overlaps an earlier or a P11 rule.
const PHASES = [p00, p03, p06, p08, p09, p10, p12, p11];

/**
 * @param {Record<string, string | undefined>} env
 * @returns {import("next/dist/lib/load-custom-routes").Redirect[]}
 */
export function allRedirects(env = process.env) {
  return PHASES.flatMap((phase) => phase.redirects(env));
}

export { mediaUrlOf } from "./p00-legacy.mjs";

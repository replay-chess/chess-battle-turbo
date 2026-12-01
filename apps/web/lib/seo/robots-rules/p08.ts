// Phase 8 robots.txt rules (phase-08 plan §3.1 robots row, §11 "SEO hygiene"; IC §4.1). Pure data.
//
// The member Learn surfaces are per-user and need a session: the lesson player and its completion page
// (`/learn/lessons/*`) and the legend-practice entry (`/play/legend/*`, which starts a game). They are also `noindex`
// by metadata. `/legacy/*` holds the pre-P8 Learn pages kept one release behind the LEARN_PUBLIC_V3 switch (served at
// their old URLs through rewrites; next.config.js also sends `X-Robots-Tag: noindex` there): never crawled at the
// /legacy URLs. The public catalogue (`/legends`, `/openings`, `/learn/legends`, `/learn/openings`) stays indexable.
import type { RobotsRuleSet } from "./index";

export const rules: RobotsRuleSet = {
  disallow: ["/learn/lessons", "/play/legend", "/legacy/"],
};

// Phase 9 robots.txt rules (phase-09 plan §7.6 "Robots and indexing"; interface-check §0.4). Pure data.
//
// `/join/` opens again: challenge links are the growth loop, and link-preview crawlers (Twitterbot and others) obey
// robots.txt, so a disallowed page never gets its card. The pages stay out of search results through their
// `robots: { index: false }` metadata and the `X-Robots-Tag: noindex` header (next.config.js). `/play/` is per-member
// and never content (the hub, the queue, a challenge's share page).
import type { RobotsRuleSet } from "./index";

export const rules: RobotsRuleSet = {
  undisallow: ["/join/"],
  disallow: ["/play/"],
};

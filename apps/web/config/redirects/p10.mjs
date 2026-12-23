// Phase 10 redirects (phase-10 plan §3.1 next.config row; route-map.md §6; build plan WP0-CONTRACTS):
//   /membership → /settings/membership   (the membership page lives in the settings shell)
// Flag-independent: `/membership` has never been a page of this app (it 404s before P10), so no visitor loses a page
// while `account-v3` is off; `/settings/membership` then renders today's membership UI inside the shell (§7.11).
// Always 308, as P9's rules for sources that never existed: no browser holds a cached answer for them. The query passes
// through (`?reason=payment_failed` reaches the page).
//
// `/profile` → `/@{me}` and `/profile/[referenceId]` → `/@{username}` need a lookup, so they are page-level redirects
// (WP1), not rules here.

/**
 * Same on every environment (the index passes `env`; this rule does not read it).
 * @returns {import("next/dist/lib/load-custom-routes").Redirect[]}
 */
export function redirects() {
  // fix-r14b item 5 (staging ba5b27d0): `/membership` → `/settings/membership` for everyone was a 404 while `account-v3`
  // is off. It is page-level now, per viewer (app/(app)/membership/page.tsx, lib/routing/legacy-targets.ts).
  return [];
}

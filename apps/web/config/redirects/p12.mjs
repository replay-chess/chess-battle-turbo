// Phase 12 redirects (phase-12 plan §4.0 "Redirects", D12-7; interface check D-A; build plan P12-B). Pure data plus
// env reads.
//
//   /tournaments/:slug → /t/:slug   (the share URL other plans drafted; the canonical arena page is /t/[slug])
//
// The only static rule: `/tournaments/:slug` has never been a page of this app (the legacy list is `/tournaments` alone,
// and `:slug` needs a segment, so the list keeps its URL), so no visitor loses a page while `tournaments-v3` is off;
// `/t/[slug]` then answers 404 exactly as an unknown URL does today. The other redirects of the plan's table need a
// lookup or a flag, so they are page-level (D-A): `/tournament/[ref]` and `/join-tournament/[code]` redirect inside
// their legacy pages when the flag is on (P12-E2), `/admin/chess-positions` and `/admin/tournaments/create` inside the
// legacy admin pages when `admin-v3` is on (P12-G1, P12-G2).
//
// Status (plan §4.0, CF §9): 307 unless `APP_ENV` is exactly "production" (308 is cached for good by browsers and
// crawlers, so it ships with the P13 cut-over), as P8's rules (`learnRedirectsPermanent`).

/**
 * True when these redirects are permanent (308): `APP_ENV` is exactly "production".
 * @param {Record<string, string | undefined>} env
 */
export function tournamentRedirectsPermanent(env) {
  return env.APP_ENV === "production";
}

/**
 * @param {Record<string, string | undefined>} env
 * @returns {import("next/dist/lib/load-custom-routes").Redirect[]}
 */
export function redirects(env) {
  // fix-r14b item 5 (staging ba5b27d0): `/tournaments/:slug` → `/t/:slug` for everyone was a 404 while `tournaments-v3`
  // is off. It is page-level now, per viewer (app/(app)/tournaments/[slug]/page.tsx, lib/routing/legacy-targets.ts).
  void tournamentRedirectsPermanent(env);
  return [];
}

// Phase 11 redirects (phase-11 plan §13.2 WP-B, D24; feasibility §9): the old API documentation page `/docs/api` goes to
// the Help center on the v3 public site. 307 on dev and every non-production build, 308 only in production (a browser
// caches a 308 for good). Only on NEXT_PUBLIC_PUBLIC_V3 builds: with the switch off `/docs/api` is today's page
// (interface check R0.1; the legacy page is deleted in the post-flip cleanup, R0.2). Read at build time like the switch
// itself (next.config.js `redirects()`).

/**
 * @param {Record<string, string | undefined>} env
 * @returns {import("next/dist/lib/load-custom-routes").Redirect[]}
 */
export function redirects(env) {
  if (env.NEXT_PUBLIC_PUBLIC_V3 !== "on") return [];
  return [{ source: "/docs/api", destination: "/help", permanent: env.APP_ENV === "production" }];
}

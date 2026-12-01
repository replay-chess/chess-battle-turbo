// Phase 8 rewrites (plan D8-1, §13.2 WP-2; interface-check §0.6, §4.1): the `LEARN_PUBLIC_V3` switch.
//
// The new public Learn pages live in app/(marketing)/(learn)/ at the plan's URLs (/legends, /legends/positions,
// /legends/<slug>, /openings, /openings/eco/<letter>, /openings/<slug>, /learn/legends, /learn/openings, …). The P1
// pages that answered those URLs until now were moved, unchanged, under /legacy/ (app/(app)/legacy/{legends,openings,
// position}/**, app/legacy/learn/{legends,openings}/page.tsx). This switch decides who answers:
//
//   LEARN_PUBLIC_V3 !== "on" (the default; today's dev site): every old URL is rewritten, before the filesystem
//     (`beforeFiles`), to its legacy copy, so the site renders exactly as before. The browser keeps the old URL.
//   LEARN_PUBLIC_V3 === "on": no rewrite; the URLs fall through to the (learn) pages.
//
// Read at build/start time (next.config.js), because a static page cannot read a per-user flag. `/legacy/*` itself is
// noindex (next.config.js headers()); the legacy copies are deleted one release after the parity gates (plan §13.4).
// `/position/<ref>` is rewritten only when it has a ref segment (the legacy page is `position/[referenceId]`).

/**
 * True when the new public Learn pages are on.
 * @param {Record<string, string | undefined>} env
 */
export function learnPublicV3On(env) {
  return (env.LEARN_PUBLIC_V3 ?? "").trim() === "on";
}

/** The URL families the switch moves, and where their legacy copies live. */
export const LEGACY_LEARN_REWRITES = [
  { source: "/legends", destination: "/legacy/legends" },
  { source: "/legends/:path*", destination: "/legacy/legends/:path*" },
  { source: "/openings", destination: "/legacy/openings" },
  { source: "/openings/:path*", destination: "/legacy/openings/:path*" },
  { source: "/learn/legends", destination: "/legacy/learn/legends" },
  { source: "/learn/openings", destination: "/legacy/learn/openings" },
  { source: "/position/:path+", destination: "/legacy/position/:path+" },
];

/**
 * With the switch on, a cuid in a legend or opening URL (the pre-P8 catalogue links, `^c[a-z0-9]{20,31}$`, which no slug
 * matches) goes to the catalogue ref resolver app/position/[referenceId]/route.ts (WP-5), which answers one real
 * 307/308 to the slug URL. The `[slug]` pages are on-demand ISR: a `redirect()` thrown while Next renders them answers
 * 200 with a meta refresh, not a redirect (plan D8-5, §7.5; WP-5 hand-back). The browser never sees `/position/…`.
 */
export const CUID_RESOLVER_REWRITES = [
  { source: "/legends/:ref(c[a-z0-9]{20,31})", destination: "/position/:ref" },
  { source: "/openings/:ref(c[a-z0-9]{20,31})", destination: "/position/:ref?type=opening" },
];

/**
 * @param {Record<string, string | undefined>} env
 * @returns {{ beforeFiles: import("next/dist/lib/load-custom-routes").Rewrite[]; afterFiles: import("next/dist/lib/load-custom-routes").Rewrite[]; fallback: import("next/dist/lib/load-custom-routes").Rewrite[] }}
 */
export function rewrites(env) {
  return {
    beforeFiles: (learnPublicV3On(env) ? CUID_RESOLVER_REWRITES : LEGACY_LEARN_REWRITES).map((r) => ({ ...r })),
    afterFiles: [],
    fallback: [],
  };
}

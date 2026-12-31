// Phase 8 redirects (phase-08 plan D8-5, §7.5; interface-check §0.6, §0.25). Pure data plus env reads.
//
// Only while the public Learn pages are on (`LEARN_PUBLIC_V3=on`, config/rewrites/p08.mjs): with the switch off the
// legacy pages answer these URLs exactly as before (`/openings?eco=C` is the legacy page's own family filter, `/learn`
// stays a 404), so nothing here may fire.
//
//   /openings?eco=C   → /openings/eco/c   (one rule per family letter, either case: Next cannot lower-case a capture)
//   /learn            → /legends
//   /try, /try/*      → /legends/positions   (P1's two lines in p00-legacy.mjs call tryRedirects(): P0 runs first, so
//                                             a later rule here would never win; off, they stay → /pricing, 308)
//
// Status (D8-5): 307 unless `APP_ENV` is "production" (308 is cached for good, so it ships with the P13 cut-over).
// Next passes the request's query through to the destination, so `/openings?eco=C` lands on `/openings/eco/c?eco=C`;
// the family page ignores the parameter and its canonical URL has none. The cuid → slug redirects
// (`/legends/<cuid>`, `/openings/<cuid>`) need a lookup and live in the `[slug]` pages (lib/seo/redirect.ts
// `catalogRedirect`); `/position/<ref>` is the route handler app/position/[referenceId]/route.ts.
import { learnPublicV3On } from "../rewrites/p08.mjs";

/** The ECO families of the openings catalogue (`/openings/eco/<letter>`). */
export const ECO_FAMILY_LETTERS = ["a", "b", "c", "d", "e"];

/**
 * True when these redirects are permanent (308): `APP_ENV` is exactly "production" (lib/seo/redirect.ts `permanentIn`).
 * @param {Record<string, string | undefined>} env
 */
export function learnRedirectsPermanent(env) {
  return env.APP_ENV === "production";
}

/**
 * The `/try` rules P1 owns in p00-legacy.mjs: → /pricing (permanent, as since P1) with the switch off; → the public
 * legend positions (307/308 by APP_ENV) with it on.
 * @param {Record<string, string | undefined>} env
 * @returns {import("next/dist/lib/load-custom-routes").Redirect[]}
 */
export function tryRedirects(env) {
  if (!learnPublicV3On(env)) {
    return [
      { source: "/try", destination: "/pricing", permanent: true },
      { source: "/try/:path*", destination: "/pricing", permanent: true },
    ];
  }
  const permanent = learnRedirectsPermanent(env);
  return [
    { source: "/try", destination: "/legends/positions", permanent },
    { source: "/try/:path*", destination: "/legends/positions", permanent },
  ];
}

/**
 * @param {Record<string, string | undefined>} env
 * @returns {import("next/dist/lib/load-custom-routes").Redirect[]}
 */
export function redirects(env) {
  if (!learnPublicV3On(env)) return [];
  const permanent = learnRedirectsPermanent(env);
  return [
    ...ECO_FAMILY_LETTERS.map((letter) => ({
      source: "/openings",
      has: [{ type: /** @type {const} */ ("query"), key: "eco", value: `[${letter.toUpperCase()}${letter}]` }],
      destination: `/openings/eco/${letter}`,
      permanent,
    })),
    { source: "/learn", destination: "/legends", permanent },
  ];
}

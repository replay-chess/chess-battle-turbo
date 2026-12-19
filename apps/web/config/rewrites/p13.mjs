// Phase 13 rewrites (phase-13 plan §4 S3, §11.3 "the lane reveals nothing"; verify-1 security F2/F3): the pre-launch
// lane's paths that the middleware never sees.
//
// The middleware matcher (middleware.ts) leaves out static-looking paths (any path ending in .js, .json, .txt, …) and
// the OG image routes, so the pre-launch gate (lib/launch/prelaunch-gate.ts) cannot run for them. Most are real files
// in public/ or Next assets and must stay reachable; these are not, and on the lane they would render app content to
// anyone:
//   /og/*                     OG cards drawn from production rows (challenge and share cards)
//   /llms.txt                 the crawler summary route
//   /sign-in|sign-up/<x.ext>  the Clerk catch-all pages answer any sub-path, a dotted one included
//   /_next/image?url=/og/...  the image optimizer fetching an OG card (verify-1 re-run security finding 2)
// On a lane host they are rewritten, before the filesystem, to the same not-found page the gate answers (status 404).
// `/sitemap*.xml` and `/blog/rss.xml` do reach the middleware and meet the gate itself. `/api/openings` (catalogue
// JSON), `/ingest` (the PostHog proxy) and `/robots.txt` (answers `Disallow: /` on the lane) stay as decided in P13-D30.
//
// Lane hosts: PRELAUNCH_HOST (default next.playchess.tech, with or without the FQDN's trailing dot) named by `Host` or by
// any X-Forwarded-Host entry; and on a preview deployment of the production project (VERCEL_ENV=preview, APP_ENV
// production at build time) every host (verify-1 security F3: the `launch` branch's own vercel.app URL serves the same
// build on the same data; re-run finding 1: fail closed).
// Only a NEXT_PUBLIC_LAUNCH_EDGE=on build has them; off, nothing changes.

export const PRELAUNCH_HOST_DEFAULT = "next.playchess.tech";
export const LANE_NOT_FOUND = "/_rc/not-found";

/**
 * The image optimizer's `url` values that name an OG card (`/og/...`, with any dot segments or an encoded slash in front
 * of or after `og`). `/_next/image` never meets the middleware, and its internal fetch of a local `url` carries no host,
 * so on the lane it would serve the cards that the `/og/:path*` rewrite hides (verify-1 re-run security finding 2).
 */
export const OG_IMAGE_URL = "(?:.*(?:/|%2[Ff]))?og(?:(?:/|%2[Ff]).*)?";

/** The lane-only sources (Next path syntax), with the query condition a source needs. */
export const LANE_REWRITES = [
  { source: "/og/:path*" },
  { source: "/llms.txt" },
  { source: "/sign-in/:rest(.*\\.[A-Za-z0-9]+)" },
  { source: "/sign-up/:rest(.*\\.[A-Za-z0-9]+)" },
  { source: "/_next/image", query: { key: "url", value: OG_IMAGE_URL } },
];
export const LANE_REWRITE_SOURCES = LANE_REWRITES.map((r) => r.source);

const escapeHost = (h) => h.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
/** A case-insensitive pattern for a host (header values keep the client's case; Next lower-cases only `Host`). */
const anyCase = (pattern) => pattern.replace(/[a-z]/g, (c) => `[${c}${c.toUpperCase()}]`);

/**
 * The host patterns of the lane for this build (regex strings, as Next's `has: [{ type: "host" }]` takes them: the
 * hostname without its port, lower-cased), each allowing the FQDN's trailing dot. `null` means every host: a preview
 * deployment of the production project (VERCEL_ENV=preview, APP_ENV production at build time) is the lane itself, so
 * it fails closed for any host (verify-1 security F3, re-run finding 1), like lib/launch/prelaunch-gate.ts.
 * @param {Record<string, string | undefined>} env
 * @returns {string[] | null}
 */
export function laneHostPatterns(env) {
  const appEnv = env.NEXT_PUBLIC_APP_ENV ?? env.APP_ENV;
  if (env.VERCEL_ENV === "preview" && appEnv === "production") return null;
  const host = (env.PRELAUNCH_HOST ?? "").trim().toLowerCase().replace(/:\d+$/, "").replace(/\.+$/, "") || PRELAUNCH_HOST_DEFAULT;
  return [`${escapeHost(host)}\\.*`];
}

/**
 * The `has` conditions that put a request on the lane: its `Host`, or ANY entry of `X-Forwarded-Host` (what the gate
 * reads: lib/launch/prelaunch-gate.ts requestHostsOf), so a forged header can add the rewrite, never remove it.
 * @param {string} hostPattern
 */
function laneConditions(hostPattern) {
  const entry = `\\s*${anyCase(hostPattern)}(?::\\d+)?\\s*`;
  return [
    [{ type: "host", value: hostPattern }],
    [{ type: "header", key: "x-forwarded-host", value: `(?:.*,)?${entry}(?:,.*)?` }],
  ];
}

/**
 * @param {Record<string, string | undefined>} env
 * @returns {{ beforeFiles: import("next/dist/lib/load-custom-routes").Rewrite[]; afterFiles: import("next/dist/lib/load-custom-routes").Rewrite[]; fallback: import("next/dist/lib/load-custom-routes").Rewrite[] }}
 */
export function rewrites(env) {
  if (env.NEXT_PUBLIC_LAUNCH_EDGE !== "on") return { beforeFiles: [], afterFiles: [], fallback: [] };
  const patterns = laneHostPatterns(env);
  const conditions = patterns === null ? [[]] : patterns.flatMap(laneConditions);
  const beforeFiles = conditions.flatMap((cond) =>
    LANE_REWRITES.map(({ source, query }) => {
      const has = [...cond, ...(query ? [{ type: "query", key: query.key, value: query.value }] : [])];
      return { source, destination: LANE_NOT_FOUND, ...(has.length ? { has } : {}) };
    }),
  );
  return { beforeFiles, afterFiles: [], fallback: [] };
}

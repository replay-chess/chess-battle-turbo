// Phase 11 (WP-D request, INTEGRATE-3; phase-11 plan §1 owner test step 4, §12.3 errors.spec "/nope signed out:
// status 404"): the URL patterns of every page and route the app router serves, read from `app/` at build time.
//
// With NEXT_PUBLIC_PUBLIC_V3=on, `p11Webpack` hands the list to the route classifier (lib/auth/route-classes/index.ts)
// as the compile-time constant `process.env.P11_KNOWN_PAGES`. A page path that no phase list names and that matches no
// pattern here is not a page of this app: it is classed `public_static`, so middleware lets it through without Clerk
// and Next answers the prerendered root 404 (status 404) instead of sending a signed-out visitor to sign-in. A path
// that matches a pattern but no list keeps today's fail-closed default (`signed_in`).
//
// Patterns use the classifier's syntax (lib/auth/route-classes/index.ts compilePattern): "/x" exact, "/x(.*)" = /x and
// below, "/x/(.*)" = below /x only. Route groups "(g)" are dropped; private folders "_x", parallel slots "@x" and
// intercepting folders "(.)x" are skipped. The first dynamic segment ends a pattern: "/a/[id]/b" → "/a/(.*)",
// "/a/[...x]" → "/a/(.*)", "/a/[[...x]]" → "/a(.*)". That over-matches (an unknown "/a/1/zzz" counts as known), which
// only keeps today's behaviour for it; it never makes a real page unknown.
import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROUTE_FILE = /^(page|route)\.(tsx?|jsx?|mdx?)$/;
/** Metadata files that serve a URL of their own (sitemap.xml, robots.txt, manifest, generated images). */
const METADATA_FILE = /^(sitemap|robots|manifest|opengraph-image|twitter-image|icon|apple-icon)(\d*)\.(tsx?|jsx?|xml|txt|json|webmanifest|png|jpe?g|gif|svg|ico)$/;
const METADATA_URL = { sitemap: "sitemap.xml", robots: "robots.txt", manifest: "manifest.webmanifest" };

/**
 * The pattern for one route folder (its segments relative to app/, groups not yet removed).
 * @param {string[]} segments
 * @param {string | null} [leaf] a metadata URL name appended after the segments
 * @returns {string | null} null for a folder that serves no URL (private, slot, intercepting)
 */
export function patternOfSegments(segments, leaf = null) {
  const out = [];
  for (const s of segments) {
    if (!s) continue;
    if (s.startsWith("_") || s.startsWith("@") || s.startsWith("(.")) return null;
    if (/^\(.*\)$/.test(s)) continue;
    if (s.startsWith("[[...")) return out.length ? `/${out.join("/")}(.*)` : "/(.*)";
    if (s.startsWith("[")) return out.length ? `/${out.join("/")}/(.*)` : "/(.*)";
    out.push(s);
  }
  if (leaf) out.push(leaf);
  return `/${out.join("/")}`;
}

/**
 * Every URL pattern served by the app directory, sorted and unique.
 * @param {string} appDir absolute path of apps/web/app
 * @returns {string[]}
 */
export function knownPagePatterns(appDir) {
  const found = new Set();
  /** @param {string} dir @param {string[]} segments */
  const walk = (dir, segments) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (entry.name === "node_modules") continue;
        walk(path.join(dir, entry.name), [...segments, entry.name]);
        continue;
      }
      if (/\.test\.[tj]sx?$/.test(entry.name)) continue;
      if (ROUTE_FILE.test(entry.name)) {
        const p = patternOfSegments(segments);
        if (p) found.add(p);
        continue;
      }
      const meta = METADATA_FILE.exec(entry.name);
      if (meta) {
        const base = /** @type {keyof typeof METADATA_URL | string} */ (meta[1]);
        const leaf = base in METADATA_URL ? METADATA_URL[/** @type {keyof typeof METADATA_URL} */ (base)] : null;
        // Generated images ("/x/opengraph-image", "/x/icon/<id>"): the name and everything below it.
        const p = patternOfSegments(segments, leaf ?? `${base}(.*)`);
        if (p) found.add(p);
      }
    }
  };
  walk(appDir, []);
  return [...found].sort();
}

/** apps/web/app, from this file's location (config/build/). */
export const APP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../app");

/** Name of the compile-time constant the classifier reads (DefinePlugin key `process.env.<name>`). */
export const KNOWN_PAGES_ENV = "P11_KNOWN_PAGES";

/** Allows tests to read the same list the build defines. */
export function knownPagesJson(appDir = APP_DIR) {
  return JSON.stringify(knownPagePatterns(appDir));
}

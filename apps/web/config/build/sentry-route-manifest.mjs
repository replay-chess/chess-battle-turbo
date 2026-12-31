// Sentry's client route manifest (`routeManifestInjection`) ships twice in the JS every route downloads. The client
// reads it in one place only (@sentry/nextjs client/routing/parameterization.js `findMatchingRoutes`): a path listed
// as static is "no parameterisation", otherwise the first dynamic pattern that matches names the transaction, and no
// match is also "no parameterisation". So a static route that no kept dynamic pattern matches names its transaction
// the same way whether it is listed or not; only the static routes a dynamic pattern would otherwise swallow
// (`/profile/edit` vs `/profile/:referenceId`) must stay. Leaving the others out takes ≈ 0.75 kB gz off every
// route's First Load JS with identical transaction names (phase-10 INTEGRATE-4: /maintenance was 0.2 kB over).
//
// /dev/** (404 in production, test hooks) and /legacy/** (P8's rewrite target, never in the address bar) can never name
// a transaction and are always left out, as before.
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const NEVER_NAMED = [/^\/dev(\/|$)/, /^\/legacy(\/|$)/];

const OPTIONAL_PREFIX = "/SENTRY_OPTIONAL_PREFIX";

/**
 * The manifest Sentry itself builds for this app directory (same function withSentryConfig calls), or null when the
 * installed @sentry/nextjs no longer has it (the exclusion then falls back to NEVER_NAMED only: bigger, never wrong).
 * @param {string} appDir
 * @returns {{ staticRoutes: { path: string }[], dynamicRoutes: { path: string, regex?: string, hasOptionalPrefix?: boolean }[] } | null}
 */
export function loadSentryRouteManifest(appDir) {
  try {
    const require = createRequire(import.meta.url);
    const pkgDir = path.dirname(require.resolve("@sentry/nextjs/package.json"));
    const mod = require(path.join(pkgDir, "build/cjs/config/manifest/createRouteManifest.js"));
    if (typeof mod.createRouteManifest !== "function") return null;
    return mod.createRouteManifest({ appDirPath: appDir });
  } catch {
    return null;
  }
}

/**
 * The `routeManifestInjection.exclude` function: NEVER_NAMED, plus every static route that no kept dynamic pattern
 * matches (directly or through Sentry's optional-prefix form). Dynamic routes are never left out by the second rule.
 * @param {ReturnType<typeof loadSentryRouteManifest>} manifest
 * @returns {(route: string) => boolean}
 */
export function sentryRouteExclude(manifest) {
  const never = (/** @type {string} */ route) => NEVER_NAMED.some((re) => re.test(route));
  if (!manifest) {
    console.warn("[next.config] Sentry route manifest unavailable: excluding only /dev and /legacy from it");
    return never;
  }
  const dynamic = manifest.dynamicRoutes
    .filter((r) => !never(r.path) && typeof r.regex === "string")
    .map((r) => ({ re: new RegExp(/** @type {string} */ (r.regex)), optionalPrefix: r.hasOptionalPrefix === true }));
  const isDynamic = new Set(manifest.dynamicRoutes.map((r) => r.path));
  const shadowed = (/** @type {string} */ route) =>
    dynamic.some(
      ({ re, optionalPrefix }) =>
        re.test(route) || (optionalPrefix && re.test(route === "/" ? OPTIONAL_PREFIX : `${OPTIONAL_PREFIX}${route}`)),
    );
  return (route) => never(route) || (!isDynamic.has(route) && !shadowed(route));
}

/** The exclusion for this app (apps/web/app). */
export function appRouteManifestExclude() {
  const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../app");
  return sentryRouteExclude(loadSentryRouteManifest(appDir));
}

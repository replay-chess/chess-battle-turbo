// One enforced client chunk for the marketing nav's auth hint (p12-merge, decisions D-P12-35).
//
// After Phase 12 was merged onto dev, webpack stopped emitting the shared chunk the hint's modules used to land in
// (the Learn pages and the tournament pages share them; their set fell under splitChunks' minSize once the route
// graph changed) and copied them into every page chunk that uses them instead (17 route files). The tournament pages
// paid for them again (`/t/[slug]/results` route JS 19.1 → 25.3 kB, `/tournaments` 24.9 → 28.0 kB;
// scripts/check-bundle-budgets.mjs). One enforced chunk, as P11's `p11-data-layer` group does for the API client
// (config/build/p11.mjs): loaded by the routes that render the hint, cached across them. Client compilations only.

/** The marketing nav's signed-in hint: the hint component, the visitor hook and the client-hint reader. */
export const AUTH_HINT_MODULE =
  /[\\/]apps[\\/]web[\\/](?:components[\\/]learn[\\/](?:LearnAuthHint\.tsx|useVisitor\.ts)|lib[\\/]auth[\\/]client-hint\.ts)$/;

/**
 * The marketing nav's account menu (fix round 16: sign-out for signed-in non-members), rendered by the hint above and
 * the checkout top nav. Under minSize like the hint, webpack copied it into 22 page chunks (ci-resume 2026-12-24: 1.2 kB
 * gzip of /tournaments' route JS). Its own enforced chunk, not the hint's, so the checkout nav does not load the hint.
 */
export const ACCOUNT_MENU_MODULE = /[\\/]apps[\\/]web[\\/]components[\\/]marketing[\\/]AccountMenu\.tsx$/;

/**
 * The API request policy (ci-resume 2026-12-24): the retry/timeout policy, the legacy envelope reader, the billing
 * client and the contract's error codes, which the (app) layout and ~130 pages load. Their shared set sits at
 * splitChunks' minSize, so whether webpack shares one file or copies them into the (app) layout flips between builds of
 * the same commit: a fresh clone copied them, the provider layouts stopped sharing the file, and every route's budget
 * was charged 2.1 kB more (onboarding steps over 140 kB). One enforced chunk makes the grouping deterministic.
 */
export const API_POLICY_MODULE =
  /[\\/](?:apps[\\/]web[\\/]lib[\\/](?:api[\\/](?:request-policy|legacy)|billing[\\/]client)\.ts|packages[\\/]contracts[\\/]src[\\/]http[\\/]codes\.ts)$/;

/**
 * Adds the enforced `auth-hint`, `account-menu` and `api-policy` cache groups to a client compilation's splitChunks
 * (no-op for server and edge).
 */
export function sharedChunksWebpack(config, { isServer }) {
  if (isServer) return config;
  const splitChunks = config.optimization?.splitChunks;
  if (!splitChunks || typeof splitChunks !== "object") return config;
  splitChunks.cacheGroups = {
    ...splitChunks.cacheGroups,
    authHint: { name: "auth-hint", chunks: "all", enforce: true, priority: 20, test: AUTH_HINT_MODULE },
    accountMenu: { name: "account-menu", chunks: "all", enforce: true, priority: 20, test: ACCOUNT_MENU_MODULE },
    apiPolicy: { name: "api-policy", chunks: "all", enforce: true, priority: 20, test: API_POLICY_MODULE },
  };
  return config;
}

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

/** Adds the enforced `auth-hint` cache group to a client compilation's splitChunks (no-op for server and edge). */
export function sharedChunksWebpack(config, { isServer }) {
  if (isServer) return config;
  const splitChunks = config.optimization?.splitChunks;
  if (!splitChunks || typeof splitChunks !== "object") return config;
  splitChunks.cacheGroups = {
    ...splitChunks.cacheGroups,
    authHint: { name: "auth-hint", chunks: "all", enforce: true, priority: 20, test: AUTH_HINT_MODULE },
  };
  return config;
}

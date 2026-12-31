/* global process */
// Phase 11 build seams for next.config.js (phase-11 plan §7.4 step 8; interface check R0.1, R0.3). Owner WP0-SHELL.
//
// - `p11SwitchesOf(env)`: the three deploy switches, same rule as lib/p11/switches.ts (next.config.js cannot import
//   TypeScript; lib/p11/switches.test.ts checks the two agree). A switch is on only for the exact value "on".
// - `p11Webpack(config, options, env)`: the variant points (R0.3), the build's switch marker and (PUBLIC_V3 server/edge
//   compilations) the app's page patterns for the route classifier (`process.env.P11_KNOWN_PAGES`, known-pages.mjs).
// - `p11Headers(env)`: `X-Robots-Tag: noindex` on the auth and system pages. An RSC page cannot set response headers
//   (api-perf AP-14), so they come from next.config.js `headers()`. Non-production builds already say noindex on every
//   path (middleware + next.config.js NOINDEX); these rules make the auth/system pages noindex in production too.
//   Only with NEXT_PUBLIC_PUBLIC_V3=on: off, the response headers are exactly today's.

import { KNOWN_PAGES_ENV, knownPagesJson } from "./known-pages.mjs";

export const SWITCH_ON = "on";

/**
 * @param {Record<string, string | undefined>} env
 * @returns {{ publicV3: boolean, consentBar: boolean, pwaV3: boolean }}
 */
export function p11SwitchesOf(env = process.env) {
  return {
    publicV3: env.NEXT_PUBLIC_PUBLIC_V3 === SWITCH_ON,
    consentBar: env.NEXT_PUBLIC_CONSENT_BAR === SWITCH_ON,
    pwaV3: env.NEXT_PUBLIC_PWA_V3 === SWITCH_ON,
  };
}

/** Auth and system pages that are never indexed (§7.4 step 8). `:path*` also matches the bare path. */
export const NOINDEX_PATHS = [
  "/sign-in/:path*",
  "/sign-up/:path*",
  "/reset-password",
  "/sso-callback",
  "/offline",
  "/maintenance",
  "/too-many-requests",
  "/dev/:path*",
];

/** Same value as lib/auth/route-classes/rules.ts ROBOTS_VALUE. */
export const NOINDEX_VALUE = "noindex, nofollow";

/**
 * Header rules appended to next.config.js `headers()`.
 * @param {Record<string, string | undefined>} env
 */
export function p11Headers(env = process.env) {
  if (!p11SwitchesOf(env).publicV3) return [];
  return [
    ...NOINDEX_PATHS.map((source) => ({ source, headers: [{ key: "X-Robots-Tag", value: NOINDEX_VALUE }] })),
    // S6 (FIX-1, verify-1 plan m3): a tag filter of the static blog index is `noindex, follow`. The page is static, so
    // its <meta> cannot see the query; the header can.
    { source: "/blog", has: [{ type: "query", key: "tag" }], headers: [{ key: "X-Robots-Tag", value: "noindex, follow" }] },
  ];
}

/**
 * Variant points (interface check R0.3). A module named `<name>.<tag>-off.tsx` is the OFF variant and the one the code
 * imports (so TypeScript checks it); `<name>.<tag>-on.tsx` beside it is the ON variant. A build with the tag's switch on
 * resolves every `*.<tag>-off` import to its `*.<tag>-on` sibling, so each build compiles exactly one variant and the
 * other's client modules (Clerk, TanStack Query, the legacy Navbar, the consent and PWA prompts) never reach its
 * chunks. Tags: `p11` = NEXT_PUBLIC_PUBLIC_V3, `pwa` = NEXT_PUBLIC_PWA_V3, `consent` = NEXT_PUBLIC_CONSENT_BAR.
 * lib/p11/variants.check.ts keeps the exports of each pair identical; lib/p11/switches.test.ts checks every pair exists.
 */
export const VARIANT_TAGS = /** @type {const} */ ({ p11: "publicV3", pwa: "pwaV3", consent: "consentBar" });

/** Matches an OFF variant request of any tag; group 1 = the tag, group 2 = an explicit extension. */
export const VARIANT_OFF_REQUEST = /\.(p11|pwa|consent)-off(\.tsx)?$/;

/** The ON sibling of an OFF variant request ("./x.p11-off" → "./x.p11-on"; an explicit .tsx is kept). */
export function onVariantRequest(request) {
  return request.replace(VARIANT_OFF_REQUEST, (_m, tag, ext) => `.${tag}-on${ext ?? ""}`);
}

/** The client data layer's core modules (lib/api), grouped into one chunk on ON builds (`p11Webpack`). */
export const DATA_LAYER_MODULE =
  /[\\/]apps[\\/]web[\\/]lib[\\/]api[\\/](?:keys[\\/][^\\/]+|(?:api-error|client|endpoints|errors|schema|request-id|idempotency|etag|paged|now)\.ts$)/;

/** The file an ON build writes beside the Node server chunks, `<distDir>/server/chunks/` (scripts/check-bundle-budgets.mjs). */
export const SWITCH_MARKER_FILE = "p11-switches.json";

/**
 * next.config.js `webpack()` hook: for every switch that is on, swaps its variant points to their ON files (client,
 * server and edge compilations alike) and writes `server/chunks/p11-switches.json` (the switch values; the budget script
 * applies the P11 rows to NEXT_PUBLIC_PUBLIC_V3=on builds only). All three off: the config is returned untouched.
 * @param {any} config the webpack config Next passes
 * @param {{ webpack: any, isServer?: boolean, nextRuntime?: string }} options the hook's options (Next's webpack)
 * @param {Record<string, string | undefined>} env
 */
export function p11Webpack(config, { webpack, isServer, nextRuntime }, env = process.env) {
  const switches = p11SwitchesOf(env);
  const onTags = Object.entries(VARIANT_TAGS)
    .filter(([, key]) => switches[key])
    .map(([tag]) => tag);
  if (onTags.length === 0) return config;
  config.plugins.push(
    new webpack.NormalModuleReplacementPlugin(VARIANT_OFF_REQUEST, (resource) => {
      if (typeof resource.request !== "string") return;
      const tag = VARIANT_OFF_REQUEST.exec(resource.request)?.[1];
      if (tag && onTags.includes(tag)) resource.request = onVariantRequest(resource.request);
    }),
  );
  if (!isServer && switches.publicV3) {
    // The provider split moves the client data layer (the API client, the endpoint table, the error router, the query
    // keys) from the root layout to AppProviders. Without this group webpack copies those modules into every page
    // chunk that also uses them (their shared set is under splitChunks' minSize), so each app page paid for them again
    // (+2–5 kB measured on the P4 onboarding steps). One enforced chunk, loaded by the provider layouts and reused by
    // the pages, as the root layout's chunk was before the split.
    const splitChunks = config.optimization?.splitChunks;
    if (splitChunks && typeof splitChunks === "object") {
      splitChunks.cacheGroups = {
        ...splitChunks.cacheGroups,
        p11DataLayer: {
          name: "p11-data-layer",
          chunks: "all",
          enforce: true,
          priority: 20,
          test: DATA_LAYER_MODULE,
        },
      };
    }
  }
  if (isServer && switches.publicV3) {
    // Unknown URLs (WP-D request, INTEGRATE-3): the route classifier (lib/auth/route-classes/index.ts) gets the app's
    // page patterns so a signed-out `/nope` reaches the root 404 instead of sign-in. Server and edge (middleware)
    // compilations only: client bundles keep the old fallback and stay a few kB lighter. Re-read on every compilation, so
    // `next dev` picks up a new page without a restart.
    config.plugins.push(
      new webpack.DefinePlugin({
        [`process.env.${KNOWN_PAGES_ENV}`]: webpack.DefinePlugin.runtimeValue(
          () => JSON.stringify(knownPagesJson()),
          true,
        ),
      }),
    );
  }
  if (isServer && nextRuntime === "nodejs") {
    config.plugins.push({
      apply(compiler) {
        compiler.hooks.thisCompilation.tap("P11SwitchMarker", (compilation) => {
          compilation.hooks.processAssets.tap(
            { name: "P11SwitchMarker", stage: webpack.Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL },
            () => compilation.emitAsset(SWITCH_MARKER_FILE, new webpack.sources.RawSource(`${JSON.stringify(switches)}\n`)),
          );
        });
      },
    });
  }
  return config;
}

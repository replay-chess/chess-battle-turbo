/* global process */
import withPWAInit from "@ducanh2912/next-pwa";
import createMDX from "@next/mdx";
import prismaWorkaround from "@prisma/nextjs-monorepo-workaround-plugin";
import { withSentryConfig } from "@sentry/nextjs";
import { withBotId } from "botid/next/config";
import remarkGfm from "remark-gfm";
import { p11Headers, p11Webpack } from "./config/build/p11.mjs";
import { sharedChunksWebpack } from "./config/build/shared-chunks.mjs";
import { appRouteManifestExclude } from "./config/build/sentry-route-manifest.mjs";
import { cspHeaders } from "./config/build/csp.mjs";
import { launchVariantOfBuild } from "./config/build/launch-variant.mjs";
import { pwaHeaders, pwaOptions } from "./config/pwa/p11.mjs";
import { allRedirects, mediaUrlOf } from "./config/redirects/index.mjs";
import { allRewrites } from "./config/rewrites/index.mjs";

// Deployed builds must say which environment they are (phase-01 plan 7.9, 10.7.1): flags, test hooks, the
// noindex header and the telemetry tag all read NEXT_PUBLIC_APP_ENV, and unset fails closed at runtime. On
// Vercel an unset or unknown value fails the build instead. Dev branch only; not cherry-picked to main.
const APP_ENVS = ["dev", "test", "production"];
if (process.env.VERCEL === "1" && !APP_ENVS.includes(process.env.NEXT_PUBLIC_APP_ENV ?? "")) {
  throw new Error(
    `NEXT_PUBLIC_APP_ENV must be one of ${APP_ENVS.join(", ")} on Vercel builds (got ${
      process.env.NEXT_PUBLIC_APP_ENV ? JSON.stringify(process.env.NEXT_PUBLIC_APP_ENV) : "unset"
    }). Set it in the project's environment variables.`,
  );
}

// Same rule as lib/auth/route-classes/rules.ts noindexFor(): every build except production is noindex.
const NOINDEX = process.env.NEXT_PUBLIC_APP_ENV?.trim()
  ? process.env.NEXT_PUBLIC_APP_ENV.trim() !== "production"
  : process.env.VERCEL_ENV !== "production";

const withMDX = createMDX({
  extension: /\.mdx?$/,
  options: {
    remarkPlugins: [remarkGfm],
  },
});

// The service worker (phase-01 plan 9.3 H8; optimization plan 4.8; P11 D11 owns the offline shell): its options
// and headers live in config/pwa/p11.mjs (owner WP-E, behind NEXT_PUBLIC_PWA_V3; off = today's config unchanged).
const withPWA = withPWAInit(pwaOptions(process.env));

// Base URL of the R2 media bucket (see lib/media.ts). Its host is allowed for
// next/image; the public/ media redirects live in config/redirects/p00-legacy.mjs.
const MEDIA_URL = mediaUrlOf(process.env);
const MEDIA_HOST = (() => {
  try {
    return MEDIA_URL ? new URL(MEDIA_URL).hostname : null;
  } catch {
    return null;
  }
})();

// Remote image hosts for next/image. The launch CSP's img-src allows exactly these (config/build/csp.mjs), so removing a
// host here removes it there too (P13 verify-1 re-run N3: preflight P19 reads this list for images.chesscomfiles.com).
// The Chess.com avatar host is not listed: nothing renders provider avatars (lib/accounts/avatars.ts
// PROVIDER_AVATARS_ENABLED is off until the owner's Chess.com terms review, OD-2), so preflight P19 passes.
const REMOTE_IMAGE_PATTERNS = [
  { protocol: "https", hostname: "img.clerk.com" },
  { protocol: "https", hostname: "images.clerk.dev" },
  ...(MEDIA_HOST ? [{ protocol: "https", hostname: MEDIA_HOST }] : []),
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  pageExtensions: ["js", "jsx", "md", "mdx", "ts", "tsx"],
  // The devices build uses .next-devices so it never fights `next dev` (SPEC 5.2).
  distDir: process.env.NEXT_DIST_DIR || ".next",
  // Vercel's build container ran out of memory in the "Linting and checking validity of types" step once Phases 6-11
  // were merged (deployment of 2522056, 2026-12-01). Lint runs in CI (ci.yml verify) and locally, so the Vercel build
  // skips it. After Phase 10 was merged the type-check step ran out of memory the same way (deployment of 15357cb,
  // 2026-12-03), so the Vercel build skips that too: `pnpm --filter web check-types` runs in CI and before every push.
  eslint: { ignoreDuringBuilds: process.env.VERCEL === "1" },
  typescript: { ignoreBuildErrors: process.env.VERCEL === "1" },
  // Bundle attribution (scripts/bundle-breakdown.mjs): browser source maps only when asked for, never in CI/prod builds.
  productionBrowserSourceMaps: process.env.NEXT_BUNDLE_SOURCEMAPS === "1",
  devIndicators: process.env.NEXT_PUBLIC_DEV_WIDGETS === "0" ? false : undefined,
  // Workspace packages ship TypeScript source (phase-01 plan 7.3, 10.1; phase-02 plan 6.9).
  transpilePackages: ["@repo/contracts", "@repo/analytics", "@repo/db", "@repo/game-core", "@repo/chess-analysis", "@repo/chess-import", "@repo/chess-training", "@repo/domain"],
  // The Prisma client is generated into packages/db/generated/prisma (phase-02 plan 6.9). File tracing follows the
  // client's own path.join(__dirname, ...) annotations, but this keeps the query engines (darwin locally,
  // rhel-openssl on Vercel, linux-musl in Docker) and schema.prisma in every server bundle even if a bundler
  // change hides them (risk R-02).
  outputFileTracingIncludes: {
    "/**": ["../../packages/db/generated/prisma/*.node", "../../packages/db/generated/prisma/schema.prisma"],
  },
  // The client is bundled into the server chunks, where Prisma looks for schema.prisma and the engine next to the
  // chunk (__dirname) or under the runtime cwd; neither is packages/db on Vercel (/var/task). Prisma's monorepo
  // plugin copies both next to every chunk that holds the client (https://pris.ly/d/engine-not-found-nextjs).
  webpack(config, { isServer, nextRuntime, webpack }) {
    // NEXT_WEBPACK_CACHE=off (the GitHub workflows that build: ci, nightly, e2e-tests, release-prod): no persistent
    // webpack cache. The runners never restore or keep .next/cache, so it only cost memory and time, and on Node 22
    // writing it ran `next build` out of heap (ci-resume 2026-12-24, reproduced on a clean clone; Node 26 and a build
    // without the cache pass). Vercel and local builds keep their cache.
    if (process.env.NEXT_WEBPACK_CACHE === "off") config.cache = false;
    if (isServer) config.plugins.push(new prismaWorkaround.PrismaPlugin());
    // Phase 11 variant points (config/build/p11.mjs; interface check R0.3): NEXT_PUBLIC_PUBLIC_V3=on compiles every
    // `*.p11-on.tsx` in place of its `*.p11-off.tsx` sibling. Off: nothing changes.
    // One enforced client chunk for the marketing auth hint: config/build/shared-chunks.mjs (D-P12-35).
    sharedChunksWebpack(config, { isServer });
    return p11Webpack(config, { webpack, isServer, nextRuntime }, process.env);
  },
  experimental: {
    reactCompiler: true,
    // The Vercel build container (8 GB) ran out of memory in the compile step after the round-2 fixes (deployment of
    // b7bea71, 2026-12-04), as it had in lint and type-check before. Next's webpack memory optimisations trade a little
    // compile time for a lower peak; the output is the same, so only the Vercel build opts in.
    ...(process.env.VERCEL === "1" && { webpackMemoryOptimizations: true }),
    // With source maps on (SENTRY_AUTH_TOKEN set), five Vercel builds were killed for memory on 2026-12-25: without a
    // build worker the server, edge and client compiles run one after another in a single process and their memory
    // adds up. Next turns the worker off whenever a custom `webpack` function exists (this file has one), so it is
    // turned back on here: each compile then runs in its own process and gives its memory back when it ends. Same
    // output; only the Vercel build opts in.
    ...(process.env.VERCEL === "1" && { webpackBuildWorker: true }),
  },
  // PostHog is proxied through /ingest so ad blockers don't drop events
  // (https://posthog.com/docs/advanced/proxy/nextjs)
  skipTrailingSlashRedirect: true,
  // P13: the launch variant of this build (launch/variant.json, or RC_LAUNCH_VARIANT), inlined for the production
  // rollout and the variant's legacy tombstones (config/build/launch-variant.mjs).
  // fix-r23: the paywall switch for client code (lib/auth/member-access.ts BUILD_PAYWALL_ON), under its own name so
  // server reads of BILLING_PAYWALL stay runtime reads.
  env: {
    RC_LAUNCH_VARIANT: launchVariantOfBuild(process.env),
    RC_BUILD_BILLING_PAYWALL: process.env.BILLING_PAYWALL?.trim().toLowerCase() === "off" ? "off" : "on",
  },
  // One file per phase in config/rewrites/ (the PostHog proxy, unchanged, and P8's LEARN_PUBLIC_V3 switch).
  async rewrites() {
    return allRewrites(process.env);
  },
  // Allow-list only (phase-01 plan 9.3 H12): "**" made /_next/image an open
  // proxy against the image quota. Avatars and legend portraits come from
  // hosts we don't control, so those call sites render `unoptimized`.
  images: {
    remotePatterns: REMOTE_IMAGE_PATTERNS,
  },
  // One file per phase in config/redirects/ (registries as directories, plan 13.3 1B·J).
  async redirects() {
    return allRedirects(process.env);
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: [
          {
            key: "X-Frame-Options",
            value: "DENY",
          },
          {
            key: "X-Content-Type-Options",
            value: "nosniff",
          },
          {
            key: "Referrer-Policy",
            value: "strict-origin-when-cross-origin",
          },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=()",
          },
          {
            key: "Strict-Transport-Security",
            value: "max-age=63072000; includeSubDomains; preload",
          },
        ],
      },
      // Images — cache 1 month
      {
        source: "/:path*.(ico|jpg|jpeg|png|gif|svg|webp)",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=2592000, stale-while-revalidate=86400",
          },
        ],
      },
      // Fonts — cache 1 month
      {
        source: "/:path*.(woff|woff2|ttf|otf|eot)",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=2592000, stale-while-revalidate=86400",
          },
        ],
      },
      // Videos/media — cache 1 month
      {
        source: "/:path*.(mp4|webm)",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=2592000, stale-while-revalidate=86400",
          },
        ],
      },
      // Workers, the hashed engine folders, the service worker and the manifest (config/pwa/p11.mjs, WP-E).
      ...pwaHeaders(process.env),
      // Public review shares (phase-03 plan §4.4, §11.3, AP-14): opt-in links, never indexed on any environment. The
      // page also sets `robots` metadata; the header covers the image route and any crawler that skips the HTML.
      // `Referrer-Policy: no-referrer`: the code is a bearer capability, so a link followed from the page (Pricing,
      // the trial) or an asset it loads never carries it to the next site or into its analytics (FIX-2).
      {
        source: "/r/:path*",
        headers: [
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
          { key: "Referrer-Policy", value: "no-referrer" },
        ],
      },
      // The legacy Learn pages kept for one release behind the LEARN_PUBLIC_V3 switch (P8 plan §13.4, interface-check
      // §4.1): their own /legacy/* URLs are never indexed. The old URLs they answer through the switch's rewrite
      // (/legends, /openings, …) keep today's headers: header rules match the URL the browser asked for.
      { source: "/legacy/:path*", headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }] },
      // Challenge links and shared positions (phase-09 plan §7.6, §11.3): bearer links, never indexed on any environment.
      // The pages also set `robots: { index: false }`; the header covers crawlers that skip the HTML. Their OG images
      // stay indexable on purpose (link previews are the growth loop). `Referrer-Policy: no-referrer` as on `/r/`: a link
      // followed from these pages never carries the code to the next site or into its analytics (verify-1 security F1).
      {
        source: "/join/:code",
        headers: [
          { key: "X-Robots-Tag", value: "noindex" },
          { key: "Referrer-Policy", value: "no-referrer" },
        ],
      },
      {
        source: "/s/:code",
        headers: [
          { key: "X-Robots-Tag", value: "noindex" },
          { key: "Referrer-Policy", value: "no-referrer" },
        ],
      },
      { source: "/play/friend/:code", headers: [{ key: "Referrer-Policy", value: "no-referrer" }] },
      // P12 (verify-1-cycle-2 security 1): a tournament invite code admits anyone to an invite-only arena. The short link
      // and the join page (`?c=<code>`) never pass it on in a Referer header.
      { source: "/join-tournament/:code", headers: [{ key: "Referrer-Policy", value: "no-referrer" }] },
      { source: "/t/:slug/join", headers: [{ key: "Referrer-Policy", value: "no-referrer" }] },
      // P10 (verify-1 security F3): the one-click unsubscribe page carries its bearer token in `?t=`; nothing it links to
      // or loads may learn it.
      {
        source: "/email/unsubscribe",
        headers: [
          { key: "X-Robots-Tag", value: "noindex" },
          { key: "Referrer-Policy", value: "no-referrer" },
        ],
      },
      // Non-production builds are never indexed (P1-17, SEC-3). The middleware sets this header on everything it
      // handles; these are the API routes its matcher skips (they never run Clerk), so they get it here instead,
      // with the same value as lib/auth/route-classes/rules.ts ROBOTS_VALUE.
      ...(NOINDEX
        ? ["/api/health", "/api/health/:path*", "/api/openings", "/api/webhook/:path*", "/api/cron/:path*"].map(
            (source) => ({ source, headers: [{ key: "X-Robots-Tag", value: "noindex, nofollow" }] }),
          )
        : []),
      // Phase 11 (§7.4 step 8): auth and system pages are noindex in every environment (NEXT_PUBLIC_PUBLIC_V3 only).
      ...p11Headers(process.env),
      // Phase 13 (plan §7.10, decision P13-D31): the CSP, report-only until CSP_ENFORCE=on; launch-edge builds only.
      ...cspHeaders(process.env, { imageHosts: REMOTE_IMAGE_PATTERNS.map((p) => p.hostname) }),
    ];
  },
};

// Phase 11 (WP-B, plan §7.8 BotID): the BotID proxy rewrites for the contact form's client challenge
// (instrumentation-client.ts initBotId, app/api/contact checkBotId). NEXT_PUBLIC_PUBLIC_V3 builds only: with the
// switch off the config is today's.
const withBot = process.env.NEXT_PUBLIC_PUBLIC_V3 === "on" ? withBotId : (/** @type {any} */ c) => c;

export default withSentryConfig(withBot(withMDX(withPWA(nextConfig))), {
  org: "replay-chess-uf",
  project: "replay-chess-web",
  // No `release` here and no release value in `env` above: three Vercel builds that carried them ran out of memory.
  // The three Sentry.init calls build `web@<build id>` from NEXT_PUBLIC_BUILD_ID themselves, and uploaded source maps
  // match by debug id, which needs no release.
  silent: !process.env.CI,
  widenClientFileUpload: true,
  tunnelRoute: "/monitoring",
  automaticVercelMonitors: true,
  // Sentry injects its route manifest (every app route, for parameterised transaction names) twice into the JS every
  // route downloads. /dev/** is 404 in production (lib/test-hooks/registry.ts, prod-guard.spec.ts) and /legacy/** (P8's
  // LEARN_PUBLIC_V3 switch) is a rewrite target the address bar never shows, so neither can name a transaction (P7 on
  // P6, INTEGRATE-2). Static routes that no dynamic pattern matches name their transaction the same way unlisted
  // (config/build/sentry-route-manifest.mjs), so they are left out too (phase 10): smaller First Load JS everywhere,
  // identical transaction names.
  routeManifestInjection: { exclude: appRouteManifestExclude() },
  // Keep the client maps of an attribution build (NEXT_BUNDLE_SOURCEMAPS=1); every other build keeps Sentry's default.
  ...(process.env.NEXT_BUNDLE_SOURCEMAPS === "1" && { sourcemaps: { deleteSourcemapsAfterUpload: false } }),
  // A Vercel build without SENTRY_AUTH_TOKEN cannot upload source maps ("No auth token provided"), so generating them
  // only costs build memory there (see webpackMemoryOptimizations above). With a token the default stands.
  ...(process.env.VERCEL === "1" && !process.env.SENTRY_AUTH_TOKEN && process.env.NEXT_BUNDLE_SOURCEMAPS !== "1" && { sourcemaps: { disable: true } }),
});

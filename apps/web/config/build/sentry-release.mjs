/* global process */
// The Sentry release of a web build (fix-r24 A). Production deploys are Vercel CLI deploys with no git SHA, so the
// Sentry plugin found no release name: the browser SDK sent events with `release` undefined and uploaded source maps
// matched nothing. The release is now `web@<build id>`, the build id being the one the app already reports
// (lib/api/context.ts serverBuildId, lib/api/client.ts BUILD_ID: NEXT_PUBLIC_BUILD_ID, else the Vercel git SHA), and
// the same name as the production release job's `web@${GITHUB_SHA}` (.github/workflows/release-prod.yml) for git
// deploys. next.config.js gives it to withSentryConfig (`release.name`: injected into every bundle and used for the
// source-map upload) and inlines it as `process.env.RC_SENTRY_RELEASE` for the three Sentry.init calls.

/**
 * The build id, or null when the build has none (a local build): NEXT_PUBLIC_BUILD_ID, then VERCEL_GIT_COMMIT_SHA,
 * then NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA (serverBuildId's order, without its "dev" fallback).
 * @param {Readonly<Record<string, string | undefined>>} env
 * @returns {string | null}
 */
export function webBuildIdOf(env = process.env) {
  for (const raw of [env.NEXT_PUBLIC_BUILD_ID, env.VERCEL_GIT_COMMIT_SHA, env.NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA]) {
    const id = (raw ?? "").trim();
    if (id) return id;
  }
  return null;
}

/**
 * `web@<build id>`, or undefined without a build id (Sentry then sends no release, as before; a local build never
 * creates releases).
 * @param {Readonly<Record<string, string | undefined>>} env
 * @returns {string | undefined}
 */
export function webSentryRelease(env = process.env) {
  const id = webBuildIdOf(env);
  return id ? `web@${id}` : undefined;
}

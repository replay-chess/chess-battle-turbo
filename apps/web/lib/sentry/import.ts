// The Sentry SDK from a dynamic import, whatever loads it. Next's bundler gives a namespace with every export; plain
// Node through tsx (the unit and integration tests, the cron and ops scripts) gets the CommonJS build's namespace, whose
// functions (captureMessage, captureException, addBreadcrumb, withScope …) are only on `default`, because
// cjs-module-lexer cannot see them. A call on the raw namespace then threw TypeError in the middle of the work it was
// only reporting on: provisionUser's relink warning failed the request in the CI integration run (ci-resume
// 2026-12-24). lib/cron/tasks/ops-freshness.ts had the same unwrapping inline.
export type SentrySdk = typeof import("@sentry/nextjs");

/** Unwraps the CommonJS default when the namespace itself does not carry the SDK functions. */
export function sentrySdkOf(mod: SentrySdk): SentrySdk {
  const fallback = (mod as SentrySdk & { default?: SentrySdk }).default;
  return typeof mod.captureMessage === "function" || !fallback ? mod : fallback;
}

/** `await import("@sentry/nextjs")`, usable in bundled and plain-Node code alike. */
export async function importSentry(): Promise<SentrySdk> {
  return sentrySdkOf(await import("@sentry/nextjs"));
}

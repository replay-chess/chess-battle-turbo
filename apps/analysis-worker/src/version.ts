// The worker's version (= package.json "version"; the image tag and the Sentry release are built from it).
export const WORKER_VERSION = "0.1.0";

/**
 * The worker's Sentry release (fix-r24 A): `analysis-worker@<image tag>` when deploy-oci.yml wrote the deployed image's
 * tag as RELEASE_TAG (the git SHA it was built from, the same id as the web build's), else
 * `analysis-worker@<WORKER_VERSION>` as before.
 */
export function workerSentryRelease(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const tag = (env.RELEASE_TAG ?? "").trim();
  return /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/.test(tag) ? `analysis-worker@${tag}` : `analysis-worker@${WORKER_VERSION}`;
}

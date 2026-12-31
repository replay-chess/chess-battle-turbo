// The worker's version (= package.json "version"; the fallback of the Sentry release).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

export const WORKER_VERSION = "0.1.0";

const TAG = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/;

/** The file the image build writes the commit into (Dockerfile `ARG GIT_SHA`), next to package.json. */
export const BUILD_SHA_FILE = "BUILD_GIT_SHA";

/** The commit the image was built from, or "" (a local run, an image built without the build arg). Never throws. */
export function readBuildSha(path: string = resolve(process.cwd(), BUILD_SHA_FILE)): string {
  try {
    return readFileSync(path, "utf8").trim();
  } catch {
    return "";
  }
}

/**
 * The worker's Sentry release: `worker@<git sha>`.
 *
 * fix-r24 A read the deployed image's tag from RELEASE_TAG (deploy-oci.yml writes it into the bundle's .env). The
 * production worker was started without that line, so it still reported the static `analysis-worker@0.1.0` and no
 * issue could be tied to a commit. fix-r27 (audit item 14): the image also carries the commit it was built from (the
 * file BUILD_GIT_SHA, written by the Dockerfile), used when RELEASE_TAG is absent, and the name is `worker@…`.
 * Without either (a local run): `worker@<WORKER_VERSION>`.
 */
export function workerSentryRelease(
  env: Readonly<Record<string, string | undefined>> = process.env,
  buildSha: string = readBuildSha(),
): string {
  for (const value of [env.RELEASE_TAG, buildSha]) {
    const tag = (value ?? "").trim();
    if (TAG.test(tag)) return `worker@${tag}`;
  }
  return `worker@${WORKER_VERSION}`;
}

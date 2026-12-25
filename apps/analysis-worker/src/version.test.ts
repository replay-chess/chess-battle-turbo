// fix-r24 A: the worker's Sentry release follows the deployed image tag (RELEASE_TAG, written by deploy-oci.yml).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { WORKER_VERSION, workerSentryRelease } from "./version";

describe("workerSentryRelease", () => {
  it("the image tag names the release", () => {
    assert.equal(workerSentryRelease({ RELEASE_TAG: "59037b03c0ffee" }), "analysis-worker@59037b03c0ffee");
  });
  it("without a usable tag: the package version, as before", () => {
    for (const RELEASE_TAG of [undefined, "", " ", "bad tag", "sha256:abc"]) {
      assert.equal(workerSentryRelease({ RELEASE_TAG }), `analysis-worker@${WORKER_VERSION}`, String(RELEASE_TAG));
    }
  });
});

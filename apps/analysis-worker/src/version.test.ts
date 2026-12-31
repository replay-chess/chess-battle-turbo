// fix-r24 A / fix-r27: the worker's Sentry release is `worker@<git sha>`: the deployed image tag (RELEASE_TAG, written
// by deploy-oci.yml), else the commit baked into the image (the file BUILD_GIT_SHA), else the package version.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { BUILD_SHA_FILE, WORKER_VERSION, readBuildSha, workerSentryRelease } from "./version";

describe("workerSentryRelease", () => {
  it("the image tag names the release", () => {
    assert.equal(workerSentryRelease({ RELEASE_TAG: "59037b03c0ffee" }, ""), "worker@59037b03c0ffee");
    assert.equal(workerSentryRelease({ RELEASE_TAG: "59037b03c0ffee" }, "aaaa"), "worker@59037b03c0ffee");
  });
  it("without RELEASE_TAG (a container started without it): the commit the image was built from", () => {
    assert.equal(workerSentryRelease({}, "e0b918bc"), "worker@e0b918bc");
    assert.equal(workerSentryRelease({ RELEASE_TAG: "" }, "e0b918bc"), "worker@e0b918bc", "compose passes an empty value");
    assert.equal(workerSentryRelease({ RELEASE_TAG: "bad tag" }, "e0b918bc"), "worker@e0b918bc");
  });
  it("without a usable tag: the package version", () => {
    for (const tag of [undefined, "", " ", "bad tag", "sha256:abc"]) {
      assert.equal(workerSentryRelease({ RELEASE_TAG: tag }, tag ?? ""), `worker@${WORKER_VERSION}`, String(tag));
    }
  });
  it("the baked commit is read from the file, trimmed; a missing file is empty and never throws", () => {
    const dir = mkdtempSync(join(tmpdir(), "worker-version-"));
    writeFileSync(join(dir, BUILD_SHA_FILE), "e0b918bc\n");
    assert.equal(readBuildSha(join(dir, BUILD_SHA_FILE)), "e0b918bc");
    assert.equal(readBuildSha(join(dir, "absent")), "");
  });
  it("the image build writes that file from the GIT_SHA build arg, and the deploy passes the commit", () => {
    const dockerfile = readFileSync(new URL("../Dockerfile", import.meta.url), "utf8");
    assert.match(dockerfile, /ARG GIT_SHA=/);
    assert.ok(dockerfile.includes(`> /app/apps/analysis-worker/${BUILD_SHA_FILE}`));
    const workflow = readFileSync(new URL("../../../.github/workflows/deploy-oci.yml", import.meta.url), "utf8");
    assert.match(workflow, /GIT_SHA=\$\{\{ github\.sha \}\}/);
  });
});

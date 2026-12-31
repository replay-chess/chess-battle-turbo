// fix-r24 A: the socket server's Sentry release follows the deployed image tag (RELEASE_TAG, written by deploy-oci.yml).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { socketSentryRelease } from "../src/obs/release";

describe("socketSentryRelease", () => {
  it("the image tag names the release", () => {
    assert.equal(socketSentryRelease({ RELEASE_TAG: "59037b03c0ffee" }), "websocket@59037b03c0ffee");
  });
  it("unset or not a plain image tag: no release (a local run, as before)", () => {
    for (const RELEASE_TAG of [undefined, "", " ", "bad tag", "sha256:abc"]) {
      assert.equal(socketSentryRelease({ RELEASE_TAG }), undefined, String(RELEASE_TAG));
    }
  });
});

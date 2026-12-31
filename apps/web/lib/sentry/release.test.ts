// fix-r24 A: the Sentry release of a web build. Production (https://shatranj.tech, build 59037b03) is a Vercel CLI
// deploy with no git SHA: the browser SDK sent `release: undefined`, so neither release tracking nor source maps
// matched. The release is `web@<build id>`, the build id the app already reports (serverBuildId / BUILD_ID).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { webBuildIdOf, webSentryRelease } from "../../config/build/sentry-release.mjs";
import { serverBuildId } from "../api/context";

describe("webSentryRelease", () => {
  it("a CLI deploy: NEXT_PUBLIC_BUILD_ID names the release", () => {
    assert.equal(webSentryRelease({ NEXT_PUBLIC_BUILD_ID: "59037b03" }), "web@59037b03");
  });
  it("NEXT_PUBLIC_BUILD_ID wins over the git SHA; a git deploy without it uses the SHA (release-prod.yml's web@<sha>)", () => {
    assert.equal(webSentryRelease({ NEXT_PUBLIC_BUILD_ID: "cli-1", VERCEL_GIT_COMMIT_SHA: "abc" }), "web@cli-1");
    assert.equal(webSentryRelease({ VERCEL_GIT_COMMIT_SHA: "abc123" }), "web@abc123");
    assert.equal(webSentryRelease({ NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA: "def456" }), "web@def456");
  });
  it("no build id (a local build): no release, never web@dev", () => {
    assert.equal(webSentryRelease({}), undefined);
    assert.equal(webSentryRelease({ NEXT_PUBLIC_BUILD_ID: "  ", VERCEL_GIT_COMMIT_SHA: "" }), undefined);
    assert.equal(webBuildIdOf({}), null);
  });
  it("names the same build id the app reports in x-rc-build and telemetry (serverBuildId)", () => {
    for (const env of [{ NEXT_PUBLIC_BUILD_ID: "b1", VERCEL_GIT_COMMIT_SHA: "s1" }, { VERCEL_GIT_COMMIT_SHA: "s2" }, { NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA: "s3" }]) {
      assert.equal(webSentryRelease(env), `web@${serverBuildId(env)}`, JSON.stringify(env));
    }
  });
});

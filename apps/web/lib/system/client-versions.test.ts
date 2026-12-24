// The native app versions (docs/native R10, 01-http-api.md A1): env, the Edge Config store over it, typos ignored.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ClientVersions } from "@repo/contracts/http/system";
import { clientVersionsOf, getClientVersions, storeUrlOf } from "./client-versions";

const NONE = { min: null, latest: null, storeUrl: null };

describe("clientVersionsOf", () => {
  it("nothing set = no check and nothing offered", () => {
    assert.deepEqual(clientVersionsOf(undefined, {}), { ios: NONE, android: NONE });
  });

  it("env per platform; a value that is not x.y.z is ignored", () => {
    const v = clientVersionsOf(undefined, {
      NATIVE_IOS_MIN_VERSION: " 1.2.0 ",
      NATIVE_IOS_LATEST_VERSION: "1.4.0",
      NATIVE_ANDROID_MIN_VERSION: "1.2",
      NATIVE_ANDROID_LATEST_VERSION: "latest",
      IOS_APP_STORE_ID: "6480000001",
      ANDROID_PACKAGE: "tech.playchess.app",
    });
    assert.deepEqual(v.ios, { min: "1.2.0", latest: "1.4.0", storeUrl: "https://apps.apple.com/app/id6480000001" });
    assert.deepEqual(v.android, { min: null, latest: null, storeUrl: "https://play.google.com/store/apps/details?id=tech.playchess.app" });
    assert.ok(ClientVersions.safeParse(v).success);
  });

  it("the store wins field by field; null clears the env; a typo in the store keeps the env", () => {
    const env = { NATIVE_IOS_MIN_VERSION: "1.2.0", NATIVE_IOS_LATEST_VERSION: "1.4.0", NATIVE_ANDROID_MIN_VERSION: "1.0.0" };
    const v = clientVersionsOf({ ios: { min: "1.3.0" }, android: { min: null } }, env);
    assert.deepEqual([v.ios.min, v.ios.latest, v.android.min], ["1.3.0", "1.4.0", null]);
    assert.equal(clientVersionsOf({ ios: { min: "one" } }, env).ios.min, "1.2.0");
    for (const junk of ["x", 3, [], { ios: "1.0.0" }, null]) assert.equal(clientVersionsOf(junk, env).ios.min, "1.2.0");
  });

  it("store links only from well-formed ids", () => {
    assert.equal(storeUrlOf("ios", { IOS_APP_STORE_ID: "id648" }), null);
    assert.equal(storeUrlOf("android", { ANDROID_PACKAGE: "x&y=1" }), null);
  });
});

describe("getClientVersions", () => {
  it("a failed ops read leaves the env values", async () => {
    const v = await getClientVersions({ ops: async () => Promise.reject(new Error("edge down")), env: () => ({ NATIVE_ANDROID_MIN_VERSION: "2.0.0" }) });
    assert.equal(v.android.min, "2.0.0");
  });
});

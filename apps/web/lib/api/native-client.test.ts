// `x-rc-client` (docs/native R10, 01-http-api.md A1) and the bearer rule of the contact form (B1).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { CLIENT_HEADER, compareVersions, isBearerOnly, nativeClientOf } from "./native-client";

const client = (value: string | null) => nativeClientOf(new Headers(value === null ? {} : { [CLIENT_HEADER]: value }));

describe("nativeClientOf", () => {
  it("reads the platform, the version and the build", () => {
    assert.deepEqual(client("ios/1.4.2 (231)"), { platform: "ios", version: "1.4.2", build: 231 });
    assert.deepEqual(client("android/1.4.2 (231)"), { platform: "android", version: "1.4.2", build: 231 });
    assert.deepEqual(client("ios/1.4.2"), { platform: "ios", version: "1.4.2", build: null });
    assert.deepEqual(client("android/1.4.0-beta.2 (9)"), { platform: "android", version: "1.4.0", build: 9 });
  });

  it("anything else is not a native client", () => {
    for (const v of [null, "", "web/1.0.0", "ios", "ios/1.4", "iOS/1.4.2", "ios/1.4.2 (x)", "ios/1.4.2 (1) extra", "ios/99999.0.0", "x ios/1.4.2"]) {
      assert.equal(client(v), null, String(v));
    }
  });
});

describe("compareVersions", () => {
  it("compares numbers, not text", () => {
    assert.equal(compareVersions("1.9.0", "1.10.0"), -1);
    assert.equal(compareVersions("2.0.0", "1.99.99"), 1);
    assert.equal(compareVersions("1.4.2", "1.4.2"), 0);
  });
});

describe("isBearerOnly", () => {
  const h = (headers: Record<string, string>) => isBearerOnly(new Headers(headers));
  it("a token without a session cookie; a browser session never counts", () => {
    assert.equal(h({ authorization: "Bearer abc.def" }), true);
    assert.equal(h({ authorization: "Bearer abc.def", cookie: "rc_x=1; theme=dark" }), true);
    assert.equal(h({ authorization: "Bearer abc.def", cookie: "a=1; __session=xyz" }), false);
    assert.equal(h({ authorization: "Bearer abc.def", cookie: "__session_AbC123=xyz" }), false);
    assert.equal(h({ authorization: "Basic abc" }), false);
    assert.equal(h({ authorization: "Bearer " }), false);
    assert.equal(h({ [CLIENT_HEADER]: "ios/1.0.0", cookie: "__session=xyz" }), false, "the client header proves nothing");
    assert.equal(h({}), false);
  });
});

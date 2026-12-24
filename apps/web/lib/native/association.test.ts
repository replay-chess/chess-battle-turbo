// The association files (docs/native 10-play-tournaments-social.md §11.2, B5): shape, order, env gating and the routes.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { GET as appleRoute } from "@/app/.well-known/apple-app-site-association/route";
import { GET as androidRoute } from "@/app/.well-known/assetlinks.json/route";
import { APP_LINK_PATHS, BROWSER_ONLY_PATHS, androidAssetLinks, appleAssociation } from "./association";
import { androidCertFingerprints, iosAppId, nativeAppIds } from "./config";

const PRINT = Array.from({ length: 32 }, (_, i) => (i + 16).toString(16).toUpperCase()).join(":");
const ENV = { IOS_APP_ID: "ABCDE12345.tech.playchess.app", ANDROID_PACKAGE: "tech.playchess.app", ANDROID_CERT_SHA256: PRINT };

type Component = { "/": string; exclude?: true };
type Aasa = { applinks: { details: { appIDs: string[]; components: Component[] }[] }; webcredentials: { apps: string[] } };

/** Apple's rule: the first component whose pattern matches decides; `*` is any run of characters. */
function opensApp(aasa: Aasa, pathname: string): boolean {
  for (const c of aasa.applinks.details[0]!.components) {
    const re = new RegExp(`^${c["/"].split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);
    if (re.test(pathname)) return c.exclude !== true;
  }
  return false;
}

const saved = { ...process.env };
afterEach(() => {
  for (const k of Object.keys(ENV)) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("apple-app-site-association", () => {
  it("names the app and puts every exclusion before the claims", () => {
    const a = appleAssociation(ENV) as Aasa;
    assert.deepEqual(a.applinks.details[0]!.appIDs, [ENV.IOS_APP_ID]);
    assert.deepEqual(a.webcredentials, { apps: [ENV.IOS_APP_ID] });
    const c = a.applinks.details[0]!.components;
    assert.equal(c.length, BROWSER_ONLY_PATHS.length + APP_LINK_PATHS.length);
    assert.equal(c.findLastIndex((x) => x.exclude === true) < c.findIndex((x) => x.exclude !== true), true);
  });

  it("opens the app for its links and leaves the rest to the browser", () => {
    const a = appleAssociation(ENV) as Aasa;
    for (const p of [
      "/play", "/play/online", "/play/friend/ABCD2345", "/join/ABCD2345", "/s/ABCD2345", "/game/x", "/tournaments", "/t/a-cup",
      "/t/a-cup/join", "/join-tournament/7Q2KX9MD", "/review/x", "/train", "/train/bank", "/settings/notifications", "/home", "/@ann", "/p/ann",
      "/r/8kq2xh4m", "/native/lichess", "/onboarding",
    ]) {
      assert.equal(opensApp(a, p), true, p);
    }
    for (const p of [
      "/", "/pricing", "/sign-in", "/sign-up/verify", "/sso-callback", "/checkout/success", "/api/me", "/api/accounts/lichess/callback",
      "/admin/reports", "/email/unsubscribe", "/tournament/abc", "/terms", "/privacy", "/delete-account", "/blog/x", "/help",
      "/.well-known/assetlinks.json",
    ]) {
      assert.equal(opensApp(a, p), false, p);
    }
  });
});

describe("assetlinks.json", () => {
  it("lists the package with every valid fingerprint", () => {
    const [entry] = androidAssetLinks({ ...ENV, ANDROID_CERT_SHA256: `${PRINT}, not-a-print ,${PRINT.toLowerCase()}` }) as [
      { relation: string[]; target: Record<string, unknown> },
    ];
    assert.ok(entry.relation.includes("delegate_permission/common.handle_all_urls"));
    assert.deepEqual(entry.target, { namespace: "android_app", package_name: "tech.playchess.app", sha256_cert_fingerprints: [PRINT] });
  });

  it("is off without the package or without one valid fingerprint", () => {
    assert.equal(androidAssetLinks({}), null);
    assert.equal(androidAssetLinks({ ...ENV, ANDROID_CERT_SHA256: "aa:bb" }), null);
    assert.equal(androidAssetLinks({ ...ENV, ANDROID_PACKAGE: "not a package" }), null);
  });
});

describe("the routes", () => {
  it("404 without caching while the ids are not set; 200 application/json once they are", async () => {
    for (const k of Object.keys(ENV)) delete process.env[k];
    for (const get of [appleRoute, androidRoute]) {
      const off = get();
      assert.equal(off.status, 404);
      assert.equal(off.headers.get("cache-control"), "no-store");
    }
    Object.assign(process.env, ENV);
    for (const [get, body] of [[appleRoute, appleAssociation(ENV)], [androidRoute, androidAssetLinks(ENV)]] as const) {
      const on = get();
      assert.equal(on.status, 200);
      assert.equal(on.headers.get("content-type"), "application/json");
      assert.match(on.headers.get("cache-control") ?? "", /^public, max-age=\d+$/);
      assert.deepEqual(await on.json(), body);
    }
  });
});

describe("native config", () => {
  it("ignores values of the wrong shape", () => {
    assert.equal(iosAppId({ IOS_APP_ID: "tech.playchess.app" }), null, "the team id is part of it");
    assert.equal(iosAppId({ IOS_APP_ID: ` ${ENV.IOS_APP_ID} ` }), ENV.IOS_APP_ID);
    assert.deepEqual(androidCertFingerprints({ ANDROID_CERT_SHA256: "" }), []);
    assert.deepEqual([...nativeAppIds({ NATIVE_APP_IDS: "tech.playchess.app, tech.playchess.app.dev,bad id," })], ["tech.playchess.app", "tech.playchess.app.dev"]);
  });
});

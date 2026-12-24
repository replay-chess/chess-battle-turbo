import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { describe, it } from "node:test";
import { BillingConfigError } from "../providers/types";
import { appStoreConfig, environmentAllowed, environmentRule, googlePlayConfig, playPlanOf, privateKeyPem, storeBillingProblems, storePurchasesOn } from "./config";
import { storeTokenFor } from "./token";

const ec = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const PEPPER = "p".repeat(32);

const apple = {
  APP_STORE_BUNDLE_ID: "tech.playchess.app",
  APP_STORE_APPLE_ID: "6700000001",
  APP_STORE_PRODUCT_ID_MONTHLY: "coaching.monthly",
  APP_STORE_PRODUCT_ID_YEARLY: "coaching.yearly",
  APP_STORE_PRODUCT_ID_LIFETIME: "coaching.lifetime",
};
const google = {
  GOOGLE_PLAY_PACKAGE_NAME: "tech.playchess.app",
  GOOGLE_PLAY_SERVICE_ACCOUNT: JSON.stringify({ client_email: "api@x.iam.gserviceaccount.com", private_key: rsa }),
  GOOGLE_PLAY_PRODUCT_ID_MONTHLY: "coaching:monthly",
  GOOGLE_PLAY_PRODUCT_ID_YEARLY: "coaching:yearly",
  GOOGLE_PLAY_PRODUCT_ID_LIFETIME: "coaching_lifetime",
  GOOGLE_PLAY_PUBSUB_AUDIENCE: "https://example.test/api/webhook/google-play",
  GOOGLE_PLAY_PUBSUB_SERVICE_ACCOUNT: "push@x.iam.gserviceaccount.com",
};
const on = { BILLING_STORE_PURCHASES: "on", HASH_PEPPER: PEPPER, ACCOUNT_DATA_KEYS: "1:x" };
const production = { NEXT_PUBLIC_APP_ENV: "production" };
const refused = (env: Record<string, string>, why: RegExp, read: (e: Record<string, string>) => unknown) =>
  assert.throws(() => read(env), (e: unknown) => e instanceof BillingConfigError && why.test(e.message));

describe("the switch", () => {
  it("is off unless it says on, and then nothing is configured or handed out", () => {
    for (const v of [undefined, "", "off", "true", "1", "yes"]) {
      const env = { ...on, ...apple, ...google, BILLING_STORE_PURCHASES: v };
      assert.equal(storePurchasesOn(env), false, String(v));
      assert.equal(appStoreConfig(env), null);
      assert.equal(googlePlayConfig(env), null);
      assert.equal(storeTokenFor("u_1", env), null);
      assert.deepEqual(storeBillingProblems(env), []);
    }
    assert.equal(storePurchasesOn({ BILLING_STORE_PURCHASES: " ON " }), true);
  });

  it("the store token: stable per member, a version-8 UUID, different per member and per secret", () => {
    const a = storeTokenFor("u_1", on)!;
    assert.match(a, /^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    assert.equal(storeTokenFor("u_1", on), a);
    assert.notEqual(storeTokenFor("u_2", on), a);
    assert.notEqual(storeTokenFor("u_1", { ...on, HASH_PEPPER: "q".repeat(32) }), a);
    assert.equal(storeTokenFor("u_1", { ...on, HASH_PEPPER: "short" }), null, "a weak secret hands out nothing");
  });
});

describe("App Store", () => {
  it("reads the product ids from the environment; the API key is optional but whole", () => {
    const c = appStoreConfig({ ...on, ...apple })!;
    assert.deepEqual([...c.products], [["coaching.monthly", "monthly"], ["coaching.yearly", "yearly"], ["coaching.lifetime", "lifetime"]]);
    assert.deepEqual([c.appleId, c.api], [6700000001, null]);
    const api = { APP_STORE_ISSUER_ID: "i", APP_STORE_KEY_ID: "k", APP_STORE_PRIVATE_KEY: ec.replace(/\n/g, "\\n") };
    assert.equal(appStoreConfig({ ...on, ...apple, ...api })!.api!.privateKey, ec.trim(), "escaped newlines");
    refused({ ...on, ...apple, APP_STORE_KEY_ID: "k" }, /APP_STORE_ISSUER_ID, APP_STORE_PRIVATE_KEY/, appStoreConfig);
    refused({ ...on, ...apple, APP_STORE_PRODUCT_ID_YEARLY: "coaching.monthly" }, /repeats/, appStoreConfig);
    refused({ ...on, APP_STORE_BUNDLE_ID: "x" }, /no APP_STORE_PRODUCT_ID/, appStoreConfig);
    refused({ ...on, ...apple, APP_STORE_APPLE_ID: "tech.playchess.app" }, /numeric/, appStoreConfig);
    assert.equal(appStoreConfig(on), null, "not configured here");
  });

  it("a wrong key is refused by name and never echoed", () => {
    assert.throws(() => privateKeyPem(rsa, "APP_STORE_PRIVATE_KEY", "P-256"), /APP_STORE_PRIVATE_KEY is not a P-256/);
    try {
      privateKeyPem("s3cret-value", "X", "RSA");
      assert.fail();
    } catch (err) {
      assert.doesNotMatch(String((err as Error).message), /s3cret/);
    }
    assert.equal(privateKeyPem(Buffer.from(ec).toString("base64"), "X", "P-256"), ec.trim(), "base64 of the PEM");
  });
});

describe("Google Play", () => {
  it("a base plan tells two plans of one subscription apart", () => {
    const c = googlePlayConfig({ ...on, ...google })!;
    assert.equal(playPlanOf(c, "coaching", "monthly"), "monthly");
    assert.equal(playPlanOf(c, "coaching", "yearly"), "yearly");
    assert.equal(playPlanOf(c, "coaching", "weekly"), null);
    assert.equal(playPlanOf(c, "coaching_lifetime", null), "lifetime");
    assert.equal(playPlanOf(c, "other", null), null);
    refused({ ...on, ...google, GOOGLE_PLAY_PRODUCT_ID_YEARLY: "coaching" }, /needs its own base plan/, googlePlayConfig);
    refused({ ...on, ...google, GOOGLE_PLAY_PRODUCT_ID_LIFETIME: "a:b" }, /one-time product/, googlePlayConfig);
    refused({ ...on, ...google, GOOGLE_PLAY_PRODUCT_ID_MONTHLY: "a:b:c" }, /productId:basePlanId/, googlePlayConfig);
  });

  it("the service account may be base64; a broken or half-set one is refused", () => {
    const b64 = Buffer.from(google.GOOGLE_PLAY_SERVICE_ACCOUNT).toString("base64");
    assert.equal(googlePlayConfig({ ...on, ...google, GOOGLE_PLAY_SERVICE_ACCOUNT: b64 })!.serviceAccount.clientEmail, "api@x.iam.gserviceaccount.com");
    refused({ ...on, ...google, GOOGLE_PLAY_SERVICE_ACCOUNT: "{}" }, /client_email/, googlePlayConfig);
    refused({ ...on, GOOGLE_PLAY_PACKAGE_NAME: "x" }, /GOOGLE_PLAY_SERVICE_ACCOUNT must be set/, googlePlayConfig);
    refused({ ...on, ...google, GOOGLE_PLAY_PUBSUB_AUDIENCE: "" }, /GOOGLE_PLAY_PUBSUB_AUDIENCE/, googlePlayConfig);
  });
});

describe("environments", () => {
  it("a test purchase counts on a test server, and on the live one only for the named accounts", () => {
    const test = environmentRule({});
    assert.deepEqual([environmentAllowed(test, "sandbox", "u_1"), environmentAllowed(test, "production", "u_1")], [true, false]);
    const live = environmentRule({ ...production, IAP_SANDBOX_USER_REFS: "u_review, u_tester" });
    assert.equal(environmentAllowed(live, "production", null), true);
    assert.equal(environmentAllowed(live, "sandbox", "u_1"), false);
    assert.equal(environmentAllowed(live, "sandbox", "u_tester"), true);
    assert.equal(environmentAllowed(live, "sandbox", null), false);
  });

  it("the launch check names what is missing with the switch on, and nothing when it is complete", () => {
    assert.deepEqual(storeBillingProblems({ ...on, ...production, ...apple, ...google }), []);
    const text = storeBillingProblems({ BILLING_STORE_PURCHASES: "on", ...production, ...apple, APP_STORE_APPLE_ID: "", ...google, GOOGLE_PLAY_PUBSUB_AUDIENCE: "", GOOGLE_PLAY_PUBSUB_SERVICE_ACCOUNT: "" }).join("\n");
    for (const name of ["APP_STORE_APPLE_ID", "GOOGLE_PLAY_PUBSUB_AUDIENCE", "ACCOUNT_DATA_KEYS", "HASH_PEPPER"]) assert.match(text, new RegExp(name));
    assert.deepEqual(storeBillingProblems({ BILLING_STORE_PURCHASES: "on", HASH_PEPPER: PEPPER }), ["App Store is not configured", "Google Play is not configured"]);
  });
});

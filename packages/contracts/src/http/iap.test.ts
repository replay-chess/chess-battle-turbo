// The store-purchase contracts (docs/native/analysis/02 §9.3): what each body accepts, and that a web member's payload
// did not change shape (the two new /api/me fields are optional).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DeleteAccountBody } from "./account";
import { IAP_RESULTS, MEMBERSHIP_MANAGERS, STORE_IDS, STORE_MANAGE_URLS, STORE_NAMES } from "./billing.plain";
import { IAP_APPLE_JWS_MAX, IapAppleBody, IapGoogleBody } from "./iap";
import { Entitlement, MeUser } from "./me";

// Made-up values, named so that the secret scan does not take them for keys.
const PLAY_SAMPLE = "abcdefghij.AO-J1Oz_x";
const UUID_SAMPLE = "0190c2f4-9a1e-8c44-9b9f-0123456789ab";

describe("store purchases: contracts", () => {
  it("names the stores the way the member knows them, and where each is managed", () => {
    assert.deepEqual([...STORE_IDS], ["app_store", "google_play"]);
    assert.deepEqual([...MEMBERSHIP_MANAGERS], ["web", "app_store", "google_play"]);
    assert.deepEqual(STORE_NAMES, { app_store: "App Store", google_play: "Google Play" });
    for (const id of STORE_IDS) assert.equal(new URL(STORE_MANAGE_URLS[id]).protocol, "https:");
    assert.deepEqual([...IAP_RESULTS], ["applied", "beside_web", "beside_store", "pending", "not_active"]);
  });

  it("apple: a compact JWS and nothing else", () => {
    const jws = `${"a".repeat(40)}.${"b".repeat(40)}.${"c".repeat(40)}`;
    assert.equal(IapAppleBody.safeParse({ signedTransaction: jws }).success, true);
    assert.equal(IapAppleBody.safeParse({ signedTransaction: jws.replace(".", "+") }).success, false);
    assert.equal(IapAppleBody.safeParse({ signedTransaction: `${"a".repeat(80)}.${"b".repeat(80)}` }).success, false);
    assert.equal(IapAppleBody.safeParse({ signedTransaction: `${"a".repeat(IAP_APPLE_JWS_MAX)}.b.c` }).success, false);
    assert.equal(IapAppleBody.safeParse({ signedTransaction: jws, productId: "x" }).success, false, "strict");
  });

  it("google: product id and token", () => {
    assert.equal(IapGoogleBody.safeParse({ productId: "coaching.monthly_1", purchaseToken: PLAY_SAMPLE }).success, true);
    assert.equal(IapGoogleBody.safeParse({ productId: "Coaching", purchaseToken: "abcdefghijkl" }).success, false);
    assert.equal(IapGoogleBody.safeParse({ productId: "../x", purchaseToken: "abcdefghijkl" }).success, false);
    assert.equal(IapGoogleBody.safeParse({ productId: "x", purchaseToken: "has a space in it" }).success, false);
  });

  it("/api/me: both new fields are optional, so a web member's payload is unchanged", () => {
    const user = { ref: "cmgtest0000000000000001", code: "x", name: "A", email: "a@example.com", avatarUrl: null, role: "user", onboarded: true, ratingLabel: null };
    assert.equal(MeUser.safeParse(user).success, true);
    assert.equal(MeUser.safeParse({ ...user, storeToken: UUID_SAMPLE }).success, true);
    assert.equal(MeUser.safeParse({ ...user, storeToken: "not-a-uuid" }).success, false);
    assert.equal(Entitlement.shape.managedBy.safeParse(undefined).success, true);
    assert.equal(Entitlement.shape.managedBy.safeParse("app_store").success, true);
    assert.equal(Entitlement.shape.managedBy.safeParse("web").success, false, "web is said by leaving it out");
  });

  it("delete account: the Apple code is optional and fits the 512 byte body", () => {
    assert.equal(DeleteAccountBody.safeParse({ confirm: "ann" }).success, true);
    const largest = { confirm: "a".repeat(20), appleAuthorizationCode: "c".repeat(400) };
    assert.equal(DeleteAccountBody.safeParse(largest).success, true);
    assert.ok(JSON.stringify(largest).length <= 512);
    assert.equal(DeleteAccountBody.safeParse({ confirm: "ann", appleAuthorizationCode: "" }).success, false);
  });
});

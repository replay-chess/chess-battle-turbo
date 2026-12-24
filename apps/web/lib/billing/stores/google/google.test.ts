// Google Play: the API's answers → facts, the client, and who may push notifications.
import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { BillingProviderError } from "../../providers/types";
import type { GooglePlayProduct } from "../config";
import { PurchaseRefusedError, type PurchaseRefusal } from "../errors";
import { setStoreFetchForTests } from "../http";
import { API_ACCOUNT, fakeGoogle, playProduct, playSubscription, PUSH_ACCOUNT, PUSH_AUDIENCE, TEST_PACKAGE, type FakeGoogle } from "../testing/google";
import { testRsa } from "../testing/x509";
import { signJwt } from "../jwt";
import { googlePlayApi } from "./api";
import { playProductFacts, PlayProductPurchase, playPurchaseKey, playSubscriptionFacts, PlaySubscriptionPurchase, readPlayPush, voidedFacts } from "./map";
import { GoogleOidcError, resetGoogleKeys, verifyGooglePush, type OidcProblem } from "./oidc";

const NOW = new Date("2026-12-24T12:00:00Z");
const products: GooglePlayProduct[] = [
  { planKey: "monthly", productId: "coaching", basePlanId: "monthly" },
  { planKey: "yearly", productId: "coaching", basePlanId: "yearly" },
  { planKey: "lifetime", productId: "coaching_lifetime", basePlanId: null },
];
const config = { products };
const sub = (over: Record<string, unknown> = {}, item: Record<string, unknown> = {}) => playSubscriptionFacts(config, "tok-1", PlaySubscriptionPurchase.parse(playSubscription(over, item)), NOW);
const one = (over: Record<string, unknown> = {}, productId = "coaching_lifetime") => playProductFacts(config, productId, "tok-2", PlayProductPurchase.parse(playProduct(over)), NOW);
const refused = (reason: PurchaseRefusal) => (err: unknown) => err instanceof PurchaseRefusedError && err.reason === reason;
const PAST = { expiryTime: "2026-12-22T00:00:00Z" };

describe("Play subscriptions", () => {
  it("active, with the account id and the order", () => {
    const { facts, acknowledged, linkedToken } = sub({ externalAccountIdentifiers: { obfuscatedExternalAccountId: "ABC-1" } });
    assert.equal(facts?.status, "active");
    assert.equal(facts?.planKey, "monthly");
    assert.equal(facts?.accountToken, "abc-1");
    assert.equal(facts?.purchaseKey, playPurchaseKey("tok-1"));
    assert.equal(facts?.transactionId, "GPA.3300-0000-0000-00001");
    assert.equal(facts?.environment, "sandbox");
    assert.equal(facts?.complete, true);
    assert.deepEqual([acknowledged, linkedToken], [false, null]);
    assert.equal(sub({ testPurchase: undefined }).facts?.environment, "production");
  });

  it("each state in our words", () => {
    const of = (state: string, item: Record<string, unknown> = {}, over: Record<string, unknown> = {}) => sub({ subscriptionState: `SUBSCRIPTION_STATE_${state}`, ...over }, item).facts;
    assert.deepEqual([of("CANCELED")?.status, of("CANCELED")?.cancelAtPeriodEnd], ["active", true]);
    assert.equal(of("CANCELED", PAST)?.status, "expired");
    assert.deepEqual([of("IN_GRACE_PERIOD")?.status, of("IN_GRACE_PERIOD")?.currentPeriodEnd?.toISOString()], ["past_due", "2027-01-20T10:00:00.123Z"]);
    assert.equal(of("ON_HOLD", PAST)?.status, "on_hold");
    assert.ok(of("ON_HOLD")!.currentPeriodEnd!.getTime() <= NOW.getTime(), "on hold is never access");
    assert.equal(of("EXPIRED", PAST)?.status, "expired");
    const paused = of("PAUSED", PAST, { pausedStateContext: { autoResumeTime: "2027-01-22T00:00:00Z" } });
    assert.deepEqual([paused?.status, paused?.pausedAt?.toISOString(), paused?.currentPeriodEnd?.toISOString()], ["paused", "2026-12-22T00:00:00.000Z", "2027-01-22T00:00:00.000Z"]);
    assert.equal(of("PENDING"), null);
    assert.equal(of("PENDING_PURCHASE_CANCELED"), null);
    assert.throws(() => of("UNSPECIFIED"), refused("purchase_invalid"));
    assert.throws(() => of("SOMETHING_NEW"), refused("purchase_invalid"));
  });

  it("the free trial phase is the trial; other phases are not", () => {
    const t = sub({}, { offerPhase: { freeTrial: {} }, expiryTime: "2026-12-27T10:00:00Z", offerDetails: { basePlanId: "yearly", offerId: "trial" } }).facts;
    assert.deepEqual(t?.trial, { start: new Date("2026-12-20T10:00:00.123Z"), end: new Date("2026-12-27T10:00:00Z") });
    assert.equal(t?.planKey, "yearly");
    assert.equal(sub({}, { offerPhase: { introductoryPrice: {} } }).facts?.trial, undefined);
  });

  it("a deferred change of plan, and the purchase it replaced", () => {
    const f = sub({ linkedPurchaseToken: "old" }, { deferredItemReplacement: { productId: "coaching", basePlanId: "yearly" } });
    assert.deepEqual(f.facts?.scheduled, { planKey: "yearly", at: new Date("2027-01-20T10:00:00.123Z") });
    assert.equal(f.linkedToken, "old");
  });

  it("bought again from the Play Store: the ended purchase names the account", () => {
    const f = sub({ outOfAppPurchaseContext: { expiredExternalAccountIdentifiers: { obfuscatedExternalAccountId: "abc" }, expiredPurchaseToken: "ended" } });
    assert.deepEqual([f.facts?.accountToken, f.linkedToken], ["abc", "ended"]);
  });

  it("refuses products and base plans we do not sell", () => {
    assert.throws(() => sub({}, { productId: "other" }), refused("purchase_product_unknown"));
    assert.throws(() => sub({}, { offerDetails: { basePlanId: "weekly" } }), refused("purchase_product_unknown"));
    assert.throws(() => sub({ lineItems: [] }), refused("purchase_product_unknown"));
    assert.throws(() => sub({}, { productId: "coaching_lifetime" }), refused("purchase_product_unknown"));
    assert.throws(() => sub({ startTime: undefined }), refused("purchase_invalid"));
  });
});

describe("Play one-time purchase", () => {
  it("purchased, refunded, pending", () => {
    assert.deepEqual([one().facts?.status, one().facts?.currentPeriodEnd, one().facts?.planKey], ["active", null, "lifetime"]);
    assert.deepEqual([one({ purchaseState: 1 }).facts?.status, one({ purchaseState: 1 }).facts?.revokedTransactionId], ["cancelled", "GPA.3300-0000-0000-00009"]);
    assert.equal(one({ purchaseState: 2 }).facts, null);
    assert.equal(one({ purchaseType: undefined }).facts?.environment, "production");
    assert.throws(() => one({}, "coaching"), refused("purchase_product_unknown"));
  });

  it("a voided order ends it; a refund of an older order does not", () => {
    const f = one().facts!;
    const v = voidedFacts(f, "GPA.3300-0000-0000-00009", NOW);
    assert.deepEqual([v?.status, v?.rawStatus, v?.revokedTransactionId], ["cancelled", "voided", "GPA.3300-0000-0000-00009"]);
    assert.equal(voidedFacts(f, "GPA.1", NOW), null);
  });
});

describe("the API client and the push token", () => {
  let google: FakeGoogle;
  let restore: () => void;
  beforeEach(() => {
    google = fakeGoogle(() => NOW);
    restore = setStoreFetchForTests(google.fetch);
    resetGoogleKeys();
  });
  afterEach(() => restore());
  const client = () => googlePlayApi({ packageName: TEST_PACKAGE, serviceAccount: { clientEmail: `${API_ACCOUNT}.${Math.random()}`, privateKey: (JSON.parse(google.serviceAccountJson) as { private_key: string }).private_key } }, () => NOW);

  it("reads and acknowledges, signing in once", async () => {
    const api = client();
    google.purchases.set("tok:1/weird", playSubscription());
    assert.equal((await api.subscription("tok:1/weird")).subscriptionState, "SUBSCRIPTION_STATE_ACTIVE");
    await api.acknowledge("subscription", "coaching", "tok:1/weird");
    assert.equal((await api.subscription("tok:1/weird")).acknowledgementState, "ACKNOWLEDGEMENT_STATE_ACKNOWLEDGED");
    google.purchases.set("tok-2", playProduct());
    assert.equal((await api.product("coaching_lifetime", "tok-2")).purchaseState, 0);
    assert.equal(google.calls.filter((c) => c.includes("oauth2.googleapis.com")).length, 1);
  });

  it("a failure never carries the purchase token", async () => {
    await assert.rejects(client().subscription("secret-token"), (err: unknown) => err instanceof BillingProviderError && err.kind === "not_found" && !`${err.message} ${err.code}`.includes("secret-token"));
    google.purchases.set("down", 503);
    await assert.rejects(client().subscription("down"), (err: unknown) => (err as BillingProviderError).kind === "unavailable");
    google.purchases.set("odd", { subscriptionState: 7 });
    await assert.rejects(client().subscription("odd"), (err: unknown) => (err as BillingProviderError).kind === "bad_response");
  });

  const expected = { audience: PUSH_AUDIENCE, serviceAccountEmail: PUSH_ACCOUNT };
  const refusedToken = (problem: OidcProblem) => (err: unknown) => err instanceof GoogleOidcError && err.problem === problem;
  const check = (o: Parameters<FakeGoogle["push"]>[1]) => verifyGooglePush(google.push({ testNotification: { version: "1.0" } }, o).authorization, expected, NOW);

  it("takes our subscription's token and reads Google's keys once", async () => {
    await check({});
    await check({ claims: { iss: "accounts.google.com" } });
    assert.equal(google.calls.filter((c) => c.includes("certs")).length, 1);
  });

  it("refuses everybody else", async () => {
    const sec = NOW.getTime() / 1000;
    await assert.rejects(check({ claims: { aud: "https://other.invalid" } }), refusedToken("claims"));
    await assert.rejects(check({ claims: { iss: "https://evil.invalid" } }), refusedToken("claims"));
    await assert.rejects(check({ claims: { email: "someone@else.iam.gserviceaccount.com" } }), refusedToken("claims"));
    await assert.rejects(check({ claims: { email_verified: false } }), refusedToken("claims"));
    await assert.rejects(check({ claims: { exp: sec - 3600 } }), refusedToken("expired"));
    await assert.rejects(check({ claims: { iat: sec + 3600 } }), refusedToken("expired"));
    assert.equal(google.calls.length, 0, "none of them made us call Google");
    await assert.rejects(check({ kid: "unknown" }), refusedToken("key"));
    for (const h of [null, "", "Bearer", "Bearer a.b", "Basic a.b.c"]) await assert.rejects(verifyGooglePush(h, expected, NOW), refusedToken("missing"));
    await assert.rejects(verifyGooglePush("Bearer a.b.c", expected, NOW), refusedToken("malformed"));
  });

  it("refuses a token signed with another key, or with a public key as an HMAC secret", async () => {
    const [h, c] = google.push({}).authorization.replace("Bearer ", "").split(".") as [string, string];
    const claims = JSON.parse(Buffer.from(c, "base64url").toString()) as Record<string, unknown>;
    await assert.rejects(verifyGooglePush(`Bearer ${signJwt("RS256", testRsa().privatePem, claims, { kid: "k1" })}`, expected, NOW), refusedToken("signature"));
    const none = Buffer.from(JSON.stringify({ alg: "none", kid: "k1" })).toString("base64url");
    await assert.rejects(verifyGooglePush(`Bearer ${none}.${c}.AAAA`, expected, NOW), refusedToken("malformed"));
    await assert.rejects(verifyGooglePush(`Bearer ${h}.${c}.AAAA`, expected, NOW), refusedToken("signature"));
  });
});

describe("notifications", () => {
  const google = fakeGoogle(() => NOW);
  it("reads each kind and tolerates fields it does not know", () => {
    const s = readPlayPush(google.push({ subscriptionNotification: { version: "1.0", notificationType: 4, purchaseToken: "t" }, somethingNew: { a: 1 } }, { messageId: "m1" }).body);
    assert.deepEqual([s?.kind, s?.type, s?.messageId, s?.packageName], ["subscription", "subscription.4", "m1", TEST_PACKAGE]);
    const p = readPlayPush(google.push({ oneTimeProductNotification: { version: "1.0", notificationType: 1, purchaseToken: "t", sku: "coaching_lifetime" } }).body);
    assert.equal(p?.kind === "product" && p.productId, "coaching_lifetime");
    const v = readPlayPush(google.push({ voidedPurchaseNotification: { purchaseToken: "t", orderId: "GPA.1", productType: 2, refundType: 1 } }).body);
    assert.deepEqual(v?.kind === "voided" && [v.product, v.full, v.orderId], ["lifetime", true, "GPA.1"]);
    assert.equal(readPlayPush(google.push({ testNotification: { version: "1.0" } }).body)?.type, "test");
    assert.equal(readPlayPush(google.push({ pendingRefundReviewNotification: {} }).body)?.type, "other");
  });
  it("is null for anything else", () => {
    for (const body of ["", "{}", "[]", '{"message":{"data":"!!","messageId":"1"}}', JSON.stringify({ message: { data: Buffer.from("{}").toString("base64"), messageId: "1" } })]) assert.equal(readPlayPush(body), null);
  });
});

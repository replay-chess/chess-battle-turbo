// Apple's payloads → facts, and the server API client that reads them.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { ViewPlanKey } from "@repo/contracts/http/billing.plain";
import { BillingProviderError } from "../../providers/types";
import { PurchaseRefusedError, type PurchaseRefusal } from "../errors";
import { setStoreFetchForTests } from "../http";
import { APPLE_PRODUCTS, appleRenewal, appleTx, at, TEST_BUNDLE, type TxOver } from "../testing/apple";
import { signStoreJws, testChain, testP256Pem } from "../testing/x509";
import { appStoreApi } from "./api";
import { AppStoreJwsError, setAppleRootForTests } from "./jws";
import { AppleNotification, appleFacts, AppleRenewal, AppleTransaction, readApple } from "./map";

const NOW = new Date("2026-12-24T12:00:00Z");
/** Made up, named so that the secret scan does not take it for a key. */
const UUID_SAMPLE = "7e3fb20b-4cdb-47cc-936d-99d65f608138";
const config = { bundleId: TEST_BUNDLE, products: new Map<string, ViewPlanKey>(Object.entries(APPLE_PRODUCTS).map(([k, v]) => [v, k as ViewPlanKey])) };
const tx = (over?: TxOver) => readApple(AppleTransaction, appleTx(over));
const refused = (reason: PurchaseRefusal) => (err: unknown) => err instanceof PurchaseRefusedError && err.reason === reason;
const withStatus = (status: number, over: TxOver = {}, renewal: Record<string, unknown> = {}) => {
  const t = appleTx(over);
  return appleFacts(config, readApple(AppleTransaction, t), NOW, { status, renewal: readApple(AppleRenewal, appleRenewal(t, renewal)) });
};

describe("a bare transaction", () => {
  it("a live subscription: active, incomplete, bound to the app's account id", () => {
    const f = appleFacts(config, tx({ appAccountToken: UUID_SAMPLE.toUpperCase() }), NOW);
    assert.equal(f.status, "active");
    assert.equal(f.complete, false);
    assert.equal(f.cancelAtPeriodEnd, undefined);
    assert.equal(f.planKey, "monthly");
    assert.equal(f.environment, "sandbox");
    assert.equal(f.accountToken, UUID_SAMPLE);
    assert.equal(f.currentPeriodEnd?.toISOString(), "2027-01-20T10:00:00.000Z");
  });

  it("expired, upgraded and revoked ones give nothing", () => {
    assert.equal(appleFacts(config, tx({ purchaseDate: at("2026-10-01T00:00:00Z") }), NOW).status, "expired");
    assert.equal(appleFacts(config, tx({ isUpgraded: true }), NOW).rawStatus, "upgraded");
    const back = appleFacts(config, tx({ revocationDate: at("2026-12-22T00:00:00Z"), revocationReason: 1 }), NOW);
    assert.deepEqual([back.status, back.rawStatus, back.revokedTransactionId], ["cancelled", "revoked", back.transactionId]);
    assert.equal(back.currentPeriodEnd?.toISOString(), "2026-12-22T00:00:00.000Z");
  });

  it("a lifetime purchase is complete by itself and never ends", () => {
    const f = appleFacts(config, tx({ plan: "lifetime" }), NOW);
    assert.deepEqual([f.status, f.currentPeriodEnd, f.complete, f.planKey], ["active", null, true, "lifetime"]);
  });

  it("reads a free introductory offer as the trial, and a paid one not", () => {
    const f = appleFacts(config, tx({ offerType: 1, offerDiscountType: "FREE_TRIAL", price: 0, expiresDate: at("2026-12-27T10:00:00Z") }), NOW);
    assert.deepEqual(f.trial, { start: new Date("2026-12-20T10:00:00Z"), end: new Date("2026-12-27T10:00:00Z") });
    assert.equal(appleFacts(config, tx({ offerType: 1, offerDiscountType: "PAY_AS_YOU_GO", price: 9900 }), NOW).trial, undefined);
    assert.equal(appleFacts(config, tx({ offerType: 2, offerDiscountType: "FREE_TRIAL", price: 0 }), NOW).trial, undefined, "a promotional offer is not the introductory trial");
  });

  it("refuses another app, an unknown product, a product of the wrong kind, and a developer's own signature", () => {
    assert.throws(() => appleFacts(config, tx({ bundleId: "com.example" }), NOW), refused("purchase_invalid"));
    assert.throws(() => appleFacts(config, tx({ productId: "coaching.weekly" }), NOW), refused("purchase_product_unknown"));
    assert.throws(() => appleFacts(config, tx({ type: "Consumable" }), NOW), refused("purchase_product_unknown"));
    assert.throws(() => appleFacts(config, tx({ plan: "lifetime", type: "Auto-Renewable Subscription" }), NOW), refused("purchase_product_unknown"));
    for (const environment of ["Xcode", "LocalTesting", ""]) assert.throws(() => appleFacts(config, tx({ environment }), NOW), refused("purchase_wrong_environment"));
    assert.throws(() => tx({ transactionId: "../../x" }), refused("purchase_invalid"));
    assert.throws(() => tx({ purchaseDate: "yesterday" }), refused("purchase_invalid"));
  });
});

describe("with Apple's status", () => {
  it("active, renewing or not", () => {
    assert.deepEqual([withStatus(1).status, withStatus(1).cancelAtPeriodEnd, withStatus(1).complete], ["active", false, true]);
    assert.equal(withStatus(1, {}, { autoRenewStatus: 0 }).cancelAtPeriodEnd, true);
  });

  it("a scheduled change of plan, only while renewing", () => {
    const f = withStatus(1, {}, { autoRenewProductId: APPLE_PRODUCTS.yearly });
    assert.deepEqual(f.scheduled, { planKey: "yearly", at: new Date("2027-01-20T10:00:00Z") });
    assert.equal(withStatus(1, {}, { autoRenewProductId: APPLE_PRODUCTS.yearly, autoRenewStatus: 0 }).scheduled, null);
    assert.equal(withStatus(1, {}, { autoRenewProductId: "other" }).scheduled, null);
  });

  it("grace keeps access to the grace end; billing retry has none beyond the paid period", () => {
    const over = { purchaseDate: at("2026-11-20T10:00:00Z"), expiresDate: at("2026-12-20T10:00:00Z") };
    const grace = withStatus(4, over, { gracePeriodExpiresDate: at("2027-01-05T10:00:00Z") });
    assert.deepEqual([grace.status, grace.rawStatus, grace.currentPeriodEnd?.toISOString()], ["past_due", "grace_period", "2027-01-05T10:00:00.000Z"]);
    const retry = withStatus(3, over);
    assert.deepEqual([retry.status, retry.rawStatus, retry.currentPeriodEnd?.toISOString()], ["past_due", "billing_retry", "2026-12-20T10:00:00.000Z"]);
  });

  it("expired and revoked", () => {
    assert.equal(withStatus(2).status, "expired");
    const f = withStatus(5, { revocationDate: at("2026-12-23T00:00:00Z") }, { autoRenewStatus: 0 });
    assert.deepEqual([f.status, f.cancelAtPeriodEnd, f.complete], ["cancelled", false, true]);
    assert.equal(withStatus(5).status, "cancelled", "revoked without a date on the transaction");
  });

  it("a refund of one transaction while the subscription goes on says so only about that transaction", () => {
    const f = withStatus(1, { revocationDate: at("2026-12-23T00:00:00Z") });
    assert.deepEqual([f.status, f.complete], ["cancelled", false]);
  });

  it("is ordered by when Apple wrote the facts, the newer of its two signatures", () => {
    const later = at("2026-12-23T00:00:00Z");
    assert.equal(withStatus(1, {}, { signedDate: later }).sourceAt.getTime(), later);
  });

  it("refuses an unknown status and renewal terms of another purchase", () => {
    assert.throws(() => withStatus(9), refused("purchase_invalid"));
    assert.throws(() => withStatus(1, {}, { originalTransactionId: "99" }), refused("purchase_invalid"));
  });

  it("reads Apple's own published notification example", () => {
    const n = readApple(AppleNotification, {
      notificationType: "SUBSCRIBED",
      subtype: "INITIAL_BUY",
      notificationUUID: "002e14d5-51f5-4503-b5a8-c3a1af68eb20",
      data: { environment: "Production", appAppleId: 41234, bundleId: "com.example", bundleVersion: "1.2.3", signedTransactionInfo: "a", signedRenewalInfo: "b", status: 1, consumptionRequestReason: "UNINTENDED_PURCHASE" },
      version: "2.0",
      signedDate: 1698148900000,
    });
    assert.equal(n.data?.status, 1);
    assert.equal(readApple(AppleNotification, { notificationType: "RENEWAL_EXTENSION", subtype: "SUMMARY", notificationUUID: "002e14d5-51f5-4503-b5a8-c3a1af68eb20", summary: {}, version: "2.0", signedDate: 1 }).data, undefined);
  });
});

describe("App Store Server API", () => {
  const chain = testChain();
  const api = appStoreApi({ issuerId: "issuer", keyId: "KEY1", privateKey: testP256Pem(), bundleId: TEST_BUNDLE }, () => NOW);
  const restores: (() => void)[] = [];
  afterEach(() => {
    for (const r of restores.splice(0)) r();
  });
  const answer = (body: unknown, status = 200) => {
    const seen: { url: string; auth: string }[] = [];
    restores.push(
      setAppleRootForTests(chain.root.cert),
      setStoreFetchForTests(async (url, init) => {
        seen.push({ url, auth: new Headers(init.headers).get("authorization") ?? "" });
        return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
      }),
    );
    return seen;
  };

  it("reads a subscription with its status, authenticated for our app", async () => {
    const t = appleTx();
    const seen = answer({
      environment: "Sandbox",
      bundleId: TEST_BUNDLE,
      data: [{ subscriptionGroupIdentifier: "1", lastTransactions: [{ status: 2, originalTransactionId: "77", signedTransactionInfo: "x", signedRenewalInfo: "y" }, { status: 1, originalTransactionId: t.originalTransactionId, signedTransactionInfo: signStoreJws(chain, t), signedRenewalInfo: signStoreJws(chain, appleRenewal(t)) }] }],
    });
    const read = await api.subscription(String(t.originalTransactionId), "sandbox");
    assert.equal(read.status, 1);
    assert.equal(read.tx.transactionId, t.transactionId);
    assert.equal(seen[0]!.url, `https://api.storekit-sandbox.itunes.apple.com/inApps/v1/subscriptions/${String(t.originalTransactionId)}`);
    const [h, c] = seen[0]!.auth.replace("Bearer ", "").split(".").map((p) => { try { return JSON.parse(Buffer.from(p, "base64url").toString()) as Record<string, unknown>; } catch { return {}; } });
    assert.deepEqual([h!.alg, h!.kid, c!.aud, c!.bid, c!.iss], ["ES256", "KEY1", "appstoreconnect-v1", TEST_BUNDLE, "issuer"]);
    assert.ok(Number(c!.exp) - Number(c!.iat) <= 3600);
  });

  it("does not trust an answer signed by somebody else", async () => {
    answer({ signedTransactionInfo: signStoreJws(testChain(), appleTx({ plan: "lifetime" })) });
    await assert.rejects(api.transaction("1", "production"), AppStoreJwsError);
  });

  it("names a failure by kind, with Apple's code and never the URL", async () => {
    const cases: [number, unknown, string][] = [[404, { errorCode: 4040010, errorMessage: "Transaction id not found." }, "not_found"], [401, "", "unauthorized"], [429, { errorCode: 4290000 }, "rate_limited"], [500, "oops", "unavailable"], [400, { errorCode: 4000006 }, "rejected"]];
    for (const [status, body, kind] of cases) {
      answer(body, status);
      await assert.rejects(api.transaction("2000000100000001", "production"), (err: unknown) => err instanceof BillingProviderError && err.kind === kind && !err.message.includes("2000000100000001"));
    }
    answer({ nothing: true });
    await assert.rejects(api.transaction("1", "production"), (err: unknown) => (err as BillingProviderError).kind === "bad_response");
    answer({ data: [] });
    await assert.rejects(api.subscription("1", "production"), (err: unknown) => (err as BillingProviderError).kind === "not_found");
  });
});

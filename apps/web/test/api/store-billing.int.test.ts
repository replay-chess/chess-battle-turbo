/**
 * Native store purchases on a real Postgres (docs/runbooks/store-billing.md; docs/native/analysis/02 §9.3): the real
 * routes, with transactions and notifications signed by a generated certificate chain shaped like Apple's (its root
 * installed as the pinned one), Google Play in memory behind the store fetch seam (testing/google.ts) and the web
 * provider in memory (membership-world.ts).
 *
 *   forged, replayed, wrong app, sandbox in production; refund, grace period, expiry, out of order, duplicates; a member
 *   who also pays on the web, both ways round; purchases of another account; Google's pending, acknowledge, replace and
 *   voided; the web's own actions refused; checkout; account deletion; the daily task; the switch off.
 * Skipped unless TEST_DATABASE_URL is set.
 */
import "../helpers/server-only-stub";
import assert from "node:assert/strict";
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { after, afterEach, before, describe, it } from "node:test";
import { DeletionPreview } from "@repo/contracts/http/account";
import { MembershipView } from "@repo/contracts/http/billing";
import { ok } from "@repo/contracts/http/envelope";
import { IapData } from "@repo/contracts/http/iap";
import { MeData } from "@repo/contracts/http/me";
import { sealedKid } from "@repo/domain/account/seal";
import type { RouteHandler } from "@/lib/api/route";
import type { SubscriptionSnapshot } from "@/lib/billing/providers/types";
import { setAppleRootForTests } from "@/lib/billing/stores/apple/jws";
import { setStoreFetchForTests } from "@/lib/billing/stores/http";
import { APPLE_PRODUCTS, appleNotification, appleRenewal, appleTx, TEST_APPLE_ID, TEST_BUNDLE, type TxOver } from "@/lib/billing/stores/testing/apple";
import { fakeGoogle, PLAY_PRODUCTS, playProduct, playSubscription, PUSH_ACCOUNT, PUSH_AUDIENCE, TEST_PACKAGE, type FakeGoogle } from "@/lib/billing/stores/testing/google";
import { signStoreJws, testChain, testP256Pem } from "@/lib/billing/stores/testing/x509";
import { membershipWorld, TEST_URL, type MembershipWorld } from "../helpers/membership-world";
import { installTestDeps, noParams, request } from "../helpers/route-harness";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const chain = testChain();

type Json = Record<string, unknown>;
type Answer = { res: Response; json: Json };

describe("native store purchases (Postgres)", { skip: TEST_URL ? false : "TEST_DATABASE_URL not set", timeout: 300_000 }, () => {
  let w!: MembershipWorld;
  let google!: FakeGoogle;
  const H: Record<string, RouteHandler> = {};
  const restores: (() => void)[] = [];
  const saved: Record<string, string | undefined> = {};
  const T = Date.now();
  let appleApi: ((path: string) => Response) | null = null;
  const appleIdCalls: string[] = [];

  const STORE_ENV = (): Record<string, string> => ({
    BILLING_STORE_PURCHASES: "on",
    ACCOUNT_DATA_KEYS: `t1:${randomBytes(32).toString("base64")}`,
    APP_STORE_BUNDLE_ID: TEST_BUNDLE,
    APP_STORE_APPLE_ID: String(TEST_APPLE_ID),
    APP_STORE_PRODUCT_ID_MONTHLY: APPLE_PRODUCTS.monthly,
    APP_STORE_PRODUCT_ID_YEARLY: APPLE_PRODUCTS.yearly,
    APP_STORE_PRODUCT_ID_LIFETIME: APPLE_PRODUCTS.lifetime,
    GOOGLE_PLAY_PACKAGE_NAME: TEST_PACKAGE,
    GOOGLE_PLAY_PRODUCT_ID_MONTHLY: PLAY_PRODUCTS.monthly,
    GOOGLE_PLAY_PRODUCT_ID_YEARLY: PLAY_PRODUCTS.yearly,
    GOOGLE_PLAY_PRODUCT_ID_LIFETIME: PLAY_PRODUCTS.lifetime,
    GOOGLE_PLAY_SERVICE_ACCOUNT: google.serviceAccountJson,
    GOOGLE_PLAY_PUBSUB_AUDIENCE: PUSH_AUDIENCE,
    GOOGLE_PLAY_PUBSUB_SERVICE_ACCOUNT: PUSH_ACCOUNT,
  });

  /** Sets env values for one block (undefined removes one). */
  async function withEnv<R>(env: Record<string, string | undefined>, run: () => Promise<R>): Promise<R> {
    const before = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
    const set = (e: Record<string, string | undefined>) => {
      for (const [k, v] of Object.entries(e)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    };
    set(env);
    try {
      return await run();
    } finally {
      set(before);
    }
  }

  before(async () => {
    w = await membershipWorld();
    google = fakeGoogle(() => new Date(clock));
    for (const [k, v] of Object.entries(STORE_ENV())) {
      saved[k] = process.env[k];
      process.env[k] = v;
    }
    restores.push(setAppleRootForTests(chain.root.cert));
    restores.push(
      setStoreFetchForTests(async (url, init) => {
        const u = new URL(url);
        if (u.host === "api.storekit-sandbox.itunes.apple.com") return appleApi ? appleApi(u.pathname) : new Response("{}", { status: 503 });
        if (u.host === "appleid.apple.com") {
          appleIdCalls.push(`${u.pathname} ${new URLSearchParams(String(init.body)).get(u.pathname.endsWith("token") ? "code" : "token")}`);
          return new Response(u.pathname.endsWith("token") ? JSON.stringify({ refresh_token: "r1" }) : null, { status: 200 });
        }
        return google.fetch(url, init);
      }),
    );
    H.apple = (await import("@/app/api/billing/iap/apple/route")).POST as RouteHandler;
    H.google = (await import("@/app/api/billing/iap/google/route")).POST as RouteHandler;
    H.assn = (await import("@/app/api/webhook/app-store/route")).POST as RouteHandler;
    H.rtdn = (await import("@/app/api/webhook/google-play/route")).POST as RouteHandler;
    H.web = (await import("@/app/api/webhook/billing/route")).POST as RouteHandler;
    H.membership = (await import("@/app/api/billing/membership/route")).GET as RouteHandler;
    H.refresh = (await import("@/app/api/billing/refresh/route")).POST as RouteHandler;
    H.cancel = (await import("@/app/api/subscription/cancel/route")).POST as unknown as RouteHandler;
    H.changePlan = (await import("@/app/api/subscription/change-plan/route")).POST as unknown as RouteHandler;
    H.card = (await import("@/app/api/subscription/payment-method/route")).POST as RouteHandler;
    H.checkout = (await import("@/app/api/checkout/route")).POST as RouteHandler;
    const me = await import("@/app/api/me/route");
    H.me = me.GET as RouteHandler;
    H.del = me.DELETE as RouteHandler;
    H.preview = (await import("@/app/api/me/deletion-preview/route")).GET as RouteHandler;
    const deletion = await import("@/lib/services/account-deletion");
    restores.push(deletion.setReverificationCheck(async () => true));
    restores.push(deletion.setClerkUserDeleter(async () => undefined));
  });

  after(async () => {
    for (const r of restores.reverse()) r();
    await w?.db.storePurchase.deleteMany({});
    await w?.db.webhookEvent.deleteMany({ where: { provider: { in: ["app_store", "google_play", "effect"] } } });
    await w?.teardown();
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  let clock = T;
  afterEach(() => {
    clock = T;
    appleApi = null;
  });

  // ── Building blocks ──────────────────────────────────────────────────────────────────────────────────────────────
  const { storeTokenFor } = (() => {
    let load: typeof import("@/lib/billing/stores/token") | null = null;
    void import("@/lib/billing/stores/token").then((m) => (load = m));
    return { storeTokenFor: (ref: string) => load!.storeTokenFor(ref)! };
  })();
  const newId = () => `2${String(Date.now()).slice(-9)}${randomInt(100_000, 999_999)}`;
  const person = async () => {
    const u = await w.makeUser();
    return { ...u, token: storeTokenFor(u.ref) };
  };
  type Person = Awaited<ReturnType<typeof person>>;
  /** A purchase an hour ago by this member, as Apple would describe it. */
  const tx = (m: Pick<Person, "token">, over: TxOver = {}) => appleTx({ originalTransactionId: newId(), purchaseDate: T - HOUR, appAccountToken: m.token, ...over });
  const call = async (h: string, m: { id: bigint } | null, init: { method?: string; path: string; body?: unknown; headers?: Record<string, string> }): Promise<Answer> => {
    const viewer = m ? await w.viewerOf(m.id, new Date(clock)) : null;
    return w.call(H[h]!, viewer, { method: "POST", now: clock, ...init });
  };
  const postApple = (m: { id: bigint }, t: Json, by = chain) => call("apple", m, { path: "/api/billing/iap/apple", body: { signedTransaction: signStoreJws(by, t) } });
  const postGoogle = (m: { id: bigint }, productId: string, purchaseToken: string) => call("google", m, { path: "/api/billing/iap/google", body: { productId, purchaseToken } });
  const notifyApple = (type: string, t: Json, o: Parameters<typeof appleNotification>[3] = {}) => call("assn", null, { path: "/api/webhook/app-store", body: { signedPayload: appleNotification(chain, type, t, o).signedPayload } });
  const pushGoogle = (n: Json, o: Parameters<FakeGoogle["push"]>[1] = {}) => {
    const p = google.push(n, o);
    return call("rtdn", null, { path: "/api/webhook/google-play", body: p.body, headers: { authorization: p.authorization, "content-type": "application/json" } });
  };
  const iap = (a: Answer) => {
    assert.equal(a.res.status, 200, JSON.stringify(a.json));
    return ok(IapData).parse(a.json).data;
  };
  const errorOf = (a: Answer) => {
    const e = a.json.error as { code: string; details?: { reason?: string } };
    return [a.res.status, e.code, e.details?.reason ?? null];
  };
  const rowOf = (id: bigint) => w.db.user.findUniqueOrThrow({ where: { id } });
  const purchasesOf = (id: bigint) => w.db.storePurchase.findMany({ where: { userId: id }, orderBy: { createdAt: "asc" } });
  const viewOf = async (m: { id: bigint }) => {
    const a = await call("membership", m, { method: "GET", path: "/api/billing/membership" });
    return ok(MembershipView).parse(a.json).data;
  };

  // ── Apple ────────────────────────────────────────────────────────────────────────────────────────────────────────
  describe("App Store", () => {
    it("a purchase: recorded, on the row, claims synced and told to the member's devices; a replay changes nothing", async () => {
      const m = await person();
      const t = tx(m);
      w.emits.length = 0;
      const a = await postApple(m, t);
      const d = iap(a);
      assert.deepEqual(d.purchase, { store: "app_store", plan: "monthly", status: "active", result: "applied" });
      assert.deepEqual([d.entitlement.entitled, d.entitlement.managedBy, d.entitlement.priceCents, d.entitlement.planKey], [true, "app_store", null, "monthly"]);
      assert.deepEqual([d.membership.state, d.membership.managedBy, d.membership.actions.cancel], ["active", "app_store", false]);
      assert.deepEqual((a as unknown as { recorded: { claimsSyncs: bigint[] } }).recorded.claimsSyncs, [m.id]);
      assert.ok(w.emits.some((e) => e.event === "entitlement:changed" && e.targets[0]?.userRef === m.ref));
      const row = await rowOf(m.id);
      assert.deepEqual([row.subscriptionId, row.subscriptionProductId, row.billingProvider, row.plan], [`app_store:${t.originalTransactionId}`, "app_store:monthly", "app_store", "player"]);
      assert.equal(row.currentPeriodEnd!.getTime(), t.expiresDate);

      w.emits.length = 0;
      const again = await postApple(m, t);
      assert.equal(iap(again).purchase.result, "applied");
      assert.deepEqual(w.emits, []);
      assert.equal((await rowOf(m.id)).subscriptionSourceAt!.getTime(), row.subscriptionSourceAt!.getTime());
      assert.equal((await purchasesOf(m.id)).length, 1);
    });

    it("forged and foreign transactions are refused and write nothing", async () => {
      const m = await person();
      const t = tx(m);
      const before = await w.db.storePurchase.count();
      const refused = [400, "validation_failed", "purchase_invalid"];
      assert.deepEqual(errorOf(await postApple(m, t, testChain())), refused, "another root");
      const jws = signStoreJws(chain, t);
      const [h, , s] = jws.split(".") as [string, string, string];
      const swapped = `${h}.${Buffer.from(JSON.stringify({ ...t, productId: APPLE_PRODUCTS.lifetime })).toString("base64url")}.${s}`;
      assert.deepEqual(errorOf(await call("apple", m, { path: "/api/billing/iap/apple", body: { signedTransaction: swapped } })), refused, "changed after signing");
      assert.deepEqual(errorOf(await postApple(m, { ...t, bundleId: "com.example.other" })), refused, "another app's purchase");
      assert.deepEqual(errorOf(await postApple(m, { ...t, productId: "coaching.weekly" })), [400, "validation_failed", "purchase_product_unknown"]);
      assert.deepEqual(errorOf(await postApple(m, { ...t, environment: "Production" })), [400, "validation_failed", "purchase_wrong_environment"], "a live purchase on a test server");
      assert.deepEqual(errorOf(await postApple(m, { ...t, appAccountToken: undefined })), [409, "conflict", "purchase_unbound"]);
      assert.equal(await w.db.storePurchase.count(), before);
      assert.equal((await rowOf(m.id)).subscriptionId, null);
      const anon = await call("apple", null, { path: "/api/billing/iap/apple", body: { signedTransaction: jws } });
      assert.equal(anon.res.status, 401);
    });

    it("another member's transaction is refused before and after its buyer claimed it", async () => {
      const [a, b] = [await person(), await person()];
      const t = tx(a);
      assert.deepEqual(errorOf(await postApple(b, t)), [409, "conflict", "purchase_in_use"]);
      assert.equal(iap(await postApple(a, t)).purchase.result, "applied");
      assert.deepEqual(errorOf(await postApple(b, t)), [409, "conflict", "purchase_in_use"]);
      assert.equal((await rowOf(b.id)).subscriptionId, null);
    });

    it("a sandbox purchase on the live server is nobody's membership, except for the named review account", async () => {
      const [m, reviewer] = [await person(), await person()];
      await withEnv({ NEXT_PUBLIC_APP_ENV: "production", IAP_SANDBOX_USER_REFS: reviewer.ref }, async () => {
        assert.deepEqual(errorOf(await postApple(m, tx(m))), [400, "validation_failed", "purchase_wrong_environment"]);
        const quiet = await notifyApple("SUBSCRIBED", tx(m), { subtype: "INITIAL_BUY", status: 1 });
        assert.equal(quiet.res.status, 200);
        assert.equal((await rowOf(m.id)).subscriptionId, null);
        const t = tx(reviewer);
        assert.equal(iap(await postApple(reviewer, t)).purchase.result, "applied");
        clock = T + DAY;
        const ended = await notifyApple("EXPIRED", { ...t, signedDate: clock }, { subtype: "VOLUNTARY", status: 2, renewal: { signedDate: clock } });
        assert.equal(ended.res.status, 200);
        assert.equal((await rowOf(reviewer.id)).subscriptionStatus, "expired", "the claimed test purchase is followed");
        const live = await person();
        assert.equal(iap(await postApple(live, tx(live, { environment: "Production" }))).purchase.result, "applied");
      });
      assert.equal((await purchasesOf(m.id)).length, 0);
    });

    it("a saved transaction cannot start a membership a week later, and an old one says it is over", async () => {
      const m = await person();
      const t = tx(m, { plan: "yearly", purchaseDate: T - 10 * DAY });
      assert.deepEqual(errorOf(await postApple(m, t)), [409, "conflict", "purchase_stale"]);
      const old = await person();
      const spent = tx(old, { purchaseDate: T - 40 * DAY, signedDate: T - 60_000 });
      const d = iap(await postApple(old, spent));
      assert.deepEqual([d.purchase.result, d.entitlement.entitled], ["not_active", false]);
    });

    it("with the App Store Server API the server asks Apple instead of trusting the post", async () => {
      const m = await person();
      const t = tx(m, { plan: "yearly", purchaseDate: T - 10 * DAY });
      await withEnv({ APP_STORE_ISSUER_ID: "i", APP_STORE_KEY_ID: "k", APP_STORE_PRIVATE_KEY: testP256Pem() }, async () => {
        const answer = (over: Json, status: number) => () =>
          new Response(
            JSON.stringify({ data: [{ lastTransactions: [{ originalTransactionId: t.originalTransactionId, status, signedTransactionInfo: signStoreJws(chain, { ...t, ...over }), signedRenewalInfo: signStoreJws(chain, appleRenewal({ ...t, ...over })) }] }] }),
          );
        appleApi = answer({ revocationDate: T - DAY, revocationReason: 0, signedDate: T }, 5);
        const refunded = iap(await postApple(m, t));
        assert.deepEqual([refunded.purchase.status, refunded.purchase.result], ["cancelled", "not_active"], "the saved transaction hid a refund");
        const n = await person();
        const u = tx(n, { plan: "yearly", purchaseDate: T - 10 * DAY });
        appleApi = () => new Response(JSON.stringify({ data: [{ lastTransactions: [{ originalTransactionId: u.originalTransactionId, status: 1, signedTransactionInfo: signStoreJws(chain, { ...u, signedDate: T }), signedRenewalInfo: signStoreJws(chain, appleRenewal(u, { autoRenewStatus: 0 })) }] }] }));
        const d = iap(await postApple(n, u));
        assert.deepEqual([d.purchase.result, d.membership.state], ["applied", "cancelling"]);
      });
    });

    it("the life of a subscription through notifications: renewal, grace period, on hold, recovery, refund", async () => {
      const m = await person();
      const t = tx(m, { purchaseDate: T - 30 * DAY, signedDate: T - 60_000 });
      const end = Number(t.expiresDate);
      iap(await postApple(m, t));
      const say = async (at: number, type: string, over: Json, o: Parameters<typeof appleNotification>[3]) => {
        clock = at;
        const r = await notifyApple(type, { ...t, signedDate: at, ...over }, { ...o, renewal: { signedDate: at, ...o?.renewal } });
        assert.equal(r.res.status, 200, JSON.stringify(r.json));
        const row = await rowOf(m.id);
        const v = await w.viewerOf(m.id, new Date(at));
        return { status: row.subscriptionStatus, end: row.currentPeriodEnd!.getTime(), member: v.entitlement.member, issue: v.entitlement.paymentIssue?.state ?? null };
      };
      const renewed = { transactionId: newId(), purchaseDate: end, expiresDate: end + 31 * DAY };
      assert.deepEqual(await say(end, "DID_RENEW", renewed, { status: 1 }), { status: "active", end: end + 31 * DAY, member: true, issue: null });

      const end2 = end + 31 * DAY;
      const grace = end2 + 16 * DAY;
      const failed = await say(end2 + HOUR, "DID_FAIL_TO_RENEW", renewed, { subtype: "GRACE_PERIOD", status: 4, renewal: { gracePeriodExpiresDate: grace, isInBillingRetryPeriod: true, expirationIntent: 2 } });
      assert.deepEqual(failed, { status: "past_due", end: grace, member: true, issue: "banner" });

      const held = await say(grace + HOUR, "GRACE_PERIOD_EXPIRED", renewed, { status: 3, renewal: { isInBillingRetryPeriod: true, expirationIntent: 2 } });
      assert.deepEqual([held.status, held.end, held.member], ["past_due", end2, false], "billing retry gives no access");
      assert.deepEqual(errorOf(await call("checkout", m, { path: "/api/checkout", body: { plan: "monthly", source: "pricing" }, headers: { "idempotency-key": randomUUID() } })).slice(0, 2), [409, "already_subscribed"], "Apple may still collect it");

      const back = { transactionId: newId(), purchaseDate: grace + DAY, expiresDate: grace + 32 * DAY };
      const recovered = await say(grace + DAY, "DID_RENEW", back, { subtype: "BILLING_RECOVERY", status: 1 });
      assert.deepEqual(recovered, { status: "active", end: grace + 32 * DAY, member: true, issue: null });

      // Late: the hold's notification again, with a new id, after the recovery.
      const late = await say(grace + 2 * HOUR, "GRACE_PERIOD_EXPIRED", { ...renewed, signedDate: grace + 2 * HOUR }, { status: 3 });
      assert.equal(late.status, "active", "an older statement never undoes a newer one");

      const refunded = await say(grace + 3 * DAY, "REFUND", { ...back, revocationDate: grace + 3 * DAY, revocationReason: 1 }, { status: 5 });
      assert.deepEqual([refunded.status, refunded.member], ["cancelled", false]);
      assert.ok(await w.db.auditLog.findFirst({ where: { action: "billing.store_refund", actorUserId: m.id } }));
      const replay = await postApple(m, { ...t, ...back, signedDate: grace + DAY });
      assert.equal(iap(replay).entitlement.entitled, false, "the refunded transaction posted again");
    });

    it("cancelled in the App Store: access to the period's end, then over, and it can be started again", async () => {
      const m = await person();
      const t = tx(m);
      iap(await postApple(m, t));
      await notifyApple("DID_CHANGE_RENEWAL_STATUS", { ...t, signedDate: T }, { subtype: "AUTO_RENEW_DISABLED", status: 1, renewal: { autoRenewStatus: 0, signedDate: T } });
      assert.deepEqual([(await viewOf(m)).state, (await viewOf(m)).cancelAtPeriodEnd], ["cancelling", true]);
      clock = Number(t.expiresDate) + HOUR;
      await notifyApple("EXPIRED", { ...t, signedDate: clock }, { subtype: "VOLUNTARY", status: 2, renewal: { autoRenewStatus: 0, expirationIntent: 1, signedDate: clock } });
      const v = await viewOf(m);
      assert.deepEqual([v.state, v.actions.renew], ["expired", true]);
      assert.ok((await rowOf(m.id)).membershipEndedAt);
    });

    it("webhook: Apple's signature or nothing; another app; a duplicate; an unknown type", async () => {
      const m = await person();
      const t = tx(m);
      const events = () => w.db.webhookEvent.count({ where: { provider: "app_store" } });
      const before = await events();
      const post = (signedPayload: unknown) => call("assn", null, { path: "/api/webhook/app-store", body: { signedPayload } });
      assert.equal((await post(appleNotification(testChain(), "SUBSCRIBED", t, { status: 1 }).signedPayload)).res.status, 401, "signed by someone else");
      assert.equal((await post(appleNotification(chain, "SUBSCRIBED", t, { status: 1, innerChain: testChain() }).signedPayload)).res.status, 401, "a forged part inside");
      assert.equal((await post(appleNotification(chain, "SUBSCRIBED", t, { status: 1, data: { bundleId: "com.example.other" } }).signedPayload)).res.status, 400);
      assert.equal((await post("x")).res.status, 401);
      assert.equal((await post(undefined)).res.status, 400);
      assert.equal(await events(), before, "nothing was written");

      const n = appleNotification(chain, "SUBSCRIBED", t, { subtype: "INITIAL_BUY", status: 1 });
      assert.deepEqual((await post(n.signedPayload)).json.data, { received: true, duplicate: false });
      assert.deepEqual((await post(n.signedPayload)).json.data, { received: true, duplicate: true });
      const ev = await w.db.webhookEvent.findUniqueOrThrow({ where: { provider_eventId: { provider: "app_store", eventId: n.uuid } } });
      assert.equal(JSON.stringify(ev.payload).includes("eyJ"), false, "no signed payload is kept");
      assert.equal((await notifyApple("TEST", t, { data: { signedTransactionInfo: undefined, signedRenewalInfo: undefined } })).res.status, 200);
      assert.equal((await notifyApple("SOMETHING_NEW", t, { status: 1 })).res.status, 200);
    });

    it("a notification before the app's request waits for its member; a refresh claims it", async () => {
      const m = await person();
      const t = tx(m);
      await notifyApple("SUBSCRIBED", t, { subtype: "INITIAL_BUY", status: 1 });
      assert.equal((await rowOf(m.id)).subscriptionId, null);
      const stored = await w.db.storePurchase.findUniqueOrThrow({ where: { store_purchaseKey: { store: "app_store", purchaseKey: String(t.originalTransactionId) } } });
      assert.equal(stored.userId, null);
      const r = await call("refresh", m, { path: "/api/billing/refresh", body: {} });
      const d = (r.json as { data: { refreshed: boolean; membership: { managedBy: string }; entitlement: { entitled: boolean } } }).data;
      assert.deepEqual([d.refreshed, d.membership.managedBy, d.entitlement.entitled], [true, "app_store", true], JSON.stringify(r.json));
    });

    it("the buyer moves the subscription to another account by buying its next period there", async () => {
      const [a, b] = [await person(), await person()];
      const t = tx(a, { purchaseDate: T - 30 * DAY, signedDate: T - HOUR });
      iap(await postApple(a, t));
      clock = Number(t.expiresDate) + HOUR;
      const next = { ...t, transactionId: newId(), purchaseDate: clock - 60_000, expiresDate: clock + 31 * DAY, signedDate: clock, appAccountToken: b.token };
      assert.equal(iap(await postApple(b, next)).purchase.result, "applied");
      const [rowA, rowB] = [await rowOf(a.id), await rowOf(b.id)];
      assert.deepEqual([rowA.subscriptionId, rowA.subscriptionStatus], [`app_store:moved:${a.id}`, "expired"]);
      assert.equal(rowB.subscriptionId, `app_store:${t.originalTransactionId}`);
    });

    it("lifetime: no end, nothing to cancel; a refund ends it", async () => {
      const m = await person();
      const t = tx(m, { plan: "lifetime" });
      const d = iap(await postApple(m, t));
      assert.deepEqual([d.membership.state, d.entitlement.planKey, d.entitlement.currentPeriodEnd], ["lifetime", "lifetime", null]);
      assert.deepEqual(errorOf(await call("checkout", m, { path: "/api/checkout", body: { plan: "monthly", source: "pricing" }, headers: { "idempotency-key": randomUUID() } })).slice(0, 2), [409, "already_subscribed"]);
      await notifyApple("REFUND", { ...t, signedDate: T, revocationDate: T, revocationReason: 0 });
      assert.equal((await w.viewerOf(m.id)).entitlement.member, false);
    });

    it("two requests and a notification at the same time end in one record and one membership", async () => {
      const m = await person();
      const t = tx(m);
      const post = (h: string, path: string, body: Json) => H[h]!(request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }), noParams());
      const buy = () => post("apple", "/api/billing/iap/apple", { signedTransaction: signStoreJws(chain, t) });
      const told = () => post("assn", "/api/webhook/app-store", { signedPayload: appleNotification(chain, "SUBSCRIBED", t, { subtype: "INITIAL_BUY", status: 1 }).signedPayload });
      // One set of route seams for all of them: `call` installs its own, which does not nest.
      const seams = installTestDeps({ env: { ...process.env, ROUTE_VALIDATE_RESPONSES: "1" }, userId: "u", viewer: await w.viewerOf(m.id), clock: T });
      try {
        const all = await Promise.all([buy(), told(), buy(), told(), buy()]);
        for (const res of all) assert.equal(res.status, 200, await res.clone().text());
        for (let i = 0; i < seams.recorded.afterTasks.length; i++) await seams.recorded.afterTasks[i]!();
      } finally {
        seams.restore();
      }
      assert.equal((await purchasesOf(m.id)).length, 1);
      assert.equal((await rowOf(m.id)).subscriptionId, `app_store:${t.originalTransactionId}`);
    });

    it("the free trial: a trial state, the ledger, no second trial on the web; a repeat is only noted", async () => {
      const m = await person();
      const t = tx(m, { offerType: 1, offerDiscountType: "FREE_TRIAL", expiresDate: T - HOUR + 7 * DAY, price: 0 });
      const d = iap(await postApple(m, t));
      assert.deepEqual([d.membership.state, d.entitlement.trial.active], ["trial", true]);
      const { checkTrialLedger } = await import("@/lib/billing/trial-ledger");
      assert.equal((await checkTrialLedger(w.db as never, { email: m.email, handles: [] })).hit, true);
      assert.equal((await w.db.auditLog.count({ where: { action: "billing.store_trial_repeat", actorUserId: m.id } })), 0);
      const second = tx(m, { offerType: 1, offerDiscountType: "FREE_TRIAL", purchaseDate: T - 60_000, expiresDate: T + 7 * DAY, price: 0 });
      iap(await postApple(m, second));
      assert.equal((await w.db.auditLog.count({ where: { action: "billing.store_trial_repeat", actorUserId: m.id } })), 1);
    });
  });

  // ── Google ───────────────────────────────────────────────────────────────────────────────────────────────────────
  describe("Google Play", () => {
    const token = () => `tok.${randomBytes(24).toString("base64url")}`;
    const iso = (ms: number) => new Date(ms).toISOString();
    const sub = (m: Pick<Person, "token">, over: Json = {}, item: Json = {}) =>
      playSubscription({ startTime: iso(T - HOUR), externalAccountIdentifiers: { obfuscatedExternalAccountId: m.token }, ...over }, { expiryTime: iso(T + 30 * DAY), ...item });

    it("a purchase: read from Google, on the row, acknowledged once; the token is stored sealed only", async () => {
      const m = await person();
      const k = token();
      google.purchases.set(k, sub(m));
      const d = iap(await postGoogle(m, "coaching", k));
      assert.deepEqual(d.purchase, { store: "google_play", plan: "monthly", status: "active", result: "applied" });
      assert.deepEqual(google.acknowledged.filter((x) => x === k), [k]);
      const [p] = await purchasesOf(m.id);
      assert.ok(p!.acknowledgedAt);
      assert.equal(JSON.stringify({ ...p, tokenEnc: null }, (_, v) => (typeof v === "bigint" ? String(v) : v)).includes(k), false);
      assert.equal(Buffer.from(p!.tokenEnc!).includes(Buffer.from(k)), false);
      iap(await postGoogle(m, "coaching", k));
      assert.equal(google.acknowledged.filter((x) => x === k).length, 1);
    });

    it("pending: nothing is given or written until Google has the money", async () => {
      const m = await person();
      const k = token();
      google.purchases.set(k, sub(m, { subscriptionState: "SUBSCRIPTION_STATE_PENDING" }));
      const d = iap(await postGoogle(m, "coaching", k));
      assert.deepEqual([d.purchase.result, d.entitlement.entitled], ["pending", false]);
      assert.equal((await purchasesOf(m.id)).length, 0);
      google.purchases.set(k, sub(m));
      const r = await pushGoogle({ subscriptionNotification: { version: "1.0", notificationType: 4, purchaseToken: k } });
      assert.equal(r.res.status, 200);
      assert.equal(google.acknowledged.includes(k), false, "unclaimed: not acknowledged, so Google would refund it");
      assert.equal(iap(await postGoogle(m, "coaching", k)).purchase.result, "applied");
      assert.equal(google.acknowledged.includes(k), true);
    });

    it("unknown tokens, products and other members' purchases are refused; Google down is a retryable 502", async () => {
      const [m, other] = [await person(), await person()];
      const k = token();
      assert.deepEqual(errorOf(await postGoogle(m, "coaching", k)), [400, "validation_failed", "purchase_invalid"]);
      assert.deepEqual(errorOf(await postGoogle(m, "coaching_weekly", k)), [400, "validation_failed", "purchase_product_unknown"]);
      google.purchases.set(k, sub(other));
      assert.deepEqual(errorOf(await postGoogle(m, "coaching", k)), [409, "conflict", "purchase_in_use"]);
      google.purchases.set(k, sub(m, { testPurchase: undefined }));
      assert.deepEqual(errorOf(await postGoogle(m, "coaching", k)), [400, "validation_failed", "purchase_wrong_environment"], "a live purchase on a test server");
      google.purchases.set(k, 503);
      const down = await postGoogle(m, "coaching", k);
      assert.deepEqual(errorOf(down).slice(0, 2), [502, "upstream_unavailable"]);
      assert.doesNotMatch(JSON.stringify(down.json), /tok\./);
    });

    it("the push is believed only with Google's own token; its content is read from Google", async () => {
      const m = await person();
      const k = token();
      google.purchases.set(k, sub(m));
      iap(await postGoogle(m, "coaching", k));
      const n = { subscriptionNotification: { version: "1.0", notificationType: 13, purchaseToken: k } };
      assert.equal((await pushGoogle(n, { claims: { aud: "https://evil.test" } })).res.status, 401);
      assert.equal((await pushGoogle(n, { claims: { email: "someone@evil.iam.gserviceaccount.com" } })).res.status, 401);
      assert.equal((await pushGoogle(n, { claims: { exp: Math.floor(T / 1000) - 3600 } })).res.status, 401);
      assert.equal((await call("rtdn", null, { path: "/api/webhook/google-play", body: google.push(n).body, headers: { "content-type": "application/json" } })).res.status, 401);
      assert.equal((await pushGoogle(n)).res.status, 200, "it says EXPIRED …");
      assert.equal((await rowOf(m.id)).subscriptionStatus, "active", "… but Google says active");
      assert.equal((await pushGoogle(n, { packageName: "com.example.other" })).res.status, 200, "another app: dropped");
      const one = await pushGoogle(n, { messageId: "m-dup-1" });
      const two = await pushGoogle(n, { messageId: "m-dup-1" });
      assert.deepEqual([(one.json.data as Json).duplicate, (two.json.data as Json).duplicate], [false, true]);
    });

    it("grace period, account hold, recovery, cancel and expiry", async () => {
      const m = await person();
      const k = token();
      google.purchases.set(k, sub(m));
      iap(await postGoogle(m, "coaching", k));
      const now = async (state: string, over: Json = {}, item: Json = {}) => {
        google.purchases.set(k, sub(m, { subscriptionState: `SUBSCRIPTION_STATE_${state}`, ...over }, item));
        assert.equal((await pushGoogle({ subscriptionNotification: { version: "1.0", notificationType: 5, purchaseToken: k } })).res.status, 200);
        const v = await w.viewerOf(m.id);
        return [(await rowOf(m.id)).subscriptionStatus, v.entitlement.member];
      };
      assert.deepEqual(await now("IN_GRACE_PERIOD"), ["past_due", true]);
      assert.deepEqual(await now("ON_HOLD", {}, { expiryTime: iso(Date.now() - 1_000) }), ["on_hold", false]);
      assert.deepEqual(await now("ACTIVE"), ["active", true]);
      assert.deepEqual(await now("CANCELED", { canceledStateContext: { userInitiatedCancellation: {} } }, { autoRenewingPlan: { autoRenewEnabled: false } }), ["active", true]);
      assert.equal((await viewOf(m)).state, "cancelling");
      assert.deepEqual(await now("EXPIRED", {}, { expiryTime: iso(Date.now() - 1_000), autoRenewingPlan: { autoRenewEnabled: false } }), ["expired", false]);
    });

    it("a plan change is a new token that replaces the old one; a voided order ends it, an earlier order does not", async () => {
      const m = await person();
      const [k1, k2] = [token(), token()];
      google.purchases.set(k1, sub(m));
      iap(await postGoogle(m, "coaching", k1));
      google.purchases.set(k2, sub(m, { linkedPurchaseToken: k1, latestOrderId: "GPA.2" }, { offerDetails: { basePlanId: "yearly" }, latestSuccessfulOrderId: "GPA.2", expiryTime: iso(T + 365 * DAY) }));
      const d = iap(await postGoogle(m, "coaching", k2));
      assert.deepEqual([d.purchase.plan, d.purchase.result, d.membership.state], ["yearly", "applied", "active_yearly"]);
      assert.deepEqual((await purchasesOf(m.id)).map((p) => [p.planKey, p.status, p.rawStatus === "replaced"]).sort(), [["monthly", "expired", true], ["yearly", "active", false]]);
      const voided = (orderId: string) => pushGoogle({ voidedPurchaseNotification: { purchaseToken: k2, orderId, productType: 1, refundType: 1 } });
      assert.equal((await voided("GPA.1")).res.status, 200);
      assert.equal((await rowOf(m.id)).subscriptionStatus, "active", "an earlier period's refund");
      assert.equal((await voided("GPA.2")).res.status, 200);
      assert.equal((await rowOf(m.id)).subscriptionStatus, "cancelled");
      assert.equal(iap(await postGoogle(m, "coaching", k2)).entitlement.entitled, false, "a refund is final");
    });

    it("lifetime: a one-time product, acknowledged as one", async () => {
      const m = await person();
      const k = token();
      google.purchases.set(k, playProduct({ obfuscatedExternalAccountId: m.token, purchaseTimeMillis: String(T - HOUR) }));
      const d = iap(await postGoogle(m, "coaching_lifetime", k));
      assert.deepEqual([d.purchase.plan, d.membership.state], ["lifetime", "lifetime"]);
      assert.equal(google.acknowledged.includes(k), true);
    });
  });

  // ── Together with the web's billing ──────────────────────────────────────────────────────────────────────────────
  describe("with a web membership", () => {
    /** The web provider's own webhook about `snapshot`, as it is now. */
    const webEvent = async (type: string, snapshot: SubscriptionSnapshot) => {
      const d = w.signed(type, { kind: "subscription", snapshot: { ...snapshot, providerTime: new Date() }, paymentFailed: false }, { id: `msg_${randomUUID()}` });
      const r = await call("web", null, { path: "/api/webhook/billing", body: d.body, headers: d.headers });
      assert.equal(r.res.status, 200, JSON.stringify(r.json));
    };
    const sees = async (m: { id: bigint }) => (await rowOf(m.id)).subscriptionId;

    it("a live web subscription keeps the row; the store purchase takes over when it ends", async () => {
      const m = await w.member({ plan: "monthly" });
      const t = tx({ token: storeTokenFor(m.ref) });
      const d = iap(await postApple(m, t));
      assert.deepEqual([d.purchase.result, d.membership.managedBy, d.entitlement.entitled], ["beside_web", "web", true]);
      assert.equal(await sees(m), m.subscriptionId);
      assert.ok(await w.db.auditLog.findFirst({ where: { action: "billing.store_purchase_beside", actorUserId: m.id } }), "the member pays twice: noted");
      iap(await postApple(m, t));
      assert.equal(await w.db.auditLog.count({ where: { action: "billing.store_purchase_beside", actorUserId: m.id } }), 1);

      const preview = ok(DeletionPreview).parse((await call("preview", m, { method: "GET", path: "/api/me/deletion-preview" })).json).data;
      assert.deepEqual([preview.membership.active, preview.membership.managedBy], [true, "app_store"], "deleting would cancel the web one only");

      // The web one ends (support refunded it at once); its own webhook writes the row, the fan-out hands it over.
      w.provider.clock.now = new Date();
      await w.provider.cancelNow(m.subscriptionId);
      await webEvent("subscription.revoked", await w.provider.retrieveSubscription(m.subscriptionId));
      assert.equal(await sees(m), `app_store:${t.originalTransactionId}`);
      assert.equal((await w.viewerOf(m.id)).entitlement.member, true);
    });

    it("a store lifetime takes the row, and the web subscription is ended at its period end, once", async () => {
      const m = await w.member({ plan: "yearly", periodEndDays: 200 });
      const t = tx({ token: storeTokenFor(m.ref) }, { plan: "lifetime" });
      w.provider.failNext("scheduleCancel", "unavailable", 1);
      const d = iap(await postApple(m, t));
      assert.deepEqual([d.purchase.result, d.membership.managedBy], ["applied", "app_store"]);
      assert.equal(w.state.subscriptions.get(m.subscriptionId)!.cancelAtPeriodEnd, false, "the provider was down");

      const { storePurchases } = await import("@/lib/cron/tasks/store-purchases");
      const run = () => storePurchases.run({ now: new Date(), clock: () => Date.now(), sleep: async () => undefined, after: (f) => void f(), deadlineMs: Date.now() + 60_000 });
      const first = await run();
      assert.ok(first.detail!.webEnded! >= 1, JSON.stringify(first));
      assert.equal(w.state.subscriptions.get(m.subscriptionId)!.cancelAtPeriodEnd, true);
      const mark = w.state.calls.length;
      await run();
      assert.deepEqual(w.requestsSince(mark).filter((c) => c.args.includes(m.subscriptionId)), []);

      // Its webhooks no longer touch the member's row.
      const { applySubscriptionSnapshot } = await import("@/lib/billing/entitlement");
      const out = await applySubscriptionSnapshot(await w.provider.retrieveSubscription(m.subscriptionId), { source: "webhook", userId: m.id }, { afterApplied: () => undefined });
      assert.notEqual(out.status, "applied");
      assert.equal(await sees(m), `app_store:${t.originalTransactionId}`);
    });

    it("the web subscription's own webhook beside a store lifetime: ended there, and no order is looked up", async () => {
      const m = await w.member({ plan: "monthly" });
      const t = tx({ token: storeTokenFor(m.ref) }, { plan: "lifetime" });
      const { recordPurchase, projectOwners } = await import("@/lib/billing/stores/purchases.server");
      const { appleFacts, AppleTransaction, readApple } = await import("@/lib/billing/stores/apple/map");
      const { appStoreConfig } = await import("@/lib/billing/stores/config");
      const facts = appleFacts(appStoreConfig()!, readApple(AppleTransaction, t), new Date());
      // Recorded and projected, but the follow-up never ran (the process died).
      await projectOwners((await recordPurchase({ facts, claim: { userId: m.id, userRef: m.ref }, now: new Date() }))!, { now: new Date(), source: "api" });
      const sub = await w.provider.retrieveSubscription(m.subscriptionId);
      const mark = w.state.calls.length;
      await webEvent("subscription.updated", sub);
      const methods = w.requestsSince(mark).map((c) => c.method);
      assert.equal(methods.includes("retrieveOrder"), false, methods.join(","));
      assert.equal(methods.includes("scheduleCancel"), true, methods.join(","));
      assert.equal(await sees(m), `app_store:${t.originalTransactionId}`);
    });

    it("an ended web membership gives way to a store purchase, and a new web one takes the row back later", async () => {
      const m = await w.member({ status: "expired", periodEndDays: -1 });
      const t = tx({ token: storeTokenFor(m.ref) });
      assert.equal(iap(await postApple(m, t)).purchase.result, "applied");
      assert.equal((await rowOf(m.id)).billingCustomerId, m.customerId, "the web customer stays");
      clock = Number(t.expiresDate) + HOUR;
      await notifyApple("EXPIRED", { ...t, signedDate: clock }, { subtype: "VOLUNTARY", status: 2, renewal: { signedDate: clock } });
      const at = new Date(clock + HOUR);
      const next = { ...(await w.provider.retrieveSubscription(m.subscriptionId)), subscriptionId: `sub_new_${m.id}`, status: "active" as const, cancelAtPeriodEnd: false, createdAt: at, currentPeriodStart: at, currentPeriodEnd: new Date(at.getTime() + 30 * DAY), providerTime: at };
      const { applySubscriptionSnapshot } = await import("@/lib/billing/entitlement");
      const out = await applySubscriptionSnapshot(next, { source: "webhook", userId: m.id, now: at }, { afterApplied: () => undefined });
      assert.equal(out.status, "applied");
      const row = await rowOf(m.id);
      assert.deepEqual([row.subscriptionId, row.billingProvider === "app_store"], [next.subscriptionId, false]);
    });
  });

  // ── What the web does for a store member ─────────────────────────────────────────────────────────────────────────
  describe("a store member on the web", () => {
    it("cancel, switch, card, checkout: refused with the store's name; nothing reaches the web provider", async () => {
      const m = await person();
      iap(await postApple(m, tx(m)));
      const mark = w.state.calls.length;
      const idem = () => ({ "idempotency-key": randomUUID() });
      const refusals = [
        await call("cancel", m, { path: "/api/subscription/cancel", body: { feedback: "other", offerShown: "none" }, headers: idem() }),
        await call("changePlan", m, { path: "/api/subscription/change-plan", body: { plan: "yearly" }, headers: idem() }),
        await call("card", m, { path: "/api/subscription/payment-method", body: {}, headers: idem() }),
      ];
      for (const r of refusals) assert.equal(r.res.status, 409, JSON.stringify(r.json));
      assert.match(JSON.stringify(refusals.map((r) => r.json)), /managed_by_store/);
      for (const plan of ["monthly", "lifetime"]) {
        const r = await call("checkout", m, { path: "/api/checkout", body: { plan, source: "pricing" }, headers: idem() });
        assert.deepEqual(errorOf(r).slice(0, 2), [409, "already_subscribed"], plan);
      }
      assert.deepEqual(w.requestsSince(mark), []);
    });

    it("/api/me carries the store token (always the same) and who bills; the reconcile of the web leaves the row alone", async () => {
      const m = await person();
      const get = async () => ok(MeData).parse((await call("me", m, { method: "GET", path: "/api/me" })).json).data;
      const before = await get();
      assert.deepEqual([before.user.storeToken, before.entitlement.managedBy], [m.token, undefined]);
      iap(await postApple(m, tx(m)));
      const after = await get();
      assert.deepEqual([after.user.storeToken, after.entitlement.managedBy], [m.token, "app_store"]);
      const { RECONCILE_CANDIDATES_SQL } = await import("@/lib/cron/tasks/membership-reconcile");
      await w.db.user.update({ where: { id: m.id }, data: { billingCheckedAt: null, subscriptionUpdatedAt: new Date(T - 9 * DAY) } });
      const ids = await w.db.$queryRawUnsafe<{ id: bigint }[]>(RECONCILE_CANDIDATES_SQL.replace("LIMIT $1", "LIMIT 100000"));
      assert.equal(ids.some((r) => BigInt(r.id) === m.id), false);
    });

    it("deleting the account: the store goes on billing and the dialog knows; the purchase stays without the member and can be used again", async () => {
      const m = await person();
      await w.db.user.update({ where: { id: m.id }, data: { username: `del_${m.id}`, usernameKey: `del_${m.id}` } });
      const t = tx(m);
      iap(await postApple(m, t));
      const unclaimed = tx(m);
      await notifyApple("SUBSCRIBED", unclaimed, { subtype: "INITIAL_BUY", status: 1 });
      const p = ok(DeletionPreview).parse((await call("preview", m, { method: "GET", path: "/api/me/deletion-preview" })).json).data;
      assert.deepEqual([p.membership.active, p.membership.managedBy], [true, "app_store"]);
      const bad = await call("del", m, { method: "DELETE", path: "/api/me", body: { confirm: `del_${m.id}`, appleAuthorizationCode: "has space" } });
      assert.equal(bad.res.status, 400);
      assert.equal(JSON.stringify(bad.json).includes("confirm_mismatch"), false);
      await withEnv({ APPLE_SIGNIN_CLIENT_ID: TEST_BUNDLE, APPLE_SIGNIN_TEAM_ID: "T", APPLE_SIGNIN_KEY_ID: "K", APPLE_SIGNIN_PRIVATE_KEY: testP256Pem() }, async () => {
        const r = await call("del", m, { method: "DELETE", path: "/api/me", body: { confirm: `del_${m.id}`, appleAuthorizationCode: "c.0de" } });
        assert.equal(r.res.status, 200, JSON.stringify(r.json));
      });
      assert.deepEqual(appleIdCalls, ["/auth/token c.0de", "/auth/revoke r1"]);
      const deletion = await w.db.accountDeletion.findFirstOrThrow({ where: { posthogDistinctId: m.ref } });
      const steps = deletion.steps as Record<string, { status: string }>;
      assert.deepEqual([steps.billing_cancel!.status, deletion.billingSubscriptionId], ["skipped", null]);
      const left = await w.db.storePurchase.findMany({ where: { accountToken: m.token } });
      assert.equal(left.length, 2);
      for (const row of left) assert.deepEqual([row.userId, row.releasedAt !== null], [null, true]);

      const again = await person();
      assert.equal(iap(await postApple(again, t)).purchase.result, "applied", "the same buyer's next account");
      await w.db.job.deleteMany({ where: { dedupeKey: `purge:${deletion.id}` } });
      await w.db.accountDeletion.delete({ where: { id: deletion.id } });
    });

    it("the daily task: asks Google, acknowledges what is left, and ends what nobody renewed", async () => {
      const [g, a] = [await person(), await person()];
      const k = `tok.${randomBytes(24).toString("base64url")}`;
      const s = playSubscription({ startTime: new Date(T - HOUR).toISOString(), externalAccountIdentifiers: { obfuscatedExternalAccountId: g.token } }, { expiryTime: new Date(T + DAY).toISOString() });
      google.purchases.set(k, s);
      iap(await postGoogle(g, "coaching", k));
      await w.db.storePurchase.updateMany({ where: { userId: g.id }, data: { acknowledgedAt: null } });
      google.purchases.set(k, { ...s, acknowledgementState: "ACKNOWLEDGEMENT_STATE_PENDING", subscriptionState: "SUBSCRIPTION_STATE_ON_HOLD" });
      const t = tx(a);
      iap(await postApple(a, t));
      const { storePurchases } = await import("@/lib/cron/tasks/store-purchases");
      const later = Number(t.expiresDate) + 4 * DAY;
      const oldRing = process.env.ACCOUNT_DATA_KEYS!;
      const syncs: bigint[] = [];
      const pending: (() => unknown)[] = [];
      const deps = installTestDeps({ overrides: { syncClaims: async (id: bigint) => void syncs.push(id) } });
      // The sealing key was rotated: the new one first, the old one still in the ring.
      process.env.ACCOUNT_DATA_KEYS = `t2:${randomBytes(32).toString("base64")},${oldRing}`;
      try {
        const r = await storePurchases.run({ now: new Date(later), clock: () => Date.now(), sleep: async () => undefined, after: (f) => void pending.push(f), deadlineMs: Date.now() + 60_000 });
        assert.equal(r.detail!.failed, 0, JSON.stringify(r));
        assert.equal(r.detail!.problems, 0);
      } finally {
        deps.restore();
        process.env.ACCOUNT_DATA_KEYS = oldRing;
      }
      assert.equal((await rowOf(g.id)).subscriptionStatus, "on_hold");
      const [kept] = await purchasesOf(g.id);
      assert.ok(kept!.acknowledgedAt);
      assert.equal(sealedKid(kept!.tokenEnc!), "t2", "sealed again with the new key, so the old one can leave the ring");
      const [p] = await purchasesOf(a.id);
      assert.deepEqual([p!.status, p!.rawStatus, (await rowOf(a.id)).subscriptionStatus], ["expired", "unconfirmed", "expired"]);
      // The renewal's notification arrives after all.
      clock = later;
      await notifyApple("DID_RENEW", { ...t, transactionId: newId(), purchaseDate: Number(t.expiresDate), expiresDate: Number(t.expiresDate) + 31 * DAY, signedDate: later }, { status: 1, renewal: { signedDate: later } });
      assert.equal((await rowOf(a.id)).subscriptionStatus, "active");
    });
  });

  // ── The switch ───────────────────────────────────────────────────────────────────────────────────────────────────
  it("switched off: 503 from the four routes, no token, no store statement, and web billing as it was", async () => {
    const m = await person();
    const t = tx(m);
    const web = await w.member({ plan: "monthly" });
    const before = await w.db.storePurchase.count();
    await withEnv({ BILLING_STORE_PURCHASES: undefined }, async () => {
      for (const r of [
        await postApple(m, t),
        await postGoogle(m, "coaching", "tok.0123456789"),
        await notifyApple("SUBSCRIBED", t, { status: 1 }),
        await pushGoogle({ testNotification: { version: "1.0" } }),
      ]) {
        assert.deepEqual(errorOf(r).slice(0, 2), [503, "not_configured"]);
      }
      const me = ok(MeData).parse((await call("me", web, { method: "GET", path: "/api/me" })).json).data;
      assert.equal("storeToken" in me.user, false);
      assert.equal("managedBy" in me.entitlement, false);
      const v = await viewOf(web);
      assert.deepEqual([v.state, v.managedBy, v.plan.priceCents, v.actions.cancel, v.actions.portal], ["active", "web", 500, true, true]);
      const { storePurchases } = await import("@/lib/cron/tasks/store-purchases");
      assert.deepEqual(await storePurchases.run({ now: new Date(), clock: () => Date.now(), sleep: async () => undefined, after: () => undefined, deadlineMs: Date.now() + 1_000 }), { count: 0, detail: { disabled: 1 } });
      const r = await call("refresh", web, { path: "/api/billing/refresh", body: {} });
      assert.equal(r.res.status, 200);
    });
    assert.equal(await w.db.storePurchase.count(), before);
  });

  it("a half-set configuration answers 503, never a guess", async () => {
    const m = await person();
    await withEnv({ APP_STORE_KEY_ID: "only-this" }, async () => assert.deepEqual(errorOf(await postApple(m, tx(m))).slice(0, 2), [503, "not_configured"]));
    await withEnv({ ACCOUNT_DATA_KEYS: undefined }, async () => assert.deepEqual(errorOf(await postGoogle(m, "coaching", "tok.0123456789")).slice(0, 2), [503, "not_configured"]));
  });
});

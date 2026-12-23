import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { describe, it } from "node:test";
import { BillingConfigError, BillingProviderError, WebhookVerificationError } from "../types";
import { polarBaseOverride, polarConfig, polarServer } from "./env";
import { createPolarProviderFromConfig, withCheckoutIdPlaceholder } from "./index";
import { POLAR_API_VERSION } from "./info";
import { PAST_DUE_GRACE_DAYS, mapOrder, mapStatus, mapSubscription } from "./map";
import { keysOfSecret, mapPolarEvent, trimPolarPayload, verifyPolarWebhook } from "./webhook";

const DAY = 86_400_000;

describe("polar env (fail closed)", () => {
  it("requires POLAR_SERVER to match the app env", () => {
    assert.equal(polarServer({ POLAR_SERVER: "sandbox", APP_ENV: "dev" }), "sandbox");
    assert.equal(polarServer({ POLAR_SERVER: "production", APP_ENV: "production" }), "production");
    assert.throws(() => polarServer({ POLAR_SERVER: "sandbox", APP_ENV: "production" }), BillingConfigError);
    assert.throws(() => polarServer({ POLAR_SERVER: "sandbox", NEXT_PUBLIC_APP_ENV: "production" }), BillingConfigError);
    assert.throws(() => polarServer({ POLAR_SERVER: "production", APP_ENV: "dev" }), BillingConfigError);
    assert.throws(() => polarServer({ POLAR_SERVER: "production" }), BillingConfigError);
    assert.throws(() => polarServer({}), BillingConfigError);
  });

  it("allows the base-URL override only in a test build, only on loopback http", () => {
    assert.equal(polarBaseOverride({ POLAR_API_BASE_URL: "http://127.0.0.1:4010/polar/", APP_ENV: "test" }), "http://127.0.0.1:4010/polar");
    assert.throws(() => polarBaseOverride({ POLAR_API_BASE_URL: "http://127.0.0.1:4010/polar", APP_ENV: "dev" }), BillingConfigError);
    assert.throws(() => polarBaseOverride({ POLAR_API_BASE_URL: "http://127.0.0.1:4010/polar", NEXT_PUBLIC_APP_ENV: "test", APP_ENV: "production" }), BillingConfigError);
    assert.throws(() => polarBaseOverride({ POLAR_API_BASE_URL: "https://evil.example/polar", APP_ENV: "test" }), BillingConfigError);
    assert.throws(() => polarBaseOverride({ POLAR_API_BASE_URL: "http://user:pw@127.0.0.1/polar", APP_ENV: "test" }), BillingConfigError);
  });

  it("is not configured without a token, and never mixes hosts", () => {
    assert.equal(polarConfig({ POLAR_SERVER: "sandbox" }), null);
    const c = polarConfig({ POLAR_ACCESS_TOKEN: "t", POLAR_SERVER: "sandbox", APP_ENV: "dev" });
    assert.equal(c?.baseUrl, "https://sandbox-api.polar.sh");
    assert.equal(polarConfig({ POLAR_ACCESS_TOKEN: "t", POLAR_SERVER: "production", APP_ENV: "production" })?.baseUrl, "https://api.polar.sh");
  });
});

const baseSub = {
  id: "sub_1",
  status: "active",
  created_at: "2026-12-01T00:00:00Z",
  modified_at: "2026-12-02T00:00:00Z",
  current_period_start: "2026-12-01T00:00:00Z",
  current_period_end: "2027-01-01T00:00:00Z",
  cancel_at_period_end: false,
  customer_id: "cus_1",
  customer: { id: "cus_1", external_id: "ref_1", email: "a@b.test" },
  product_id: "prod_m",
  recurring_interval: "month",
  pending_update: null,
  trial_start: null,
  trial_end: null,
  metadata: { userRef: "ref_1", n: 1 },
};

describe("polar subscription mapping", () => {
  it("maps every status to our vocabulary", () => {
    const at = (o: object) => mapStatus({ ...baseSub, ...o } as never);
    assert.equal(at({ status: "incomplete" }), "pending");
    assert.equal(at({ status: "incomplete_expired" }), "failed");
    assert.equal(at({ status: "trialing" }), "active");
    assert.equal(at({ status: "active" }), "active");
    assert.equal(at({ status: "past_due" }), "past_due");
    assert.equal(at({ status: "paused" }), "paused");
    assert.equal(at({ status: "trial_ended" }), "expired");
    assert.equal(at({ status: "unpaid" }), "expired");
    assert.equal(at({ status: "canceled", ended_at: "2027-01-01T00:00:00Z" }), "expired");
    assert.equal(at({ status: "canceled", ended_at: "2026-12-10T00:00:00Z" }), "cancelled");
    assert.equal(at({ status: "something_new" }), "failed");
  });

  it("carries the trial window, the scheduled change, our reference, string metadata and the provider time", () => {
    const s = mapSubscription({
      ...baseSub,
      status: "trialing",
      trial_start: "2026-12-01T00:00:00Z",
      trial_end: "2026-12-08T00:00:00Z",
      pending_update: { product_id: "prod_y", applies_at: "2027-01-01T00:00:00Z" },
    })!;
    assert.equal(s.status, "active");
    assert.deepEqual(s.trial, { start: new Date("2026-12-01T00:00:00Z"), end: new Date("2026-12-08T00:00:00Z") });
    assert.deepEqual(s.scheduledChange, { productId: "prod_y", effectiveAt: new Date("2027-01-01T00:00:00Z") });
    assert.equal(s.customerRef, "ref_1");
    assert.deepEqual(s.metadata, { userRef: "ref_1" });
    assert.equal(s.providerTime?.toISOString(), "2026-12-02T00:00:00.000Z");
    assert.equal(mapSubscription({ ...baseSub, pending_update: null })!.scheduledChange, null);
  });

  it("caps a past-due period at the grace days after the failure", () => {
    const s = mapSubscription({ ...baseSub, status: "past_due", past_due_at: "2027-01-01T00:00:00Z", current_period_end: "2027-02-01T00:00:00Z" })!;
    assert.equal(s.currentPeriodEnd!.getTime(), new Date("2027-01-01T00:00:00Z").getTime() + PAST_DUE_GRACE_DAYS * DAY);
    const early = mapSubscription({ ...baseSub, status: "past_due", past_due_at: "2026-12-30T00:00:00Z", current_period_end: "2027-01-01T00:00:00Z" })!;
    assert.equal(early.currentPeriodEnd!.toISOString(), "2027-01-01T00:00:00.000Z");
  });

  it("L1 (review R3): without past_due_at the grace is anchored at the period start (the failed renewal), never modified_at", () => {
    const base = { ...baseSub, status: "past_due", current_period_start: "2027-01-01T00:00:00Z", current_period_end: "2027-02-01T00:00:00Z" };
    for (const modified of ["2027-01-01T00:00:00Z", "2027-01-15T00:00:00Z", "2027-01-22T00:00:00Z"]) {
      const s = mapSubscription({ ...base, modified_at: modified })!;
      assert.equal(s.currentPeriodEnd!.toISOString(), "2027-01-08T00:00:00.000Z", `modified_at ${modified}`);
    }
    // past_due_at wins when present.
    const s = mapSubscription({ ...base, past_due_at: "2027-01-03T00:00:00Z", modified_at: "2027-01-22T00:00:00Z" })!;
    assert.equal(s.currentPeriodEnd!.toISOString(), "2027-01-10T00:00:00.000Z");
  });

  it("ends access at ended_at for an early cancel and never reports cancelAtPeriodEnd on an ended one", () => {
    const s = mapSubscription({ ...baseSub, status: "canceled", cancel_at_period_end: true, ended_at: "2026-12-10T00:00:00Z" })!;
    assert.equal(s.status, "cancelled");
    assert.equal(s.cancelAtPeriodEnd, false);
    assert.equal(s.currentPeriodEnd!.toISOString(), "2026-12-10T00:00:00.000Z");
  });

  it("refuses objects without id, customer or product", () => {
    assert.equal(mapSubscription({ ...baseSub, id: undefined }), null);
    assert.equal(mapSubscription({ ...baseSub, customer_id: undefined, customer: undefined }), null);
    assert.equal(mapSubscription({ ...baseSub, product_id: undefined }), null);
    assert.equal(mapSubscription("nope"), null);
  });
});

describe("polar order mapping", () => {
  it("maps kinds, amounts and refund state", () => {
    const o = mapOrder({
      id: "ord_1", created_at: "2026-12-01T00:00:00Z", status: "partially_refunded", billing_reason: "purchase",
      customer_id: "cus_1", customer: { external_id: "ref_1" }, product_id: "prod_l",
      total_amount: 20000, tax_amount: 3333, net_amount: 16667, refunded_amount: 1000, refundable_amount: 15667, currency: "USD",
    })!;
    assert.equal(o.kind, "purchase");
    assert.equal(o.status, "partially_refunded");
    assert.equal(o.netCents, 16667);
    assert.equal(o.refundableCents, 15667);
    assert.equal(o.currency, "usd");
    assert.equal(mapOrder({ id: "x", created_at: "2026-12-01T00:00:00Z", customer_id: "c", status: "draft" })!.status, "pending");
  });
});

// ── webhooks ───────────────────────────────────────────────────────────────────────────────────────────────────
const SECRET = "whsec_" + Buffer.from("0123456789abcdef0123456789abcdef").toString("base64");
const NOW = new Date("2026-12-23T12:00:00Z");
const ts = String(Math.floor(NOW.getTime() / 1000));

function signed(body: string, opts: { secretKey?: Buffer; id?: string; t?: string; version?: string | null } = {}): Headers {
  const k = opts.secretKey ?? keysOfSecret(SECRET)[0]!;
  const id = opts.id ?? "msg_1";
  const t = opts.t ?? ts;
  const sig = createHmac("sha256", k).update(`${id}.${t}.${body}`).digest("base64");
  const h = new Headers({ "webhook-id": id, "webhook-timestamp": t, "webhook-signature": `v1,${sig}` });
  if (opts.version !== null) h.set("webhook-api-version", opts.version ?? POLAR_API_VERSION);
  return h;
}

const envelope = (type: string, data: object) =>
  JSON.stringify({ event_id: "evt_1", type, timestamp: NOW.toISOString(), organization_id: "org", api_version: POLAR_API_VERSION, data });

describe("polar webhook verification", () => {
  const body = envelope("subscription.active", baseSub);

  it("accepts the Standard Webhooks key and the legacy raw-secret key", () => {
    assert.equal(verifyPolarWebhook(body, signed(body), [SECRET], NOW).type, "subscription.active");
    assert.equal(verifyPolarWebhook(body, signed(body, { secretKey: Buffer.from(SECRET, "utf8") }), [SECRET], NOW).deliveryId, "msg_1");
  });

  it("accepts the previous secret during a rotation", () => {
    const old = "whsec_" + Buffer.from("old-old-old-old-old-old-old-old!").toString("base64");
    assert.equal(verifyPolarWebhook(body, signed(body, { secretKey: keysOfSecret(old)[0] }), [SECRET, old], NOW).deliveryId, "msg_1");
    assert.throws(() => verifyPolarWebhook(body, signed(body, { secretKey: keysOfSecret(old)[0] }), [SECRET], NOW), WebhookVerificationError);
  });

  it("refuses a bad signature, a stale timestamp, a wrong version, bad JSON and an unconfigured secret", () => {
    const reason = (f: () => unknown) => {
      try {
        f();
      } catch (e) {
        return (e as WebhookVerificationError).reason;
      }
      return "ok";
    };
    assert.equal(reason(() => verifyPolarWebhook(body + " ", signed(body), [SECRET], NOW)), "bad_signature");
    assert.equal(reason(() => verifyPolarWebhook(body, signed(body, { t: String(Number(ts) - 301) }), [SECRET], NOW)), "stale_timestamp");
    assert.equal(reason(() => verifyPolarWebhook(body, signed(body, { version: "2026-04" }), [SECRET], NOW)), "wrong_version");
    // The previous version is read too (header and envelope agreeing); a header that disagrees with the envelope is
    // refused (security review L3: webhook-version.test.ts covers each case).
    const previous = body.replace(`"api_version":"${POLAR_API_VERSION}"`, '"api_version":"2026-10"');
    assert.equal(reason(() => verifyPolarWebhook(previous, signed(previous, { version: "2026-10" }), [SECRET], NOW)), "ok", "the previous version is read too");
    assert.equal(reason(() => verifyPolarWebhook(body, signed(body, { version: "2026-10" }), [SECRET], NOW)), "wrong_version", "header and envelope disagree");
    assert.equal(reason(() => verifyPolarWebhook(body, signed(body, { version: null }), [SECRET], NOW)), "ok");
    assert.equal(reason(() => verifyPolarWebhook("{nope", signed("{nope"), [SECRET], NOW)), "bad_json");
    assert.equal(reason(() => verifyPolarWebhook(body, new Headers(), [SECRET], NOW)), "missing_headers");
    assert.equal(reason(() => verifyPolarWebhook(body, signed(body), [], NOW)), "not_configured");
  });

  it("maps events: subscriptions (past_due = payment failed), orders, refunds, disputes, failed checkouts, the rest ignored", () => {
    const d = (type: string, data: object) => mapPolarEvent(verifyPolarWebhook(envelope(type, data), signed(envelope(type, data)), [SECRET], NOW));
    const pd = d("subscription.past_due", { ...baseSub, status: "past_due", past_due_at: NOW.toISOString() });
    assert.equal(pd.kind, "subscription");
    assert.equal(pd.kind === "subscription" && pd.paymentFailed, true);
    assert.equal(d("order.paid", { id: "o", created_at: NOW.toISOString(), customer_id: "c", status: "paid" }).kind, "order");
    assert.equal(d("refund.updated", { id: "r", order_id: "o", created_at: NOW.toISOString(), status: "succeeded", reason: "satisfaction_guarantee" }).kind, "refund");
    const r = d("refund.created", { id: "r", order_id: "o", created_at: NOW.toISOString(), status: "succeeded", reason: "satisfaction_guarantee" });
    assert.equal(r.kind === "refund" && r.refund.reason, "guarantee");
    assert.equal(d("dispute.updated", { id: "dp", order_id: "o", status: "lost" }).kind, "dispute");
    assert.equal(d("checkout.updated", { id: "ch", status: "failed" }).kind, "checkout");
    assert.equal(d("benefit_grant.created", { id: "x" }).kind, "ignored");
    assert.equal(d("subscription.migrated", baseSub).kind, "ignored");
    assert.equal(d("subscription.updated", { id: "x" }).kind, "ignored");
  });

  it("stores a trimmed payload without names, emails or addresses", () => {
    const data = { ...baseSub, customer: { id: "cus_1", external_id: "ref_1", email: "a@b.test", name: "Ann", billing_address: { line1: "x" } }, billing_name: "Ann" };
    const raw = envelope("subscription.updated", data);
    const trimmed = JSON.stringify(trimPolarPayload(verifyPolarWebhook(raw, signed(raw), [SECRET], NOW)));
    assert.ok(!/a@b\.test|Ann|line1|email|billing/.test(trimmed), trimmed);
    assert.ok(trimmed.includes("ref_1") && trimmed.includes("sub_1"));
  });
});

// ── the HTTP adapter against a fake fetch ─────────────────────────────────────────────────────────────────────
type Call = { method: string; url: string; headers: Record<string, string>; body: unknown };

function fakeFetch(answers: Array<(c: Call) => Response>): { fetchImpl: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const headers = Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>));
    const call = { method: String(init.method), url: String(url), headers, body: init.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call);
    const next = answers.shift();
    if (!next) throw new Error("unexpected call");
    return next(call);
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

const config = {
  server: "sandbox" as const,
  baseUrl: "https://sandbox-api.polar.sh",
  overridden: false,
  accessToken: "polar_oat_test",
  webhookSecrets: [SECRET],
  products: { monthly: "prod_m", yearly: "prod_y", lifetime: "prod_l" },
};

describe("polar adapter requests", () => {
  it("creates a checkout from server values only, pinned to the API version, with the success placeholder", async () => {
    const { fetchImpl, calls } = fakeFetch([() => json(201, { id: "chk_1", url: "https://sandbox.polar.sh/checkout/x" })]);
    const p = createPolarProviderFromConfig(config, fetchImpl);
    const out = await p.createCheckout({
      productKey: "monthly", productId: "prod_m", customerRef: "ref_1", customerId: "cus_1", email: "a@b.test", name: null,
      metadata: { userRef: "ref_1", plan: "monthly", trial: "no", source: "pricing" }, trial: false,
      successUrl: "https://www.playchess.tech/checkout/activating?plan=monthly", returnUrl: "https://www.playchess.tech/pricing", theme: "dark",
    });
    assert.equal(out.sessionId, "chk_1");
    assert.equal(out.checkoutUrl, "https://sandbox.polar.sh/checkout/x?theme=dark");
    const c = calls[0]!;
    assert.equal(c.method, "POST");
    assert.equal(c.url, "https://sandbox-api.polar.sh/v1/checkouts/");
    assert.equal(c.headers["polar-version"], POLAR_API_VERSION);
    assert.equal(c.headers.authorization, "Bearer polar_oat_test");
    const body = c.body as Record<string, unknown>;
    assert.deepEqual(body.products, ["prod_m"]);
    assert.equal(body.external_customer_id, "ref_1");
    assert.equal(body.customer_id, undefined, "never both ids (2027-01 refuses it)");
    assert.equal(body.allow_trial, false);
    assert.equal(body.allow_discount_codes, false);
    assert.equal(body.currency, "usd");
    assert.equal(body.success_url, "https://www.playchess.tech/checkout/activating?plan=monthly&checkout_id={CHECKOUT_ID}");
  });

  it("retries without the email prefill when the provider refuses the address (a domain that does not exist)", async () => {
    const { fetchImpl, calls } = fakeFetch([
      () => json(422, { error: "RequestValidationError", detail: [{ loc: ["body", "products", "customer_email"], msg: "x is not a valid email address" }] }),
      () => json(201, { id: "chk_3", url: "https://sandbox.polar.sh/checkout/z" }),
    ]);
    const out = await createPolarProviderFromConfig(config, fetchImpl).createCheckout({
      productKey: "monthly", productId: "prod_m", customerRef: "ref_1", customerId: null, email: "a@nowhere.invalid", name: "Ann",
      metadata: {}, trial: true, successUrl: "https://www.playchess.tech/x", returnUrl: "https://www.playchess.tech/pricing", theme: "system",
    });
    assert.equal(out.sessionId, "chk_3");
    assert.equal((calls[0]!.body as Record<string, unknown>).customer_email, "a@nowhere.invalid");
    assert.equal((calls[1]!.body as Record<string, unknown>).customer_email, undefined);
    assert.equal((calls[1]!.body as Record<string, unknown>).customer_name, undefined);
    assert.equal((calls[1]!.body as Record<string, unknown>).external_customer_id, "ref_1");
  });

  it("does not retry a checkout refused for another field", async () => {
    const { fetchImpl, calls } = fakeFetch([() => json(422, { error: "RequestValidationError", detail: [{ loc: ["body", "products"], msg: "bad" }] })]);
    await assert.rejects(
      createPolarProviderFromConfig(config, fetchImpl).createCheckout({
        productKey: "monthly", productId: "prod_m", customerRef: "ref_1", customerId: null, email: "a@b.test", name: null,
        metadata: {}, trial: true, successUrl: "https://www.playchess.tech/x", returnUrl: "https://www.playchess.tech/pricing", theme: "system",
      }),
      (e: unknown) => (e as BillingProviderError).code === "RequestValidationError:products",
    );
    assert.equal(calls.length, 1);
  });

  it("sends no allow_trial for the one-time lifetime product", async () => {
    const { fetchImpl, calls } = fakeFetch([() => json(201, { id: "chk_2", url: "https://sandbox.polar.sh/checkout/y" })]);
    await createPolarProviderFromConfig(config, fetchImpl).createCheckout({
      productKey: "lifetime", productId: "prod_l", customerRef: "ref_1", customerId: null, email: "a@b.test", name: "Ann",
      metadata: {}, trial: true, successUrl: "https://www.playchess.tech/x", returnUrl: "https://www.playchess.tech/pricing", theme: "system",
    });
    assert.equal((calls[0]!.body as Record<string, unknown>).allow_trial, undefined);
  });

  it("retries a GET once on 503, never a write", async () => {
    const get = fakeFetch([() => json(503, {}), () => json(200, { ...baseSub })]);
    assert.equal((await createPolarProviderFromConfig(config, get.fetchImpl).retrieveSubscription("sub_1")).subscriptionId, "sub_1");
    assert.equal(get.calls.length, 2);
    const post = fakeFetch([() => json(503, {})]);
    await assert.rejects(createPolarProviderFromConfig(config, post.fetchImpl).refund("ord_1", { amountCents: 100, reason: "other", comment: null }), BillingProviderError);
    assert.equal(post.calls.length, 1);
  });

  it("M1: `retry: false` (the webhook's calls) never retries a read, and the per-call timeout is the caller's", async () => {
    const get = fakeFetch([() => json(503, {}), () => json(200, { ...baseSub })]);
    await assert.rejects(createPolarProviderFromConfig(config, get.fetchImpl).retrieveSubscription("sub_1", { timeoutMs: 3_000, retry: false }), BillingProviderError);
    assert.equal(get.calls.length, 1);
    const del = fakeFetch([() => json(200, {})]);
    await createPolarProviderFromConfig(config, del.fetchImpl).cancelNow("sub_1", { timeoutMs: 3_000, retry: false });
    assert.equal(del.calls[0]!.method, "DELETE");
  });

  it("a connection that failed before any response carries its code; a DELETE is retried once, a POST never", async () => {
    const dropped = () => {
      throw Object.assign(new TypeError("fetch failed"), { cause: { code: "UND_ERR_SOCKET", message: "other side closed https://x" } });
    };
    const del = fakeFetch([dropped, () => new Response(null, { status: 204 })]);
    await createPolarProviderFromConfig(config, del.fetchImpl).cancelNow("sub_1");
    assert.equal(del.calls.length, 2, "the idempotent DELETE is sent again");
    const post = fakeFetch([dropped]);
    await assert.rejects(createPolarProviderFromConfig(config, post.fetchImpl).refund("ord_1", { amountCents: 1, reason: "other", comment: null }), (e: unknown) => {
      const err = e as BillingProviderError;
      return err.kind === "unavailable" && err.status === null && err.code === "UND_ERR_SOCKET" && !err.message.includes("https");
    });
    assert.equal(post.calls.length, 1, "a refund is never sent twice");
    // A 503 answer to a DELETE is a response: not retried (the request reached the provider).
    const answered = fakeFetch([() => json(503, {})]);
    await assert.rejects(createPolarProviderFromConfig(config, answered.fetchImpl).cancelNow("sub_1"), BillingProviderError);
    assert.equal(answered.calls.length, 1);
    // The webhook's calls: no retry even for the DELETE.
    const hook = fakeFetch([dropped]);
    await assert.rejects(createPolarProviderFromConfig(config, hook.fetchImpl).cancelNow("sub_1", { retry: false }), BillingProviderError);
    assert.equal(hook.calls.length, 1);
    // A code that is not a short token is dropped.
    const odd = fakeFetch([() => { throw Object.assign(new TypeError("fetch failed"), { cause: { code: "a@b.test" } }); }]);
    await assert.rejects(createPolarProviderFromConfig(config, odd.fetchImpl).refund("ord_1", { amountCents: 1, reason: "other", comment: null }), (e: unknown) => (e as BillingProviderError).code === null);
  });

  it("maps 429 with Retry-After and 401 without echoing bodies", async () => {
    const r = fakeFetch([() => json(429, { error: "TooMany", detail: "a@b.test" }, { "retry-after": "30" })]);
    await assert.rejects(createPolarProviderFromConfig(config, r.fetchImpl).listOrders("cus_1"), (e: unknown) => {
      const err = e as BillingProviderError;
      return err.kind === "rate_limited" && err.retryAfterSec === 30 && !err.message.includes("a@b.test");
    });
    const u = fakeFetch([() => json(401, { error: "Unauthorized" })]);
    await assert.rejects(createPolarProviderFromConfig(config, u.fetchImpl).retrieveOrder("o"), (e: unknown) => (e as BillingProviderError).kind === "unauthorized");
  });

  it("treats an already-revoked subscription as done (cancelNow is idempotent)", async () => {
    const { fetchImpl } = fakeFetch([() => json(403, { error: "AlreadyCanceledSubscription", detail: "x" })]);
    await createPolarProviderFromConfig(config, fetchImpl).cancelNow("sub_1");
  });

  it("refunds with the guarantee reason mapped to satisfaction_guarantee", async () => {
    const { fetchImpl, calls } = fakeFetch([() => json(201, { id: "ref_x" })]);
    assert.deepEqual(await createPolarProviderFromConfig(config, fetchImpl).refund("ord_1", { amountCents: 500, reason: "guarantee", comment: null }), { refundId: "ref_x" });
    assert.deepEqual(calls[0]!.body, { order_id: "ord_1", reason: "satisfaction_guarantee", amount: 500 });
  });

  it("changes plan now with invoice and at the period end with next_period", async () => {
    const { fetchImpl, calls } = fakeFetch([() => json(200, baseSub), () => json(200, baseSub)]);
    const p = createPolarProviderFromConfig(config, fetchImpl);
    await p.changePlan("sub_1", { productId: "prod_y", timing: "now" });
    await p.changePlan("sub_1", { productId: "prod_m", timing: "period_end" });
    assert.deepEqual(calls.map((c) => c.body), [
      { product_id: "prod_y", proration_behavior: "invoice" },
      { product_id: "prod_m", proration_behavior: "next_period" },
    ]);
  });

  it("appends the checkout placeholder after existing query params, replacing a forged one", () => {
    assert.equal(withCheckoutIdPlaceholder("https://x.test/a?checkout_id=evil&b=1"), "https://x.test/a?b=1&checkout_id={CHECKOUT_ID}");
    assert.equal(withCheckoutIdPlaceholder("https://x.test/a"), "https://x.test/a?checkout_id={CHECKOUT_ID}");
  });
});

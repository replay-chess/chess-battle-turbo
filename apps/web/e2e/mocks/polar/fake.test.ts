// The billing fake answers what the app's adapter sends and expects. The adapter itself (lib/billing/providers/polar)
// is driven against it here, and every webhook the fake sends is verified and mapped by the adapter's own webhook code:
// if the fake drifts from what the adapter reads, this fails before any e2e spec does.
//
//   cd apps/web && npx tsx --test e2e/mocks/polar/fake.test.ts
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it } from "node:test";
import { createPolarProviderFromConfig } from "../../../lib/billing/providers/polar";
import { mapPolarEvent, verifyPolarWebhook } from "../../../lib/billing/providers/polar/webhook";
import { BillingProviderError, type BillingEvent, type BillingProvider } from "../../../lib/billing/providers/types";
import { createUpstreamServer } from "../upstream-server";
import { FAKE_PRODUCT_IDS } from "./catalog";
import { planOrder } from "./deliver";
import { newWebhookSecret, signature, signedHeaders } from "./signer";

const SECRET = newWebhookSecret();

type Received = { id: string; type: string; version: string | null; body: string; event: BillingEvent | null; error: string | null };

function listen(server: Server): Promise<string> {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${(server.address() as AddressInfo).port}`)));
}

async function until<T>(read: () => T | undefined | null | false, what: string, ms = 3_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = read();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 15));
  }
}

describe("Standard Webhooks signer", () => {
  it("matches the spec's published test vector", () => {
    const sig = signature("whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw", "msg_p5jXN8AQM9LWM0D4loKWxJek", 1614265330, '{"test": 2432232314}');
    assert.equal(sig, "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=");
  });

  it("signs headers the app's verifier accepts, and refuses to sign without a whsec_ secret", () => {
    const body = JSON.stringify({ type: "order.paid", timestamp: new Date().toISOString(), data: {} });
    const h = signedHeaders(SECRET, body, { id: "msg_unit_1" });
    assert.equal(h["webhook-api-version"], "2027-01");
    const d = verifyPolarWebhook(body, new Headers(h), [SECRET]);
    assert.equal(d.deliveryId, "msg_unit_1");
    assert.throws(() => verifyPolarWebhook(body.replace("order.paid", "order.created"), new Headers(h), [SECRET]));
    assert.throws(() => signedHeaders("not-a-secret", body), /whsec_/);
  });

  it("orders a flow: outOfOrder swaps two versions of one object; duplicate doubles; shuffle keeps every event", () => {
    const evs = [{ data: { id: "c" } }, { data: { id: "s", modified_at: "1" } }, { data: { id: "s", modified_at: "2" } }, { data: { id: "o" } }].map((e, i) => ({ ...e, n: i }));
    assert.deepEqual(planOrder(evs, { outOfOrder: true, shuffle: false, duplicate: false }).map((e) => e.n), [0, 2, 1, 3]);
    assert.deepEqual(planOrder(evs, { outOfOrder: false, shuffle: false, duplicate: true }).map((e) => e.n), [0, 0, 1, 1, 2, 2, 3, 3]);
    assert.deepEqual(planOrder(evs, { outOfOrder: false, shuffle: true, duplicate: false }).map((e) => e.n).sort(), [0, 1, 2, 3]);
  });
});

describe("billing fake", () => {
  let base = "";
  let fake: ReturnType<typeof createUpstreamServer>;
  let provider: BillingProvider;
  const received: Received[] = [];
  const web = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      const headers = new Headers(Object.entries(req.headers).map(([k, v]) => [k, String(v)] as [string, string]));
      let event: BillingEvent | null = null;
      let error: string | null = null;
      try {
        event = mapPolarEvent(verifyPolarWebhook(body, headers, [SECRET]));
      } catch (err) {
        error = err instanceof Error ? err.message : String(err);
      }
      received.push({ id: headers.get("webhook-id") ?? "", type: (JSON.parse(body) as { type: string }).type, version: headers.get("webhook-api-version"), body, event, error });
      res.writeHead(error ? 401 : 200).end("{}");
    });
  });
  const previous = process.env.POLAR_WEBHOOK_SECRET;

  const control = (b: Record<string, unknown>) => fetch(`${base}/__mock/polar`, { method: "POST", body: JSON.stringify(b) }).then((r) => r.json() as Promise<Record<string, unknown>>);
  const pay = async (opts: { email: string; ref: string; product: string; trial?: boolean; meta?: Record<string, string> }) => {
    const { sessionId, checkoutUrl } = await provider.createCheckout({
      productKey: opts.product === FAKE_PRODUCT_IDS.lifetime ? "lifetime" : opts.product === FAKE_PRODUCT_IDS.yearly ? "yearly" : "monthly",
      productId: opts.product,
      customerRef: opts.ref,
      customerId: null,
      email: opts.email,
      name: "E2E Member",
      metadata: opts.meta ?? { source: "pricing" },
      trial: opts.trial ?? true,
      successUrl: "http://localhost:3000/checkout/activating?source=pricing",
      returnUrl: "http://localhost:3000/pricing",
      theme: "dark",
    });
    const page = await fetch(checkoutUrl, { redirect: "manual" });
    return { sessionId, checkoutUrl, page };
  };
  const eventsOf = (ref: string) =>
    received.filter((r) => {
      const d = (JSON.parse(r.body) as { data: { customer?: { external_id?: string }; external_customer_id?: string; external_id?: string } }).data;
      return d.customer?.external_id === ref || d.external_customer_id === ref || d.external_id === ref;
    });

  before(async () => {
    process.env.POLAR_WEBHOOK_SECRET = SECRET;
    const webBase = await listen(web);
    fake = createUpstreamServer({ web: webBase });
    base = await listen(fake.server);
    provider = createPolarProviderFromConfig({
      server: "sandbox",
      baseUrl: `${base}/polar`,
      overridden: true,
      accessToken: "ci-dummy-token",
      webhookSecrets: [SECRET],
      products: { ...FAKE_PRODUCT_IDS },
    });
  });
  beforeEach(async () => {
    await control({ clear: true });
    await control({ webhookDelayMs: 0 });
  });
  after(() => {
    if (previous === undefined) delete process.env.POLAR_WEBHOOK_SECRET;
    else process.env.POLAR_WEBHOOK_SECRET = previous;
    fake.server.close();
    web.close();
  });

  it("refuses a request without the pinned version (404) or without a token (401); a configured wrong token is 401", async () => {
    const url = `${base}/polar/v1/subscriptions/?limit=1`;
    assert.equal((await fetch(url, { headers: { authorization: "Bearer x" } })).status, 404);
    assert.equal((await fetch(url, { headers: { authorization: "Bearer x", "polar-version": "2026-10" } })).status, 404);
    assert.equal((await fetch(url, { headers: { "polar-version": "2027-01" } })).status, 401);
    assert.equal((await fetch(url, { headers: { authorization: "Bearer x", "polar-version": "2027-01" } })).status, 200);
    await control({ wrongToken: "ci-dummy-token" });
    await assert.rejects(provider.listSubscriptions("00000000-0000-4000-8000-000000000000"), (e: unknown) => e instanceof BillingProviderError && e.kind === "unauthorized");
    await control({ wrongToken: null });
  });

  it("validates a checkout like Polar 2027-01: customer_id + external_customer_id → 422, unknown product → 422", async () => {
    const post = (body: unknown) =>
      fetch(`${base}/polar/v1/checkouts/`, { method: "POST", headers: { authorization: "Bearer t", "polar-version": "2027-01", "content-type": "application/json" }, body: JSON.stringify(body) });
    const both = await post({ products: [FAKE_PRODUCT_IDS.monthly], customer_id: "0b5e1a7c-6f3d-4c11-9a01-000000000001", external_customer_id: "ref" });
    assert.equal(both.status, 422);
    assert.ok(Array.isArray(((await both.json()) as { detail: unknown }).detail));
    assert.equal((await post({ products: ["0b5e1a7c-6f3d-4c11-9a01-0000000000ff"] })).status, 422);
    assert.equal((await post({ products: [] })).status, 422);
  });

  it("a trial checkout: 303 to success_url with the checkout id, then the documented events, signed, in order", async () => {
    const { sessionId, page } = await pay({ email: "trial@example.test", ref: "ref_trial", product: FAKE_PRODUCT_IDS.monthly, meta: { source: "pricing", planKey: "monthly" } });
    assert.equal(page.status, 303);
    const back = new URL(page.headers.get("location")!);
    assert.equal(back.pathname, "/checkout/activating");
    assert.equal(back.searchParams.get("checkout_id"), sessionId);
    assert.equal(back.searchParams.get("source"), "pricing");
    assert.equal(back.searchParams.get("status"), null, "no status hint in the return");
    const got = await until(() => eventsOf("ref_trial").length >= 6 && eventsOf("ref_trial"), "six trial events");
    assert.deepEqual(got.map((r) => r.type), ["customer.created", "order.created", "order.paid", "subscription.active", "checkout.updated", "subscription.created"]);
    assert.ok(got.every((r) => r.error === null && r.version === "2027-01"), JSON.stringify(got.map((r) => r.error)));
    assert.equal(new Set(got.map((r) => r.id)).size, got.length, "a fresh webhook-id per event");
    const sub = got.find((r) => r.type === "subscription.active")!.event!;
    assert.equal(sub.kind, "subscription");
    if (sub.kind === "subscription") {
      assert.equal(sub.snapshot.customerRef, "ref_trial");
      assert.equal(sub.snapshot.status, "active");
      assert.equal(sub.snapshot.providerStatus, "trialing");
      assert.ok(sub.snapshot.trial);
      assert.equal(sub.snapshot.metadata.planKey, "monthly", "metadata copied from the checkout");
    }
    const order = got.find((r) => r.type === "order.paid")!.event!;
    assert.ok(order.kind === "order" && order.order.totalCents === 0 && order.order.kind === "subscription_create" && order.order.metadata.planKey === "monthly");
    // modified_at strictly increases per object along the flow.
    const times = new Map<string, number>();
    for (const r of got) {
      const d = (JSON.parse(r.body) as { data: { id: string; modified_at: string } }).data;
      const t = Date.parse(d.modified_at);
      // subscription.created carries the subscription's first (oldest) version and arrives last, as in the sandbox.
      if (r.type === "subscription.created") continue;
      assert.ok(!times.has(d.id) || t > times.get(d.id)!, `${r.type}: modified_at moves forward`);
      times.set(d.id, t);
    }
    // The adapter reads the paid checkout and its orders back.
    const checkout = await provider.retrieveCheckout(sessionId);
    assert.equal(checkout.state, "paid");
    assert.equal(checkout.customerRef, "ref_trial");
    const orders = await provider.ordersOfCheckout(sessionId);
    assert.equal(orders.length, 1);
    const customerId = (await provider.findCustomerByRef("ref_trial"))!;
    assert.equal(orders[0]!.customerId, customerId);
    const subs = await provider.listSubscriptions(customerId);
    assert.equal(subs.length, 1);
    assert.equal(subs[0]!.productId, FAKE_PRODUCT_IDS.monthly);
  });

  it("no trial: the first order carries the price (created → updated → paid); lifetime: a purchase order, pending first", async () => {
    await pay({ email: "notrial@example.test", ref: "ref_notrial", product: FAKE_PRODUCT_IDS.yearly, trial: false });
    const subFlow = await until(() => eventsOf("ref_notrial").length >= 7 && eventsOf("ref_notrial"), "no-trial events");
    assert.deepEqual(subFlow.map((r) => r.type), ["customer.created", "order.created", "order.updated", "order.paid", "subscription.active", "checkout.updated", "subscription.created"]);
    const paid = subFlow.find((r) => r.type === "order.paid")!.event!;
    assert.ok(paid.kind === "order" && paid.order.totalCents === 5000 && paid.order.status === "paid");

    await pay({ email: "life@example.test", ref: "ref_life", product: FAKE_PRODUCT_IDS.lifetime });
    const life = await until(() => eventsOf("ref_life").length >= 5 && eventsOf("ref_life"), "lifetime events");
    assert.deepEqual(life.map((r) => r.type), ["customer.created", "order.created", "order.updated", "order.paid", "checkout.updated"]);
    const created = life[1]!.event!;
    assert.ok(created.kind === "order" && created.order.status === "pending" && created.order.kind === "purchase" && created.order.subscriptionId === null);
    const lifePaid = life[3]!.event!;
    assert.ok(lifePaid.kind === "order" && lifePaid.order.totalCents === 20000);
  });

  it("pendingUntilWebhook: the checkout reads `processing` and its objects are hidden until the deliveries start", async () => {
    await control({ email: "pending@example.test", pendingUntilWebhook: true, webhookDelayMs: 400 });
    const { sessionId } = await pay({ email: "pending@example.test", ref: "ref_pending", product: FAKE_PRODUCT_IDS.monthly });
    assert.equal((await provider.retrieveCheckout(sessionId)).state, "processing");
    assert.deepEqual(await provider.ordersOfCheckout(sessionId), []);
    await until(() => eventsOf("ref_pending").length >= 1, "the first delivery");
    assert.equal((await provider.retrieveCheckout(sessionId)).state, "paid");
    assert.equal((await provider.ordersOfCheckout(sessionId)).length, 1);
  });

  it("a declined card stays on the provider page; the checkout stays open, then fails (checkout.updated failed)", async () => {
    await control({ email: "declined@example.test", decline: true, webhookDelayMs: 100 });
    const { sessionId, page } = await pay({ email: "declined@example.test", ref: "ref_declined", product: FAKE_PRODUCT_IDS.monthly });
    assert.equal(page.status, 200);
    assert.match(await page.text(), /data-testid="fake-checkout-declined"/);
    assert.equal((await provider.retrieveCheckout(sessionId)).state, "open");
    const failed = await until(() => received.find((r) => r.type === "checkout.updated" && r.body.includes(sessionId) && r.body.includes('"failed"')), "checkout.updated failed");
    assert.ok(failed.event?.kind === "checkout" && failed.event.checkout.state === "failed" && failed.event.checkout.customerRef === "ref_declined");
    assert.equal((await provider.retrieveCheckout(sessionId)).state, "failed");
  });

  it("the adapter's subscription calls: cancel / undo, plan change now and at the period end, defer, revoke (idempotent)", async () => {
    await pay({ email: "member@example.test", ref: "ref_member", product: FAKE_PRODUCT_IDS.monthly, trial: false });
    const customerId = await until(() => eventsOf("ref_member").length >= 7 && provider.findCustomerByRef("ref_member"), "member paid").then((p) => p);
    const [sub] = await provider.listSubscriptions(customerId!);
    const id = sub!.subscriptionId;
    await provider.scheduleCancel(id, { reason: "too_expensive", comment: "test" });
    assert.equal((await provider.retrieveSubscription(id)).cancelAtPeriodEnd, true);
    await assert.rejects(provider.changePlan(id, { productId: FAKE_PRODUCT_IDS.yearly, timing: "now" }), (e: unknown) => e instanceof BillingProviderError && e.status === 403);
    await provider.undoScheduledCancel(id);
    assert.equal((await provider.retrieveSubscription(id)).cancelAtPeriodEnd, false);
    const types = () => eventsOf("ref_member").map((r) => r.type);
    await until(() => types().includes("subscription.uncanceled"), "uncanceled");
    assert.ok(types().includes("subscription.canceled"));

    await provider.changePlan(id, { productId: FAKE_PRODUCT_IDS.yearly, timing: "period_end" });
    const scheduled = await provider.retrieveSubscription(id);
    assert.equal(scheduled.scheduledChange?.productId, FAKE_PRODUCT_IDS.yearly);
    await provider.cancelPlanChange(id);
    assert.equal((await provider.retrieveSubscription(id)).scheduledChange, null);

    await control({ email: "member@example.test", changeDecline: true });
    await assert.rejects(provider.changePlan(id, { productId: FAKE_PRODUCT_IDS.yearly, timing: "now" }), (e: unknown) => e instanceof BillingProviderError && e.status === 402 && e.code === "PaymentFailed");
    await control({ email: "member@example.test", changeDecline: false });
    await provider.changePlan(id, { productId: FAKE_PRODUCT_IDS.yearly, timing: "now" });
    const switched = await provider.retrieveSubscription(id);
    assert.equal(switched.productId, FAKE_PRODUCT_IDS.yearly);
    assert.equal(switched.interval, "year");
    const upgrade = (await provider.listOrders(customerId!)).find((o) => o.kind === "subscription_update")!;
    assert.ok(upgrade.totalCents > 0 && upgrade.totalCents <= 5000, `prorated charge ${upgrade.totalCents}`);

    const later = new Date(Date.parse(switched.currentPeriodEnd!.toISOString()) + 5 * 86_400_000);
    await provider.deferRenewal(id, later);
    assert.equal((await provider.retrieveSubscription(id)).currentPeriodEnd?.getTime(), later.getTime());

    await provider.cancelNow(id);
    const gone = await provider.retrieveSubscription(id);
    assert.equal(gone.status, "cancelled");
    await provider.cancelNow(id); // 403 AlreadyCanceledSubscription is success for the adapter
    await until(() => types().includes("subscription.revoked"), "revoked");
  });

  it("refunds through the API and the lifecycle actions: full, then RefundedAlready; partial keeps the order partly refunded", async () => {
    await pay({ email: "refund@example.test", ref: "ref_refund", product: FAKE_PRODUCT_IDS.lifetime });
    const customerId = (await until(() => eventsOf("ref_refund").length >= 5 && provider.findCustomerByRef("ref_refund"), "lifetime paid"))!;
    const [order] = await provider.listOrders(customerId);
    await provider.refund(order!.orderId, { amountCents: 5000, reason: "customer_request", comment: null });
    assert.equal((await provider.retrieveOrder(order!.orderId)).status, "partially_refunded");
    const r = await control({ action: "refund", email: "refund@example.test", await: true });
    assert.deepEqual(r.events, ["refund.created", "order.refunded", "order.updated", "refund.updated"]);
    const full = await provider.retrieveOrder(order!.orderId);
    assert.equal(full.status, "refunded");
    assert.equal(full.refundedCents, 20000);
    await assert.rejects(provider.refund(order!.orderId, { amountCents: 1, reason: "other", comment: null }), (e: unknown) => e instanceof BillingProviderError && e.status === 403 && e.code === "RefundedAlready");
    // Refund events carry no customer object: find them by order id.
    const updated = received.filter((x) => x.type === "refund.updated" && x.body.includes(order!.orderId));
    assert.ok(updated.length >= 2 && updated.every((x) => x.event?.kind === "refund" && x.event.refund.status === "succeeded"));
  });

  it("lifecycle: renew, failRenewal (past_due with past_due_at), recover, exhaustDunning, cancel + endPeriod (natural end)", async () => {
    await pay({ email: "cycle@example.test", ref: "ref_cycle", product: FAKE_PRODUCT_IDS.monthly });
    const customerId = (await until(() => eventsOf("ref_cycle").length >= 6 && provider.findCustomerByRef("ref_cycle"), "trial paid"))!;
    const act = (action: string, extra: Record<string, unknown> = {}) => control({ action, email: "cycle@example.test", await: true, ...extra });
    assert.deepEqual((await act("renew")).events, ["subscription.cycled", "subscription.updated", "order.created", "order.updated", "order.paid"]);
    let [s] = await provider.listSubscriptions(customerId);
    assert.equal(s!.providerStatus, "active");
    assert.ok(s!.trial && s!.trial.end.getTime() <= Date.now(), "the trial ended at the renewal");
    assert.deepEqual((await act("failRenewal")).events, ["subscription.cycled", "order.created", "subscription.updated", "subscription.past_due"]);
    [s] = await provider.listSubscriptions(customerId);
    assert.equal(s!.status, "past_due");
    const pastDue = eventsOf("ref_cycle").find((x) => x.type === "subscription.past_due")!;
    assert.ok(pastDue.event?.kind === "subscription" && pastDue.event.paymentFailed);
    assert.match(pastDue.body, /"past_due_at":"20/);
    await act("recover");
    [s] = await provider.listSubscriptions(customerId);
    assert.equal(s!.status, "active");
    await act("failRenewal");
    await act("exhaustDunning");
    [s] = await provider.listSubscriptions(customerId);
    assert.equal(s!.status, "cancelled");
    assert.ok((await provider.listOrders(customerId)).some((o) => o.status === "void"));

    await pay({ email: "natural@example.test", ref: "ref_natural", product: FAKE_PRODUCT_IDS.monthly });
    const c2 = (await until(() => eventsOf("ref_natural").length >= 6 && provider.findCustomerByRef("ref_natural"), "trial paid"))!;
    await control({ action: "cancelAtPeriodEnd", email: "natural@example.test", await: true });
    assert.deepEqual((await control({ action: "endPeriod", email: "natural@example.test", await: true })).events, ["subscription.updated", "subscription.revoked"]);
    const [ended] = await provider.listSubscriptions(c2);
    assert.equal(ended!.status, "expired", "a scheduled cancel ends naturally");
  });

  it("delivery controls: duplicate (same webhook-id twice), replay (an old id later), wrongVersion (refused by the app)", async () => {
    await control({ email: "dup@example.test", duplicate: true });
    await pay({ email: "dup@example.test", ref: "ref_dup", product: FAKE_PRODUCT_IDS.lifetime });
    const dup = await until(() => eventsOf("ref_dup").length >= 10 && eventsOf("ref_dup"), "doubled events");
    for (let i = 0; i < dup.length; i += 2) assert.equal(dup[i]!.id, dup[i + 1]!.id);

    await control({ email: "replay@example.test", replay: 50 });
    await pay({ email: "replay@example.test", ref: "ref_replay", product: FAKE_PRODUCT_IDS.lifetime });
    const rep = await until(() => eventsOf("ref_replay").length >= 6 && eventsOf("ref_replay"), "the replay");
    assert.equal(rep[5]!.id, rep[0]!.id, "the replay is the first delivery again");
    const log = (await (await fetch(`${base}/__mock/polar/deliveries?email=replay@example.test`)).json()) as { deliveries: { webhookId: string; attempt: number; status: number }[] };
    assert.equal(log.deliveries.filter((d) => d.webhookId === rep[0]!.id).map((d) => d.attempt).join(","), "1,2");

    await control({ email: "old@example.test", wrongVersion: true });
    await pay({ email: "old@example.test", ref: "ref_old", product: FAKE_PRODUCT_IDS.lifetime });
    const old = await until(() => eventsOf("ref_old").length >= 1 && eventsOf("ref_old"), "a 2026-04 delivery");
    assert.equal(old[0]!.version, "2026-04");
    assert.match(old[0]!.error ?? "", /wrong_version/);
  });

  it("failCheckout: a held paid checkout fails instead — its objects vanish, its queued deliveries are dropped", async () => {
    await control({ email: "late-fail@example.test", pendingUntilWebhook: true, webhookDelayMs: 60_000 });
    const { sessionId } = await pay({ email: "late-fail@example.test", ref: "ref_late_fail", product: FAKE_PRODUCT_IDS.monthly });
    assert.equal((await provider.retrieveCheckout(sessionId)).state, "processing");
    const r = await control({ action: "failCheckout", email: "late-fail@example.test", await: true });
    assert.deepEqual(r.events, ["checkout.updated"]);
    const got = eventsOf("ref_late_fail");
    assert.equal(got.length, 1);
    assert.ok(got[0]!.event?.kind === "checkout" && got[0]!.event.checkout.state === "failed");
    assert.equal((await provider.retrieveCheckout(sessionId)).state, "failed");
    assert.deepEqual(await provider.ordersOfCheckout(sessionId), []);
  });

  it("forget: a member's customers, objects and delivery log are gone; a new checkout starts from no past", async () => {
    await pay({ email: "lease@example.test", ref: "ref_lease", product: FAKE_PRODUCT_IDS.monthly });
    await until(() => eventsOf("ref_lease").length >= 6, "first lease paid");
    const f = (await (await fetch(`${base}/__mock/polar/forget`, { method: "POST", body: JSON.stringify({ email: "lease@example.test" }) })).json()) as { customers: number };
    assert.equal(f.customers, 1);
    assert.equal(await provider.findCustomerByRef("ref_lease"), null);
    const log = (await (await fetch(`${base}/__mock/polar/deliveries?email=lease@example.test`)).json()) as { deliveries: unknown[] };
    assert.deepEqual(log.deliveries, []);
    const { page } = await pay({ email: "lease@example.test", ref: "ref_lease", product: FAKE_PRODUCT_IDS.monthly });
    assert.equal(page.status, 303, "not 'already subscribed'");
  });

  it("API faults: rateLimit → 429 Retry-After, serverError → 503 (the adapter retries a GET once)", async () => {
    await control({ rateLimit: 1 });
    const limited = await fetch(`${base}/polar/v1/subscriptions/?limit=1`, { headers: { authorization: "Bearer t", "polar-version": "2027-01" } });
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get("retry-after"), "1");
    await control({ serverError: 1 });
    assert.deepEqual(await provider.listSubscriptions("0b5e1a7c-6f3d-4c11-9a01-000000000777"), [], "one 503, then the retry answers");
  });

  it("seeds a member the web's rows already name; the portal session points at that customer's portal; invoices", async () => {
    const seeded = (await (
      await fetch(`${base}/__mock/polar/seed`, {
        method: "POST",
        body: JSON.stringify({
          customer: { email: "seeded@example.test", externalId: "ref_seeded" },
          subscription: { product: "monthly", status: "active" },
          orders: [{ totalCents: 500, createdAt: new Date(Date.now() - 20 * 86_400_000).toISOString() }],
        }),
      })
    ).json()) as { customerId: string; subscriptionId: string; orderIds: string[] };
    assert.equal(await provider.findCustomerByRef("ref_seeded"), seeded.customerId);
    const [s] = await provider.listSubscriptions(seeded.customerId);
    assert.equal(s!.subscriptionId, seeded.subscriptionId);
    const [o] = await provider.listOrders(seeded.customerId);
    assert.equal(o!.subscriptionId, seeded.subscriptionId);
    const pdf = await fetch(await provider.invoiceUrl(o!.orderId));
    assert.equal(pdf.headers.get("content-type"), "application/pdf");
    const cards = await provider.listPaymentMethods(seeded.customerId);
    assert.equal(cards[0]?.last4, "4242");
    const { url } = await provider.portalSession(seeded.customerId, "http://localhost:3000/settings/membership");
    assert.match(url, new RegExp(`/polar/portal/${seeded.customerId}\\?customer_session_token=`));
    assert.equal((await fetch(url)).status, 200);
    await provider.updateCustomerEmail(seeded.customerId, "seeded2@example.test");
    const st = (await (await fetch(`${base}/__mock/polar/state`)).json()) as { customerEmailUpdates: string[] };
    assert.ok(st.customerEmailUpdates.includes(seeded.customerId));
  });
});

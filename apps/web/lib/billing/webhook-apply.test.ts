// The provider-neutral webhook pipeline with the in-memory provider (lib/billing/providers/memory): every effect that
// moves money or access runs once per object, whatever the duplicates, and lifetime/refund/dispute rules hold.
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import type { ApplyOutcome, LifetimeOutcome } from "./entitlement";
import type { EntitlementSummary } from "./entitlement-rules";
import { createMemoryProvider, type MemoryProvider } from "./providers/memory";
import type { OrderSnapshot, SubscriptionSnapshot } from "./providers/types";
import { handleBillingEvent, proRataRefundCents, unusedFraction, type WebhookApplyDeps } from "./webhook-apply";

const DAY = 86_400_000;
const NOW = new Date("2026-12-23T12:00:00Z");
const SUMMARY = { entitled: true } as EntitlementSummary;
const USER = { id: 7n, referenceId: "ref_7", billingCustomerId: null as string | null };

function harness(p: MemoryProvider) {
  const effects = new Map<string, "running" | "applied" | "error">();
  const log = { failures: [] as string[], moneyBack: [] as Date[], reports: [] as string[], snapshots: [] as SubscriptionSnapshot[], lifetimes: [] as OrderSnapshot[] };
  let applyResult: (s: SubscriptionSnapshot) => ApplyOutcome = () => ({ status: "applied", changed: true, userId: USER.id, userRef: USER.referenceId, entitlement: SUMMARY });
  let lifetimeResult: (o: OrderSnapshot) => LifetimeOutcome = () => ({ status: "applied", changed: true, userId: USER.id, userRef: USER.referenceId, entitlement: SUMMARY });
  const deps: WebhookApplyDeps = {
    provider: "memory",
    api: p,
    applySnapshot: async (s) => {
      log.snapshots.push(s);
      return applyResult(s);
    },
    applyLifetime: async (o) => {
      log.lifetimes.push(o);
      return lifetimeResult(o);
    },
    productKeyOf: (id) => p.productKeyOf(id),
    resolveUser: async (keys) => (keys.customerRef === USER.referenceId || keys.customerId ? USER : null),
    recordFailure: async (_id, _at, reason) => {
      log.failures.push(reason);
      return 1;
    },
    backlogPending: async () => false,
    claimEffect: async (key) => {
      const s = effects.get(key);
      if (s === "applied" || s === "running") return false;
      effects.set(key, "running");
      return true;
    },
    finishEffect: async (key, ok) => {
      effects.set(key, ok ? "applied" : "error");
    },
    recordMoneyBack: async (_id, at) => {
      log.moneyBack.push(at);
    },
    report: async (action) => {
      log.reports.push(action);
    },
    warn: () => undefined,
    now: () => p.clock.now,
  };
  return {
    deps,
    log,
    effects,
    onApply: (f: typeof applyResult) => (applyResult = f),
    onLifetime: (f: typeof lifetimeResult) => (lifetimeResult = f),
  };
}

async function checkoutAndPay(p: MemoryProvider, productKey: "monthly" | "yearly" | "lifetime", trial = false) {
  const { sessionId } = await p.createCheckout({
    productKey, productId: p.productId(productKey)!, customerRef: USER.referenceId, customerId: null, email: "m@x.test", name: null,
    metadata: {}, trial, successUrl: "https://x.test/a", returnUrl: "https://x.test/b", theme: "system",
  });
  return p.pay(sessionId);
}

describe("handleBillingEvent", () => {
  let p: MemoryProvider;
  beforeEach(() => {
    p = createMemoryProvider({ now: NOW });
  });

  it("applies a subscription snapshot and reports a renewal failure once", async () => {
    const h = harness(p);
    const { subscription } = await checkoutAndPay(p, "monthly");
    const ok = await handleBillingEvent({ kind: "subscription", snapshot: subscription!, paymentFailed: false }, h.deps);
    assert.equal(ok.status, "applied");
    const failed = await handleBillingEvent({ kind: "subscription", snapshot: { ...subscription!, status: "past_due" }, paymentFailed: true }, h.deps);
    assert.equal(failed.paymentFailed, true);
    assert.deepEqual(h.log.failures, ["renewal_failed"]);
  });

  it("cancels a duplicate entitled subscription at its period end exactly once across redeliveries", async () => {
    const h = harness(p);
    const { subscription } = await checkoutAndPay(p, "monthly");
    h.onApply(() => ({ status: "duplicate", changed: false, userId: USER.id, userRef: USER.referenceId, entitlement: SUMMARY, kept: "sub_kept" }));
    for (let i = 0; i < 3; i++) await handleBillingEvent({ kind: "subscription", snapshot: subscription!, paymentFailed: false }, h.deps);
    assert.equal(p.state.calls.filter((c) => c.method === "scheduleCancel").length, 1);
    assert.deepEqual(h.log.reports, ["billing.duplicate_subscription_cancelled"]);
  });

  it("cancels now a live subscription that a lifetime purchase supersedes, once", async () => {
    const h = harness(p);
    const { subscription } = await checkoutAndPay(p, "monthly");
    h.onApply(() => ({ status: "superseded", changed: false, userId: USER.id, userRef: USER.referenceId, entitlement: SUMMARY, live: true }));
    await handleBillingEvent({ kind: "subscription", snapshot: subscription!, paymentFailed: false }, h.deps);
    await handleBillingEvent({ kind: "subscription", snapshot: subscription!, paymentFailed: false }, h.deps);
    assert.equal(p.state.calls.filter((c) => c.method === "cancelNow").length, 1);
  });

  it("lifetime bought by a paying subscriber: the subscription ends now and its unused days are refunded once", async () => {
    const h = harness(p);
    const { subscription, order: subOrder } = await checkoutAndPay(p, "yearly");
    p.clock.now = new Date(NOW.getTime() + 100 * DAY);
    const { order: lifetime } = await checkoutAndPay(p, "lifetime");
    h.onLifetime(() => ({
      status: "applied", changed: true, userId: USER.id, userRef: USER.referenceId, entitlement: SUMMARY,
      replaced: { subscriptionId: subscription!.subscriptionId, status: "active", currentPeriodEnd: subscription!.currentPeriodEnd },
    }));
    for (let i = 0; i < 2; i++) await handleBillingEvent({ kind: "order", order: lifetime }, h.deps);
    const refunds = p.state.calls.filter((c) => c.method === "refund");
    assert.equal(refunds.length, 1, "exactly one pro-rata refund");
    const [orderId, input] = refunds[0]!.args as [string, { amountCents: number }];
    assert.equal(orderId, subOrder.orderId);
    // ≈ 264 of 365 days left of $50 → about $36.16 (whole days, rounded down)
    assert.ok(input.amountCents > 3500 && input.amountCents < 3700, String(input.amountCents));
    assert.equal(p.state.subscriptions.get(subscription!.subscriptionId)!.status, "cancelled");
    assert.ok(h.log.reports.includes("billing.lifetime_upgrade"));
  });

  it("lifetime bought during a trial: the trial ends now, nothing is refunded", async () => {
    const h = harness(p);
    const { subscription } = await checkoutAndPay(p, "monthly", true);
    const { order: lifetime } = await checkoutAndPay(p, "lifetime");
    h.onLifetime(() => ({
      status: "applied", changed: true, userId: USER.id, userRef: USER.referenceId, entitlement: SUMMARY,
      replaced: { subscriptionId: subscription!.subscriptionId, status: "active", currentPeriodEnd: subscription!.currentPeriodEnd },
    }));
    await handleBillingEvent({ kind: "order", order: lifetime }, h.deps);
    assert.equal(p.state.calls.filter((c) => c.method === "cancelNow").length, 1);
    assert.equal(p.state.calls.filter((c) => c.method === "refund").length, 0);
  });

  it("a full refund of a subscription charge ends that subscription now and applies the provider's state", async () => {
    const h = harness(p);
    const { subscription, order } = await checkoutAndPay(p, "monthly");
    await p.refund(order.orderId, { amountCents: order.refundableCents, reason: "guarantee", comment: null });
    const refunded = p.state.orders.get(order.orderId)!;
    assert.equal(refunded.status, "refunded");
    await handleBillingEvent({ kind: "order", order: refunded }, h.deps);
    await handleBillingEvent({ kind: "order", order: refunded }, h.deps);
    assert.equal(p.state.calls.filter((c) => c.method === "cancelNow").length, 1);
    assert.equal(h.log.snapshots.at(-1)!.status, "cancelled");
    assert.equal(p.state.subscriptions.get(subscription!.subscriptionId)!.status, "cancelled");
  });

  it("a partial refund keeps access (no cancel) and is audited", async () => {
    const h = harness(p);
    const { order } = await checkoutAndPay(p, "monthly");
    await p.refund(order.orderId, { amountCents: 100, reason: "customer_request", comment: null });
    const out = await handleBillingEvent({ kind: "order", order: p.state.orders.get(order.orderId)! }, h.deps);
    assert.equal(p.state.calls.filter((c) => c.method === "cancelNow").length, 0);
    assert.deepEqual(out.audits?.map((a) => a.action), ["billing.refund"]);
  });

  it("a succeeded guarantee refund re-reads the order and records the one money-back", async () => {
    const h = harness(p);
    const { order } = await checkoutAndPay(p, "lifetime");
    await p.refund(order.orderId, { amountCents: order.refundableCents, reason: "guarantee", comment: null });
    const refund = p.state.refunds.at(-1)!;
    await handleBillingEvent({ kind: "refund", refund }, h.deps);
    assert.equal(h.log.moneyBack.length, 1);
    assert.equal(h.log.lifetimes.at(-1)!.status, "refunded");
  });

  it("a lost dispute on a lifetime order revokes it; pending refunds and other events do nothing", async () => {
    const h = harness(p);
    const { order } = await checkoutAndPay(p, "lifetime");
    await handleBillingEvent({ kind: "dispute", dispute: { disputeId: "dp", orderId: order.orderId, customerId: order.customerId, status: "lost", providerTime: NOW } }, h.deps);
    assert.equal(h.log.lifetimes.at(-1)!.status, "void");
    const pending = await handleBillingEvent({ kind: "refund", refund: { ...p.state.refunds[0]!, refundId: "x", orderId: order.orderId, status: "pending" } as never }, h.deps);
    assert.equal(pending.status, "ignored");
    assert.equal((await handleBillingEvent({ kind: "ignored", reason: "unhandled_type" }, h.deps)).status, "ignored");
  });

  it("a failed checkout records the failure for its member", async () => {
    const h = harness(p);
    const out = await handleBillingEvent({ kind: "checkout", checkout: { sessionId: "c", state: "failed", customerId: null, customerRef: USER.referenceId, productId: null, metadata: {}, subscriptionId: null, orderId: null, providerTime: NOW } }, h.deps);
    assert.equal(out.paymentFailed, true);
    assert.deepEqual(h.log.failures, ["checkout_failed"]);
  });

  it("a provider failure inside an effect releases the claim (the retry runs it), then succeeds once", async () => {
    const h = harness(p);
    const { order } = await checkoutAndPay(p, "monthly");
    await p.refund(order.orderId, { amountCents: order.refundableCents, reason: "other", comment: null });
    p.failNext("cancelNow", "unavailable");
    await assert.rejects(handleBillingEvent({ kind: "order", order: p.state.orders.get(order.orderId)! }, h.deps));
    await handleBillingEvent({ kind: "order", order: p.state.orders.get(order.orderId)! }, h.deps);
    assert.equal(p.state.calls.filter((c) => c.method === "cancelNow").length, 2);
    assert.equal([...h.effects.values()].filter((v) => v === "applied").length, 1);
  });

  it("orders of a product we do not sell are ignored", async () => {
    const h = harness(p);
    const out = await handleBillingEvent({ kind: "order", order: { ...(await checkoutAndPay(p, "monthly")).order, productId: "someone_elses" } }, h.deps);
    assert.equal(out.error, "foreign_product");
  });
});

describe("pro-rata refund math", () => {
  it("counts whole days left over the period, nothing for the last day", () => {
    const start = new Date("2026-12-01T00:00:00Z");
    const end = new Date("2026-12-31T00:00:00Z");
    assert.equal(unusedFraction(start, end, new Date("2026-12-16T00:00:00Z")), 15 / 30);
    assert.equal(unusedFraction(start, end, new Date("2026-12-30T12:00:00Z")), 0);
    assert.equal(unusedFraction(null, end, start), 0);
    assert.equal(proRataRefundCents({ netCents: 500, refundableCents: 500 }, 0.5), 250);
    assert.equal(proRataRefundCents({ netCents: 500, refundableCents: 100 }, 0.5), 100);
    assert.equal(proRataRefundCents({ netCents: 500, refundableCents: 500 }, 0), 0);
  });
});

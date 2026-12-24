// The provider-neutral webhook pipeline with the in-memory provider (lib/billing/providers/memory): every effect that
// moves money or access runs once per object, whatever the duplicates, and lifetime/refund/dispute rules hold.
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import type { ApplyOutcome, LifetimeOutcome } from "./entitlement";
import type { EntitlementSummary } from "./entitlement-rules";
import { createMemoryProvider, type MemoryProvider } from "./providers/memory";
import { BillingProviderError, type BillingProvider, type CallOptions, type OrderSnapshot, type SubscriptionSnapshot } from "./providers/types";
import { WebhookInFlightError } from "@/lib/webhooks/record";
import { handleBillingEvent, proRataRefundCents, providerBudget, unusedFraction, type WebhookApplyDeps } from "./webhook-apply";

const DAY = 86_400_000;
const NOW = new Date("2026-12-23T12:00:00Z");
const SUMMARY = { entitled: true } as EntitlementSummary;
const USER = { id: 7n, referenceId: "ref_7", billingCustomerId: null as string | null };

function harness(p: MemoryProvider) {
  const effects = new Map<string, "running" | "applied" | "error">();
  const log = {
    failures: [] as string[], moneyBack: [] as Date[], reports: [] as string[], snapshots: [] as SubscriptionSnapshot[], lifetimes: [] as OrderSnapshot[],
    meta: [] as { action: string; targetId: string | null; meta: Record<string, string | number | boolean> }[],
    alerts: [] as { message: string; context: Record<string, string> }[],
  };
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
      if (s === "applied") return "done";
      if (s === "running") return "in_flight";
      effects.set(key, "running");
      return "claimed";
    },
    finishEffect: async (key, ok) => {
      effects.set(key, ok ? "applied" : "error");
    },
    recordMoneyBack: async (_id, at) => {
      log.moneyBack.push(at);
    },
    report: async (action, _userId, targetId, meta = {}) => {
      log.reports.push(action);
      log.meta.push({ action, targetId, meta });
    },
    warn: () => undefined,
    alert: (message, context) => void log.alerts.push({ message, context }),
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

  // ── Security review fixes ────────────────────────────────────────────────────────────────────────────────────
  const lifetimeGrant = (h: ReturnType<typeof harness>) =>
    h.onLifetime(() => ({ status: "applied", changed: true, userId: USER.id, userRef: USER.referenceId, entitlement: SUMMARY }));
  const callsOf = (method: string) => p.state.calls.filter((c) => c.method === method);

  it("M1: an effect another attempt is still running throws a retryable error (never `done`, never a 200)", async () => {
    const h = harness(p);
    const { subscription } = await checkoutAndPay(p, "monthly");
    const { order: lifetime } = await checkoutAndPay(p, "lifetime");
    lifetimeGrant(h);
    h.effects.set(`lifetime-cancel:${subscription!.subscriptionId}`, "running");
    await assert.rejects(handleBillingEvent({ kind: "order", order: lifetime }, h.deps), (err: unknown) => err instanceof WebhookInFlightError);
    assert.equal(callsOf("cancelNow").length, 0);
    assert.equal(callsOf("refund").length, 0);
  });

  it("M1: the webhook's provider budget: no read retry, ≤ 3 s per call, a retryable timeout once 8 s are spent", () => {
    let t = 1_000_000;
    const next = providerBudget(undefined, undefined, () => t);
    assert.deepEqual(next(), { timeoutMs: 3_000, retry: false });
    t += 6_500;
    assert.deepEqual(next(), { timeoutMs: 1_500, retry: false });
    t += 1_400;
    assert.throws(() => next(), (err: unknown) => err instanceof BillingProviderError && err.kind === "timeout");
  });

  it("M1: every provider call of a delivery carries the budget's options (cancel, refund, reads)", async () => {
    const h = harness(p);
    const seen: { method: string; options: CallOptions | undefined }[] = [];
    const lastArg: Record<string, number> = { listSubscriptions: 1, listOrders: 1, cancelNow: 1, refund: 2, retrieveOrder: 1, retrieveSubscription: 1, scheduleCancel: 2 };
    h.deps.api = new Proxy(p, {
      get(target, prop, recv) {
        const v = Reflect.get(target, prop, recv);
        if (typeof prop !== "string" || !(prop in lastArg) || typeof v !== "function") return v;
        return (...args: unknown[]) => {
          seen.push({ method: prop, options: args[lastArg[prop]!] as CallOptions | undefined });
          return (v as (...a: unknown[]) => unknown).apply(target, args);
        };
      },
    }) as BillingProvider;
    h.deps.callOptions = () => ({ timeoutMs: 1234, retry: false });
    await checkoutAndPay(p, "monthly");
    p.clock.now = new Date(NOW.getTime() + 5 * DAY);
    const { order: lifetime } = await checkoutAndPay(p, "lifetime");
    lifetimeGrant(h);
    await handleBillingEvent({ kind: "order", order: lifetime }, h.deps);
    assert.deepEqual([...new Set(seen.map((x) => x.method))].sort(), ["cancelNow", "listOrders", "listSubscriptions", "refund"]);
    for (const x of seen) assert.deepEqual({ timeoutMs: x.options?.timeoutMs, retry: x.options?.retry }, { timeoutMs: 1234, retry: false }, x.method);
  });

  it("M2 (review R1): a refund that failed after a successful cancel is made by the retry, once, with its audit rows", async () => {
    const h = harness(p);
    const { subscription, order: charge } = await checkoutAndPay(p, "monthly");
    p.clock.now = new Date(NOW.getTime() + 5 * DAY);
    const { order: lifetime } = await checkoutAndPay(p, "lifetime");
    lifetimeGrant(h);
    p.failNext("refund", "timeout");
    await assert.rejects(handleBillingEvent({ kind: "order", order: lifetime }, h.deps));
    assert.equal(p.state.subscriptions.get(subscription!.subscriptionId)!.status, "cancelled", "the cancel landed before the refund failed");
    assert.deepEqual(h.log.reports.filter((r) => r.startsWith("billing.lifetime_upgrade")), ["billing.lifetime_upgrade", "billing.lifetime_upgrade_refund_failed"]);
    const failedAudit = h.log.meta.find((m) => m.action === "billing.lifetime_upgrade_refund_failed")!;
    assert.deepEqual(failedAudit.meta, { subscription: subscription!.subscriptionId, order: charge.orderId, error: "timeout" }, "ids and the error kind only");
    // The provider retries the delivery: the refund is made once; the cancel is not repeated.
    await handleBillingEvent({ kind: "order", order: lifetime }, h.deps);
    await handleBillingEvent({ kind: "order", order: lifetime }, h.deps);
    const refunds = callsOf("refund");
    assert.equal(refunds.length, 2, "the failed attempt and the one that landed");
    assert.equal(p.state.refunds.length, 1, "refunded once");
    assert.equal(refunds[1]!.args[0], charge.orderId);
    assert.equal(callsOf("cancelNow").length, 1);
    const done = h.log.meta.filter((m) => m.action === "billing.lifetime_upgrade" && m.meta.refundCents);
    assert.equal(done.length, 1);
    assert.equal(done[0]!.meta.refundCents, p.state.refunds[0]!.amountCents);
    assert.ok((p.state.refunds[0]!.amountCents) > 300, String(p.state.refunds[0]!.amountCents));
  });

  it("M2: a refund that landed at the provider but timed out here is not made again", async () => {
    const h = harness(p);
    const { order: charge } = await checkoutAndPay(p, "monthly");
    p.clock.now = new Date(NOW.getTime() + 5 * DAY);
    const { order: lifetime } = await checkoutAndPay(p, "lifetime");
    lifetimeGrant(h);
    const realRefund = p.refund.bind(p);
    let lost = true;
    p.refund = async (orderId, input, options) => {
      const out = await realRefund(orderId, input, options);
      if (lost) {
        lost = false;
        throw new BillingProviderError("provider timed out", "timeout");
      }
      return out;
    };
    await assert.rejects(handleBillingEvent({ kind: "order", order: lifetime }, h.deps));
    await handleBillingEvent({ kind: "order", order: lifetime }, h.deps);
    assert.equal(p.state.refunds.length, 1);
    assert.equal(p.state.refunds[0]!.orderId, charge.orderId);
    assert.ok(h.log.reports.includes("billing.lifetime_upgrade"));
  });

  it("M3a (review R2): lifetime ends a provider-paused and a long past-due subscription too; nothing unpaid is refunded", async () => {
    for (const patch of [
      { status: "paused" as const, providerStatus: "paused" },
      { status: "past_due" as const, providerStatus: "past_due", currentPeriodEnd: new Date(NOW.getTime() - DAY) },
    ]) {
      p = createMemoryProvider({ now: NOW });
      const h = harness(p);
      const { subscription } = await checkoutAndPay(p, "monthly");
      p.state.subscriptions.set(subscription!.subscriptionId, { ...subscription!, ...patch });
      p.clock.now = new Date(NOW.getTime() + 40 * DAY);
      const { order: lifetime } = await checkoutAndPay(p, "lifetime");
      lifetimeGrant(h);
      await handleBillingEvent({ kind: "order", order: lifetime }, h.deps);
      assert.deepEqual(callsOf("cancelNow").map((c) => c.args[0]), [subscription!.subscriptionId], patch.status);
      assert.equal(callsOf("refund").length, 0, `${patch.status}: the last paid month is used up`);
    }
  });

  it("M3a: a subscription event after lifetime (superseded) cancels it and refunds a charge made after the lifetime order, once", async () => {
    const h = harness(p);
    const { subscription, order: charge } = await checkoutAndPay(p, "monthly");
    p.clock.now = new Date(NOW.getTime() + 20 * DAY);
    const { order: lifetime } = await checkoutAndPay(p, "lifetime");
    // Dunning succeeded after the lifetime purchase: a new charge of the old subscription.
    p.clock.now = new Date(NOW.getTime() + 31 * DAY);
    const late: OrderSnapshot = {
      ...p.state.orders.get(lifetime.orderId)!, orderId: "ord_late", productId: p.productId("monthly"), subscriptionId: subscription!.subscriptionId,
      kind: "subscription_cycle", totalCents: 500, netCents: 500, refundableCents: 500, createdAt: p.clock.now, providerTime: p.clock.now,
    };
    p.state.orders.set(late.orderId, late);
    const renewed = { ...subscription!, currentPeriodStart: p.clock.now, currentPeriodEnd: new Date(p.clock.now.getTime() + 30 * DAY), providerTime: p.clock.now };
    p.state.subscriptions.set(renewed.subscriptionId, renewed);
    h.onApply(() => ({ status: "superseded", changed: false, userId: USER.id, userRef: USER.referenceId, entitlement: SUMMARY, live: true, lifetimeOrderId: lifetime.orderId }));
    for (let i = 0; i < 2; i++) await handleBillingEvent({ kind: "subscription", snapshot: renewed, paymentFailed: false }, h.deps);
    assert.equal(callsOf("cancelNow").length, 1);
    // The paid month's unused days at the lifetime order (2027-01-12 of 12-23 → 01-23: 10 whole days of 31), and the
    // late charge in full; each once.
    assert.deepEqual(p.state.refunds.map((r) => [r.orderId, r.amountCents]), [[charge.orderId, Math.floor((500 * 10) / 31)], ["ord_late", 500]]);
    assert.ok(h.log.reports.includes("billing.lifetime_late_charge_refunded"));
  });

  it("a subscription event beside a store lifetime ends the subscription once and never looks the store's id up here", async () => {
    const h = harness(p);
    const { subscription } = await checkoutAndPay(p, "monthly");
    h.onApply(() => ({ status: "superseded", changed: false, userId: USER.id, userRef: USER.referenceId, entitlement: SUMMARY, live: true, lifetimeOrderId: "app_store:200" }));
    const event = { kind: "subscription" as const, snapshot: subscription!, paymentFailed: false };
    for (let i = 0; i < 2; i++) await handleBillingEvent(event, h.deps);
    assert.equal(callsOf("scheduleCancel").length, 1, "paid up: at its period end");
    assert.deepEqual([callsOf("cancelNow").length, callsOf("retrieveOrder").length, p.state.refunds.length], [0, 0, 0]);
    assert.ok(h.log.reports.includes("billing.store_purchase_replaces_web"));
  });

  it("M3c: the pro-rata fraction uses the charge's own month, not a period end a deferred pause moved", async () => {
    const h = harness(p);
    const { subscription, order: charge } = await checkoutAndPay(p, "monthly");
    // PAUSE_MODE=defer moved the next renewal a month out.
    await p.deferRenewal(subscription!.subscriptionId, new Date(NOW.getTime() + 60 * DAY));
    p.clock.now = new Date(NOW.getTime() + 15 * DAY);
    const { order: lifetime } = await checkoutAndPay(p, "lifetime");
    lifetimeGrant(h);
    await handleBillingEvent({ kind: "order", order: lifetime }, h.deps);
    // Charged 2026-12-23 for the month to 2027-01-23 (31 days); bought lifetime on 2027-01-07 → 15 whole days left.
    assert.deepEqual(p.state.refunds.map((r) => [r.orderId, r.amountCents]), [[charge.orderId, Math.floor((500 * 15) / 31)]]);
  });

  it("L6: the pro-rata refund targets the period charge, not a later plan-change proration charge", async () => {
    const h = harness(p);
    const { subscription, order: charge } = await checkoutAndPay(p, "monthly");
    p.clock.now = new Date(NOW.getTime() + 3 * DAY);
    const proration: OrderSnapshot = { ...charge, orderId: "ord_proration", kind: "subscription_update", totalCents: 120, netCents: 120, refundableCents: 120, createdAt: p.clock.now, providerTime: p.clock.now };
    p.state.orders.set(proration.orderId, proration);
    p.clock.now = new Date(NOW.getTime() + 5 * DAY);
    const { order: lifetime } = await checkoutAndPay(p, "lifetime");
    lifetimeGrant(h);
    await handleBillingEvent({ kind: "order", order: lifetime }, h.deps);
    assert.equal(callsOf("cancelNow")[0]!.args[0], subscription!.subscriptionId);
    assert.deepEqual(p.state.refunds.map((r) => r.orderId), [charge.orderId]);
  });

  it("L4: a zero-amount lifetime outcome is recorded as its own outcome (no grant, no subscription ended)", async () => {
    const h = harness(p);
    await checkoutAndPay(p, "monthly");
    const { order: lifetime } = await checkoutAndPay(p, "lifetime");
    h.onLifetime(() => ({ status: "zero_amount", changed: false }));
    const out = await handleBillingEvent({ kind: "order", order: { ...lifetime, totalCents: 0, netCents: 0 } }, h.deps);
    assert.deepEqual([out.status, out.error], ["ignored", "zero_amount"]);
    assert.equal(callsOf("cancelNow").length, 0);
    assert.equal(out.paidAt, null);
  });

  it("M5: an unmatched paid order or entitled subscription raises an alert with ids only", async () => {
    const h = harness(p);
    const { subscription, order } = await checkoutAndPay(p, "monthly");
    h.deps.resolveUser = async () => null;
    h.onApply(() => ({ status: "unmatched", changed: false }));
    h.onLifetime(() => ({ status: "unmatched", changed: false }));
    await handleBillingEvent({ kind: "order", order }, h.deps);
    await handleBillingEvent({ kind: "subscription", snapshot: subscription!, paymentFailed: false }, h.deps);
    const { order: lifetime } = await checkoutAndPay(p, "lifetime");
    await handleBillingEvent({ kind: "order", order: lifetime }, h.deps);
    // Not money: an ended subscription or a pending order that maps to nobody is no alert.
    await handleBillingEvent({ kind: "subscription", snapshot: { ...subscription!, status: "expired", currentPeriodEnd: NOW }, paymentFailed: false }, h.deps);
    await handleBillingEvent({ kind: "order", order: { ...order, status: "pending" } }, h.deps);
    assert.deepEqual(h.log.alerts, [
      { message: "billing.unmatched_paid_object", context: { kind: "order", object: order.orderId } },
      { message: "billing.unmatched_paid_object", context: { kind: "subscription", object: subscription!.subscriptionId } },
      { message: "billing.unmatched_paid_object", context: { kind: "order", object: lifetime.orderId } },
    ]);
    assert.ok(!JSON.stringify(h.log.alerts).includes("@"), "no email");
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

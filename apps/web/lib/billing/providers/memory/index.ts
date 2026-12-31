// An in-memory BillingProvider for unit and integration tests. It is also the proof that the neutral interface is
// enough for a second adapter: nothing here knows any real provider. State is plain maps the test can inspect and
// drive (`pay`, `renew`, `failRenewal`, …); every mutation bumps the object's providerTime by one second so ordering
// rules can be tested deterministically. Webhooks: `sign` produces a delivery the adapter's own `verifyWebhook` accepts.
import { randomUUID } from "node:crypto";
import { signStandardWebhook, verifyStandardWebhook, readStandardHeaders, whsecKey } from "../standard-webhooks";
import {
  BillingProviderError,
  WebhookVerificationError,
  type BillingEvent,
  type BillingProvider,
  type CheckoutSnapshot,
  type OrderSnapshot,
  type ProductKey,
  type RefundSnapshot,
  type SubscriptionSnapshot,
  type VerifiedDelivery,
} from "../types";

const DAY = 86_400_000;

export type MemoryProvider = BillingProvider & {
  state: {
    subscriptions: Map<string, SubscriptionSnapshot>;
    orders: Map<string, OrderSnapshot>;
    checkouts: Map<string, CheckoutSnapshot & { productKey: ProductKey; trial: boolean; email: string }>;
    refunds: RefundSnapshot[];
    customers: Map<string, { customerId: string; customerRef: string; email: string }>;
    calls: { method: string; args: unknown[] }[];
  };
  clock: { now: Date };
  /** Completes a checkout: creates the customer, the order and (subscriptions) the subscription. */
  pay(sessionId: string): { order: OrderSnapshot; subscription: SubscriptionSnapshot | null };
  /** A signed delivery of `event` (type + data object), verifiable by this provider. */
  sign(type: string, data: object, opts?: { id?: string; at?: Date }): { body: string; headers: Headers };
  /** Makes the next N calls of `method` fail with `kind`. */
  failNext(method: string, kind: BillingProviderError["kind"], times?: number): void;
};

export const MEMORY_SECRET = "whsec_" + Buffer.from("memory-provider-secret-32-bytes!").toString("base64");

export function createMemoryProvider(opts: { now?: Date; products?: Partial<Record<ProductKey, string>> } = {}): MemoryProvider {
  const clock = { now: opts.now ?? new Date("2026-12-23T12:00:00Z") };
  const products: Record<ProductKey, string> = { monthly: "mem_monthly", yearly: "mem_yearly", lifetime: "mem_lifetime", ...opts.products };
  const prices: Record<ProductKey, number> = { monthly: 500, yearly: 5000, lifetime: 20000 };
  const state: MemoryProvider["state"] = {
    subscriptions: new Map(),
    orders: new Map(),
    checkouts: new Map(),
    refunds: [],
    customers: new Map(),
    calls: [],
  };
  const failures = new Map<string, { kind: BillingProviderError["kind"]; times: number }>();
  let tick = 0;
  const stamp = () => new Date(clock.now.getTime() + ++tick * 1000);
  const keyOf = (id: string | null | undefined): ProductKey | null =>
    (Object.entries(products).find(([, v]) => v === id)?.[0] as ProductKey | undefined) ?? null;
  const record = (method: string, ...args: unknown[]) => {
    state.calls.push({ method, args });
    const f = failures.get(method);
    if (f && f.times > 0) {
      f.times -= 1;
      throw new BillingProviderError(`memory ${method} failed`, f.kind, f.kind === "not_found" ? 404 : 503);
    }
  };
  const sub = (id: string) => {
    const s = state.subscriptions.get(id);
    if (!s) throw new BillingProviderError("not found", "not_found", 404);
    return s;
  };
  const put = (s: SubscriptionSnapshot, patch: Partial<SubscriptionSnapshot>) => {
    const next = { ...s, ...patch, providerTime: stamp() };
    state.subscriptions.set(s.subscriptionId, next);
    return next;
  };

  const provider: MemoryProvider = {
    info: { id: "memory", displayName: "Memory Pay", legalName: "Memory Pay Ltd", website: "https://memory.invalid", merchantOfRecord: true, pricesIncludeTax: true },
    capabilities: { planChangePreview: false, paymentMethodUpdate: "portal", deferRenewal: true, providerPause: true },
    productId: (key) => products[key],
    productKeyOf: keyOf,
    state,
    clock,

    async createCheckout(input) {
      record("createCheckout", input);
      const sessionId = `chk_${randomUUID()}`;
      state.checkouts.set(sessionId, {
        sessionId, state: "open", customerId: input.customerId, customerRef: input.customerRef, productId: input.productId,
        metadata: input.metadata, subscriptionId: null, orderId: null, providerTime: stamp(),
        productKey: input.productKey, trial: input.trial && input.productKey !== "lifetime", email: input.email,
      });
      return { sessionId, checkoutUrl: `https://pay.memory.invalid/${sessionId}` };
    },
    async retrieveCheckout(sessionId) {
      record("retrieveCheckout", sessionId);
      const c = state.checkouts.get(sessionId);
      if (!c) throw new BillingProviderError("not found", "not_found", 404);
      return {
        sessionId: c.sessionId, state: c.state, customerId: c.customerId, customerRef: c.customerRef, productId: c.productId,
        metadata: c.metadata, subscriptionId: c.subscriptionId, orderId: c.orderId, providerTime: c.providerTime,
        url: c.state === "open" ? `https://pay.memory.invalid/${c.sessionId}` : null, expiresAt: null,
      };
    },
    async ordersOfCheckout(sessionId) {
      record("ordersOfCheckout", sessionId);
      const c = state.checkouts.get(sessionId);
      return c?.orderId ? [state.orders.get(c.orderId)!] : [];
    },
    async findCustomerByRef(ref) {
      record("findCustomerByRef", ref);
      return [...state.customers.values()].find((c) => c.customerRef === ref)?.customerId ?? null;
    },
    async updateCustomerEmail(customerId, email) {
      record("updateCustomerEmail", customerId, email);
      const c = state.customers.get(customerId);
      if (c) c.email = email;
    },
    async deleteCustomer(customerId) {
      record("deleteCustomer", customerId);
      if (!state.customers.delete(customerId)) return;
      const at = stamp();
      for (const s of state.subscriptions.values()) {
        if (s.customerId === customerId && s.status !== "cancelled" && s.status !== "expired") put(s, { status: "cancelled", providerStatus: "canceled", cancelAtPeriodEnd: false, endedAt: at, currentPeriodEnd: at });
      }
    },
    async listSubscriptions(customerId) {
      record("listSubscriptions", customerId);
      return [...state.subscriptions.values()].filter((s) => s.customerId === customerId);
    },
    async retrieveSubscription(id) {
      record("retrieveSubscription", id);
      return sub(id);
    },
    async scheduleCancel(id, input) {
      record("scheduleCancel", id, input);
      put(sub(id), { cancelAtPeriodEnd: true });
    },
    async undoScheduledCancel(id) {
      record("undoScheduledCancel", id);
      put(sub(id), { cancelAtPeriodEnd: false });
    },
    async cancelNow(id) {
      record("cancelNow", id);
      const s = sub(id);
      if (s.status === "cancelled" || s.status === "expired") return;
      const at = stamp();
      put(s, { status: "cancelled", providerStatus: "canceled", cancelAtPeriodEnd: false, endedAt: at, currentPeriodEnd: at });
    },
    async changePlan(id, request) {
      record("changePlan", id, request);
      const s = sub(id);
      if (request.timing === "now") put(s, { productId: request.productId, interval: keyOf(request.productId) === "yearly" ? "year" : "month", scheduledChange: null });
      else put(s, { scheduledChange: { productId: request.productId, effectiveAt: s.currentPeriodEnd ?? clock.now } });
    },
    async cancelPlanChange(id) {
      record("cancelPlanChange", id);
      put(sub(id), { scheduledChange: null });
    },
    async deferRenewal(id, at) {
      record("deferRenewal", id, at);
      put(sub(id), { currentPeriodEnd: at });
    },
    async setProviderPause(id, paused) {
      record("setProviderPause", id, paused);
      put(sub(id), paused ? { status: "paused", providerStatus: "paused", pausedAt: stamp() } : { status: "active", providerStatus: "active", pausedAt: null });
    },
    async listOrders(customerId) {
      record("listOrders", customerId);
      return [...state.orders.values()].filter((o) => o.customerId === customerId).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    },
    async retrieveOrder(orderId) {
      record("retrieveOrder", orderId);
      const o = state.orders.get(orderId);
      if (!o) throw new BillingProviderError("not found", "not_found", 404);
      return o;
    },
    async invoiceUrl(orderId) {
      record("invoiceUrl", orderId);
      return `https://pay.memory.invalid/invoice/${orderId}`;
    },
    async listPaymentMethods(customerId) {
      record("listPaymentMethods", customerId);
      return [{ id: "pm_1", network: "visa", last4: "4242", expMonth: "12", expYear: "2030", lastUsedAt: null }];
    },
    async refund(orderId, input) {
      record("refund", orderId, input);
      const o = state.orders.get(orderId);
      if (!o) throw new BillingProviderError("not found", "not_found", 404);
      if (input.amountCents > o.refundableCents) throw new BillingProviderError("too much", "rejected", 422);
      const refunded = o.refundedCents + input.amountCents;
      const full = refunded >= o.netCents;
      state.orders.set(orderId, { ...o, refundedCents: refunded, refundableCents: o.netCents - refunded, status: full ? "refunded" : "partially_refunded", providerTime: stamp() });
      const refund: RefundSnapshot = {
        refundId: `rf_${randomUUID()}`, orderId, customerId: o.customerId, subscriptionId: o.subscriptionId, amountCents: input.amountCents,
        status: "succeeded", reason: input.reason, createdAt: clock.now, providerTime: stamp(),
      };
      state.refunds.push(refund);
      return { refundId: refund.refundId };
    },
    async portalSession(customerId, returnUrl) {
      record("portalSession", customerId, returnUrl);
      return { url: `https://pay.memory.invalid/portal/${customerId}` };
    },

    verifyWebhook(rawBody, headers, now = clock.now) {
      const failure = verifyStandardWebhook(rawBody, readStandardHeaders(headers), [whsecKey(MEMORY_SECRET)], Math.floor(now.getTime() / 1000));
      if (failure) throw new WebhookVerificationError(failure);
      const body = JSON.parse(rawBody) as { type: string; at: string; event: BillingEvent };
      return { deliveryId: headers.get("webhook-id")!, type: body.type, occurredAt: new Date(body.at), body, apiVersion: null };
    },
    mapEvent(delivery: VerifiedDelivery): BillingEvent {
      return revive((delivery.body as { event: BillingEvent }).event);
    },
    trimPayload: (delivery) => ({ type: delivery.type }),

    pay(sessionId) {
      const c = state.checkouts.get(sessionId);
      if (!c) throw new Error("no checkout");
      let customer = [...state.customers.values()].find((x) => x.customerRef === c.customerRef);
      if (!customer) {
        customer = { customerId: `cus_${randomUUID()}`, customerRef: c.customerRef!, email: c.email };
        state.customers.set(customer.customerId, customer);
      }
      const at = stamp();
      let subscription: SubscriptionSnapshot | null = null;
      if (c.productKey !== "lifetime") {
        const year = c.productKey === "yearly";
        const end = c.trial ? new Date(at.getTime() + 7 * DAY) : new Date(at.getTime() + (year ? 365 : 30) * DAY);
        subscription = {
          subscriptionId: `sub_${randomUUID()}`, customerId: customer.customerId, customerRef: customer.customerRef, customerEmail: customer.email,
          productId: c.productId!, status: "active", providerStatus: c.trial ? "trialing" : "active", currentPeriodEnd: end, currentPeriodStart: at,
          cancelAtPeriodEnd: false, createdAt: at, endedAt: null, interval: year ? "year" : "month", trial: c.trial ? { start: at, end } : null,
          scheduledChange: null, pausedAt: null, providerTime: at, metadata: c.metadata,
        };
        state.subscriptions.set(subscription.subscriptionId, subscription);
      }
      const total = c.trial ? 0 : prices[c.productKey];
      const order: OrderSnapshot = {
        orderId: `ord_${randomUUID()}`, customerId: customer.customerId, customerRef: customer.customerRef, customerEmail: customer.email,
        productId: c.productId, subscriptionId: subscription?.subscriptionId ?? null, kind: subscription ? "subscription_create" : "purchase",
        status: "paid", totalCents: total, taxCents: 0, netCents: total, refundedCents: 0, refundableCents: total, currency: "usd",
        createdAt: at, providerTime: at, metadata: c.metadata,
      };
      state.orders.set(order.orderId, order);
      state.checkouts.set(sessionId, { ...c, state: "paid", customerId: customer.customerId, orderId: order.orderId, subscriptionId: subscription?.subscriptionId ?? null, providerTime: stamp() });
      return { order, subscription };
    },
    sign(type, data, o = {}) {
      const id = o.id ?? `msg_${randomUUID()}`;
      const at = o.at ?? clock.now;
      const body = JSON.stringify({ type, at: at.toISOString(), event: data });
      const ts = String(Math.floor(clock.now.getTime() / 1000));
      const sig = signStandardWebhook(whsecKey(MEMORY_SECRET), id, ts, body);
      return { body, headers: new Headers({ "webhook-id": id, "webhook-timestamp": ts, "webhook-signature": `v1,${sig}` }) };
    },
    failNext(method, kind, times = 1) {
      failures.set(method, { kind, times });
    },
  };
  return provider;
}

/** JSON turns Dates into strings: bring the snapshot dates back. */
function revive(event: BillingEvent): BillingEvent {
  const dates = (o: Record<string, unknown>, keys: string[]) => {
    for (const k of keys) if (typeof o[k] === "string") o[k] = new Date(o[k] as string);
  };
  const e = JSON.parse(JSON.stringify(event)) as BillingEvent;
  if (e.kind === "subscription") {
    const s = e.snapshot as unknown as Record<string, unknown>;
    dates(s, ["currentPeriodEnd", "currentPeriodStart", "createdAt", "endedAt", "pausedAt", "providerTime"]);
    if (s.trial) dates(s.trial as Record<string, unknown>, ["start", "end"]);
    if (s.scheduledChange) dates(s.scheduledChange as Record<string, unknown>, ["effectiveAt"]);
  } else if (e.kind === "order") dates(e.order as unknown as Record<string, unknown>, ["createdAt", "providerTime"]);
  else if (e.kind === "refund") dates(e.refund as unknown as Record<string, unknown>, ["createdAt", "providerTime"]);
  else if (e.kind === "dispute") dates(e.dispute as unknown as Record<string, unknown>, ["providerTime"]);
  else if (e.kind === "checkout") dates(e.checkout as unknown as Record<string, unknown>, ["providerTime"]);
  return e;
}

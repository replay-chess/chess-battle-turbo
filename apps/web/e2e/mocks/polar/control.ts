// The fake's control surface (tests only; upstream-server.ts mounts it at `/__mock/polar`; typed client: the `billing`
// part of e2e/mocks/upstream-client.ts). Controls that would leak between parallel specs are keyed by the customer's
// email (the checkout's customer_email); lifecycle actions find the member's subscription / order by that email.
//
//   POST /__mock/polar                 {email?, clear?, ...FakeControl}            behaviour (per email, or global)
//                                      {wrongToken: string | "*" | null}            a token the API refuses (global)
//                                      {action, email, subscriptionId?, orderId?, amountCents?, reason?, outcome?, fail?}
//                                        renew | failRenewal | recover | exhaustDunning | cancelAtPeriodEnd |
//                                        endPeriod | refund (full|partial) | dispute (lost|won) | revoke |
//                                        failCheckout {checkoutId?} | redeliver {webhookId}
//                                      → {ok, flowId, events: [types]} (the deliveries start at once; `await: true`
//                                        waits until they are done)
//   POST /__mock/polar/seed            a customer (+ subscription, orders) the web's rows already name
//   POST /__mock/polar/forget {email}   the member's customers and everything they own (a new lease of a pool user)
//   POST /__mock/polar/reset           everything back to empty
//   GET  /__mock/polar/state           objects (ids, statuses, dates; no emails, no names), controls, API calls
//   GET  /__mock/polar/deliveries?email=&type=   the delivered webhooks (attempts, statuses, ids; `body=1` adds bodies)
//   GET  /__mock/polar/customer?email=          the customer's ids (customer, subscriptions, orders, checkouts)
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { productById, productByKey, type FakeProductKey } from "./catalog";
import { deliverFlow, redeliver, type FlowEvent } from "./deliver";
import { disputeOrder, endPeriod, exhaustDunning, failCheckout, failRenewal, isLive, recover, refundOrder, renew, revoke, scheduleCancel } from "./flows";
import { readBody, sendJson, type FakeContext } from "./api";
import {
  DEFAULT_CONTROL,
  iso,
  newCustomer,
  newOrder,
  newSubscription,
  periodEnd,
  touch,
  type DeliveryRecord,
  type FakeControl,
  type Json,
  type Order,
  type OrderStatus,
  type PolarFakeState,
  type Subscription,
  type SubscriptionStatus,
} from "./state";

export type LifecycleAction =
  | "renew"
  | "failRenewal"
  | "recover"
  | "exhaustDunning"
  | "cancelAtPeriodEnd"
  | "endPeriod"
  | "refund"
  | "dispute"
  | "revoke"
  | "failCheckout"
  | "redeliver";

export type ActionInput = {
  action: LifecycleAction;
  email?: string;
  subscriptionId?: string;
  orderId?: string;
  /** refund: `full` (default) or `partial`; dispute: `lost` (default) or `won`. */
  outcome?: "full" | "partial" | "lost" | "won";
  /** refund: the net amount (partial default: half of what is refundable, rounded down). */
  amountCents?: number;
  /** refund: Polar's reason (default customer_request; satisfaction_guarantee for the money-back guarantee). */
  reason?: string;
  /** endPeriod: the renewal charge fails (past_due) instead of succeeding. */
  fail?: boolean;
  /** failCheckout: the checkout (default: the member's newest). */
  checkoutId?: string;
  /** redeliver: the webhook-id to send again. */
  webhookId?: string;
  /** Resolve only after the flow's deliveries are done. */
  await?: boolean;
};

export type SeedInput = {
  customer: { email: string; externalId?: string | null; id?: string; name?: string | null };
  subscription?: {
    id?: string;
    product?: FakeProductKey;
    productId?: string;
    status?: SubscriptionStatus;
    currentPeriodStart?: string;
    currentPeriodEnd?: string;
    trialStart?: string | null;
    trialEnd?: string | null;
    cancelAtPeriodEnd?: boolean;
    pastDueAt?: string | null;
    startedAt?: string;
    metadata?: Record<string, string>;
  };
  orders?: {
    id?: string;
    product?: FakeProductKey;
    productId?: string;
    /** Default: subscription_create when a subscription is seeded, else purchase. */
    billingReason?: "purchase" | "subscription_create" | "subscription_cycle" | "subscription_update";
    totalCents?: number;
    status?: OrderStatus;
    createdAt?: string;
    /** Attach to the seeded subscription (default true when one is seeded and the product is recurring). */
    ofSubscription?: boolean;
  }[];
};

const CONTROL_KEYS = Object.keys(DEFAULT_CONTROL) as (keyof FakeControl)[];

function pickControl(b: Json): Partial<FakeControl> {
  const out: Partial<FakeControl> = {};
  for (const k of CONTROL_KEYS) if (k in b) (out as Json)[k] = b[k];
  return out;
}

/** The member's current subscription: the newest live one, else the newest. */
export function subscriptionOfEmail(state: PolarFakeState, email: string): Subscription | null {
  const subs = state.customersByEmail(email).flatMap((c) => state.subscriptionsOf(c.id));
  subs.sort((a, b) => b.started_at.localeCompare(a.started_at));
  return subs.find(isLive) ?? subs[0] ?? null;
}

/** The member's newest charged order (paid or partly refunded, > $0). */
export function chargedOrderOfEmail(state: PolarFakeState, email: string): Order | null {
  const orders = state.customersByEmail(email).flatMap((c) => state.ordersOf(c.id));
  orders.sort((a, b) => b.created_at.localeCompare(a.created_at));
  return orders.find((o) => (o.status === "paid" || o.status === "partially_refunded") && o.total_amount > 0) ?? null;
}

export function seed(state: PolarFakeState, input: SeedInput): { customerId: string; subscriptionId: string | null; orderIds: string[] } {
  const existing = input.customer.id ? state.customers.get(input.customer.id) : input.customer.externalId ? state.customerByExternalId(input.customer.externalId) : null;
  const customer = existing ?? newCustomer({ email: input.customer.email, externalId: input.customer.externalId ?? null, name: input.customer.name ?? null, id: input.customer.id });
  customer.email = input.customer.email;
  if (input.customer.externalId !== undefined && customer.external_id === null) customer.external_id = input.customer.externalId;
  state.customers.set(customer.id, customer);
  let sub: Subscription | null = null;
  if (input.subscription) {
    const x = input.subscription;
    const product = x.productId ? productById(x.productId) : productByKey(x.product ?? "monthly");
    if (!product?.interval) throw new Error("seed: the subscription's product must be a known recurring product");
    const start = x.currentPeriodStart ? Date.parse(x.currentPeriodStart) : Date.now() - 10 * 86_400_000;
    sub = newSubscription({ customerId: customer.id, product, trialDays: 0, checkoutId: null, metadata: x.metadata ?? {}, id: x.id }, start);
    sub.status = x.status ?? "active";
    sub.started_at = x.startedAt ?? iso(start);
    sub.created_at = sub.started_at;
    sub.current_period_start = iso(start);
    sub.current_period_end = x.currentPeriodEnd ?? iso(periodEnd(start, product.interval));
    sub.trial_start = x.trialStart ?? (sub.status === "trialing" ? iso(start) : null);
    sub.trial_end = x.trialEnd ?? (sub.status === "trialing" ? sub.current_period_end : null);
    sub.cancel_at_period_end = x.cancelAtPeriodEnd ?? false;
    if (sub.cancel_at_period_end) {
      sub.canceled_at = iso(Date.now());
      sub.ends_at = sub.current_period_end;
    }
    sub.past_due_at = x.pastDueAt ?? (sub.status === "past_due" ? iso(Date.now()) : null);
    if (sub.status === "canceled") sub.ended_at = sub.ends_at = iso(Date.now());
    touch(sub);
    state.subscriptions.set(sub.id, sub);
  }
  const orderIds: string[] = [];
  for (const o of input.orders ?? []) {
    const product = o.productId ? productById(o.productId) : o.product ? productByKey(o.product) : sub ? productById(sub.product_id) : productByKey("lifetime");
    if (!product) throw new Error("seed: unknown order product");
    const attach = o.ofSubscription ?? (sub !== null && product.interval !== null);
    const created = o.createdAt ? Date.parse(o.createdAt) : Date.now() - 10 * 86_400_000;
    const order = newOrder(
      {
        customerId: customer.id,
        productId: product.id,
        amount: o.totalCents ?? product.priceCents,
        reason: o.billingReason ?? (attach ? "subscription_create" : "purchase"),
        subscriptionId: attach && sub ? sub.id : null,
        checkoutId: null,
        metadata: sub?.metadata ?? {},
        status: o.status ?? "paid",
        id: o.id,
      },
      created,
    );
    state.orders.set(order.id, order);
    orderIds.push(order.id);
  }
  return { customerId: customer.id, subscriptionId: sub?.id ?? null, orderIds };
}

/**
 * Forgets a member: every customer with this email and everything they own (subscriptions, orders, refunds, disputes,
 * checkouts), their queued deliveries, their delivery log and their controls — as a deleted customer at the provider.
 * A pool user is leased again and again under the same email and reference; each lease starts with no provider past.
 */
export function forget(state: PolarFakeState, email: string): { customers: number } {
  const key = email.toLowerCase();
  const ids = new Set(state.customersByEmail(email).map((c) => c.id));
  for (const id of ids) state.customers.delete(id);
  const gone = (customerId: string | null) => customerId !== null && ids.has(customerId);
  for (const [id, s] of state.subscriptions) if (gone(s.customer_id)) state.subscriptions.delete(id);
  for (const [id, o] of state.orders) if (gone(o.customer_id)) state.orders.delete(id);
  for (const [id, r] of state.refunds) if (gone(r.customer_id)) state.refunds.delete(id);
  for (const [id, d] of state.disputes) if (gone(d.customer_id)) state.disputes.delete(id);
  for (const [id, c] of state.checkouts) {
    if (gone(c.customer_id) || c.customer_email?.toLowerCase() === key) {
      state.canceledFlows.add(`checkout:${id}`);
      state.canceledFlows.add(`checkout-failed:${id}`);
      state.checkouts.delete(id);
    }
  }
  state.deliveries = state.deliveries.filter((d) => d.email !== key && !gone(d.customerId));
  state.controlByEmail.delete(key);
  return { customers: ids.size };
}

/** Runs a lifecycle action; returns the flow (its deliveries already queued) or an error message. */
export async function runAction(ctx: FakeContext, input: ActionInput): Promise<{ flowId: string; events: string[] } | { error: string; status: number }> {
  const { state } = ctx;
  if (input.action === "redeliver") {
    if (!input.webhookId) return { error: "redeliver needs webhookId", status: 422 };
    const done = redeliver(ctx, input.webhookId);
    if (input.await && !(await done)) return { error: "unknown webhookId", status: 404 };
    return { flowId: `redeliver:${input.webhookId}`, events: [] };
  }
  const email = input.email ?? null;
  if (input.action === "failCheckout") {
    // Pay was clicked and the buyer sent on (`confirmed`, pendingUntilWebhook), then the payment failed: nothing it
    // would have created exists, its queued deliveries are dropped, and `checkout.updated` (failed) goes out.
    const c = input.checkoutId
      ? state.checkouts.get(input.checkoutId)
      : [...state.checkouts.values()].filter((k) => k.customer_email?.toLowerCase() === email?.toLowerCase()).sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
    if (!c) return { error: "no checkout for this member", status: 404 };
    if (c.status === "succeeded" && !state.hidden.has(c.id)) return { error: "the checkout's outcome was already delivered", status: 409 };
    state.canceledFlows.add(`checkout:${c.id}`);
    for (const id of [c.paid_subscription_id, c.paid_order_id]) {
      if (!id) continue;
      state.subscriptions.delete(id);
      state.orders.delete(id);
      state.hidden.delete(id);
    }
    state.hidden.delete(c.id);
    c.paid_subscription_id = null;
    c.paid_order_id = null;
    const events = failCheckout(state, c);
    const flowId = `failCheckout:${c.id}`;
    // The held paid flow it replaces is still sleeping in the customer's queue: this one does not wait behind it.
    const delivery = deliverFlow(ctx, { id: flowId, customerId: c.customer_id, email: c.customer_email, events, delayMs: 0, jump: true });
    if (input.await) await delivery;
    return { flowId, events: events.map((e) => e.type) };
  }
  const sub = input.subscriptionId ? (state.subscriptions.get(input.subscriptionId) ?? null) : email ? subscriptionOfEmail(state, email) : null;
  const order = input.orderId ? (state.orders.get(input.orderId) ?? null) : email ? chargedOrderOfEmail(state, email) : null;
  let events: FlowEvent[];
  let customerId: string | null;
  const needSub = (): Subscription | null => sub;
  switch (input.action) {
    case "refund": {
      if (!order) return { error: "no charged order for this member", status: 404 };
      const refundable = order.total_amount - order.refunded_amount;
      if (refundable <= 0) return { error: "order already fully refunded", status: 403 };
      const amount = input.outcome === "partial" ? Math.min(refundable, input.amountCents ?? Math.floor(refundable / 2)) : (input.amountCents ?? refundable);
      events = refundOrder(state, order, { amount, reason: input.reason ?? "customer_request" }).events;
      customerId = order.customer_id;
      break;
    }
    case "dispute": {
      if (!order) return { error: "no charged order for this member", status: 404 };
      events = disputeOrder(state, order, input.outcome === "won" ? "won" : "lost");
      customerId = order.customer_id;
      break;
    }
    default: {
      const s = needSub();
      if (!s) return { error: "no subscription for this member", status: 404 };
      customerId = s.customer_id;
      switch (input.action) {
        case "renew":
          if (!isLive(s)) return { error: `cannot renew a ${s.status} subscription`, status: 409 };
          events = renew(state, s);
          break;
        case "failRenewal":
          if (!isLive(s)) return { error: `cannot renew a ${s.status} subscription`, status: 409 };
          events = failRenewal(state, s);
          break;
        case "recover":
          if (s.status !== "past_due") return { error: "the subscription is not past_due", status: 409 };
          events = recover(state, s);
          break;
        case "exhaustDunning":
          if (s.status !== "past_due") return { error: "the subscription is not past_due", status: 409 };
          events = exhaustDunning(state, s);
          break;
        case "cancelAtPeriodEnd":
          if (!isLive(s) || s.cancel_at_period_end) return { error: "already canceled or scheduled", status: 409 };
          events = scheduleCancel(state, s, input.reason ?? null, null);
          break;
        case "endPeriod":
          if (!isLive(s)) return { error: `the ${s.status} subscription has no period to end`, status: 409 };
          events = endPeriod(state, s, input.fail === true);
          break;
        case "revoke":
          if (s.status === "canceled") return { error: "already canceled", status: 409 };
          events = revoke(state, s);
          break;
        default:
          return { error: `unknown action ${String(input.action)}`, status: 422 };
      }
    }
  }
  const flowId = `${input.action}:${randomUUID().slice(0, 8)}`;
  const flowEmail = state.emailOfCustomer(customerId);
  const delivery = deliverFlow(ctx, { id: flowId, customerId, email: flowEmail, events, delayMs: Math.min(state.controlFor(flowEmail).webhookDelayMs, 200) });
  if (input.await) await delivery;
  return { flowId, events: events.map((e) => e.type) };
}

function stateDump(state: PolarFakeState): Json {
  return {
    control: state.control,
    controlledEmails: state.controlByEmail.size,
    wrongToken: state.wrongToken ? "set" : null,
    customers: [...state.customers.values()].map((c) => ({ id: c.id, externalId: c.external_id })),
    checkouts: [...state.checkouts.values()].map((c) => ({ id: c.id, status: c.status, productId: c.product_id, customerId: c.customer_id, allowTrial: c.allow_trial })),
    subscriptions: [...state.subscriptions.values()].map((s) => ({
      id: s.id,
      customerId: s.customer_id,
      productId: s.product_id,
      status: s.status,
      currentPeriodEnd: s.current_period_end,
      trialEnd: s.trial_end,
      cancelAtPeriodEnd: s.cancel_at_period_end,
      cancellationReason: s.customer_cancellation_reason,
      pendingProductId: s.pending_update?.product_id ?? null,
      pauseAtPeriodEnd: s.pause_at_period_end,
      modifiedAt: s.modified_at,
    })),
    orders: [...state.orders.values()].map((o) => ({
      id: o.id,
      customerId: o.customer_id,
      subscriptionId: o.subscription_id,
      productId: o.product_id,
      billingReason: o.billing_reason,
      status: o.status,
      totalCents: o.total_amount,
      refundedCents: o.refunded_amount,
    })),
    refunds: [...state.refunds.values()].map((r) => ({ id: r.id, orderId: r.order_id, amountCents: r.amount, reason: r.reason, status: r.status })),
    disputes: [...state.disputes.values()].map((d) => ({ id: d.id, orderId: d.order_id, status: d.status })),
    customerEmailUpdates: state.customerEmailUpdates,
    api: state.api.slice(-2_000),
  };
}

/** `/__mock/polar...` (rest = the path after `/__mock/polar`). Returns false when the path is not the fake's. */
export async function handlePolarControl(req: IncomingMessage, res: ServerResponse, rest: string, url: URL, ctx: FakeContext): Promise<boolean> {
  const { state } = ctx;
  const method = req.method ?? "GET";
  const body = async (): Promise<Json> => JSON.parse((await readBody(req)) || "{}") as Json;
  if (rest === "/reset" && method === "POST") {
    state.reset();
    sendJson(res, 200, { ok: true });
    return true;
  }
  if (rest === "/forget" && method === "POST") {
    const b = await body();
    const email = typeof b.email === "string" ? b.email : "";
    if (!email) {
      sendJson(res, 422, { error: "email required" });
      return true;
    }
    sendJson(res, 200, forget(state, email));
    return true;
  }
  if (rest === "/state" && method === "GET") {
    sendJson(res, 200, stateDump(state));
    return true;
  }
  if (rest === "/deliveries" && method === "GET") {
    const email = url.searchParams.get("email");
    const type = url.searchParams.get("type");
    const ids = email ? new Set(state.customersByEmail(email).map((c) => c.id)) : null;
    const key = email?.toLowerCase() ?? null;
    const withBody = url.searchParams.get("body") === "1";
    const rows = state.deliveries
      .filter((d) => (!email || d.email === key || (d.customerId !== null && ids!.has(d.customerId))) && (!type || d.type === type))
      .map((d) => {
        const row: Partial<DeliveryRecord> = { ...d };
        delete row.email;
        if (!withBody) delete row.body;
        return row;
      });
    sendJson(res, 200, { deliveries: rows });
    return true;
  }
  if (rest === "/customer" && method === "GET") {
    const email = url.searchParams.get("email") ?? "";
    const customers = state.customersByEmail(email);
    sendJson(res, 200, {
      customers: customers.map((c) => ({
        id: c.id,
        externalId: c.external_id,
        subscriptions: state.subscriptionsOf(c.id).map((s) => ({ id: s.id, status: s.status, productId: s.product_id, cancelAtPeriodEnd: s.cancel_at_period_end, currentPeriodEnd: s.current_period_end })),
        orders: state.ordersOf(c.id).map((o) => ({ id: o.id, status: o.status, productId: o.product_id, billingReason: o.billing_reason, totalCents: o.total_amount, refundedCents: o.refunded_amount, subscriptionId: o.subscription_id })),
        checkouts: [...state.checkouts.values()].filter((k) => k.customer_id === c.id).map((k) => ({ id: k.id, status: k.status, productId: k.product_id })),
      })),
      // Checkouts not yet tied to a customer (never paid), by the email they were opened for.
      openCheckouts: [...state.checkouts.values()]
        .filter((k) => !k.customer_id && k.customer_email?.toLowerCase() === email.toLowerCase())
        .map((k) => ({ id: k.id, status: k.status, productId: k.product_id })),
    });
    return true;
  }
  if (rest === "/seed" && method === "POST") {
    try {
      sendJson(res, 200, seed(state, (await body()) as unknown as SeedInput));
    } catch (err) {
      sendJson(res, 422, { error: err instanceof Error ? err.message : String(err) });
    }
    return true;
  }
  if (rest === "" && method === "POST") {
    const b = await body();
    if (typeof b.action === "string") {
      const out = await runAction(ctx, b as unknown as ActionInput);
      if ("error" in out) sendJson(res, out.status, { error: out.error });
      else sendJson(res, 200, { ok: true, ...out });
      return true;
    }
    if ("wrongToken" in b) state.wrongToken = typeof b.wrongToken === "string" && b.wrongToken ? b.wrongToken : null;
    const control = pickControl(b);
    if (typeof b.email === "string" && b.email) {
      const key = b.email.toLowerCase();
      if (b.clear === true) state.controlByEmail.delete(key);
      else state.controlByEmail.set(key, { ...(state.controlByEmail.get(key) ?? {}), ...control });
      sendJson(res, 200, state.controlFor(key));
      return true;
    }
    if (b.clear === true) state.control = { ...DEFAULT_CONTROL };
    else Object.assign(state.control, control);
    sendJson(res, 200, state.control);
    return true;
  }
  return false;
}

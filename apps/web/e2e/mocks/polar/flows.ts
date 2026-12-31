// What Polar does to its objects, and which events it sends, for each thing that can happen to a member (polar-api-notes
// §4, §5, §7, §11 "Sequences", §15). Every function mutates the state at once (the REST API answers the new truth
// immediately) and returns the events in Polar's order, each a snapshot taken right after its own `touch`, so the
// versions of one object strictly increase along the flow.
import { randomUUID } from "node:crypto";
import { productById, type FakeProduct } from "./catalog";
import type { FlowEvent } from "./deliver";
import {
  checkoutJson,
  customerJson,
  disputeJson,
  iso,
  newCustomer,
  newOrder,
  newSubscription,
  orderJson,
  periodEnd,
  plusDays,
  refundJson,
  subscriptionJson,
  touch,
  type BillingReason,
  type Checkout,
  type Dispute,
  type Order,
  type PolarFakeState,
  type Refund,
  type Subscription,
} from "./state";

const DAY_MS = 86_400_000;

export function subEvent(state: PolarFakeState, type: string, s: Subscription): FlowEvent {
  touch(s);
  return { type, data: subscriptionJson(state, s) };
}

export function orderEvent(state: PolarFakeState, type: string, o: Order): FlowEvent {
  touch(o);
  return { type, data: orderJson(state, o) };
}

function refundEvent(type: string, r: Refund): FlowEvent {
  touch(r);
  return { type, data: refundJson(r) };
}

function disputeEvent(type: string, d: Dispute): FlowEvent {
  touch(d);
  return { type, data: disputeJson(d) };
}

/** A charge: order.created (pending) → order.updated (paid) → order.paid; a $0 order is paid at creation. */
function chargeEvents(state: PolarFakeState, o: Order): FlowEvent[] {
  if (o.total_amount === 0) {
    o.status = "paid";
    return [orderEvent(state, "order.created", o), orderEvent(state, "order.paid", o)];
  }
  const created = orderEvent(state, "order.created", o);
  o.status = "paid";
  return [created, orderEvent(state, "order.updated", o), orderEvent(state, "order.paid", o)];
}

function charge(state: PolarFakeState, s: Subscription, amount: number, reason: BillingReason, productId = s.product_id): Order {
  const o = newOrder({ customerId: s.customer_id, productId, amount, reason, subscriptionId: s.id, checkoutId: null, metadata: s.metadata });
  state.orders.set(o.id, o);
  return o;
}

// ── checkout ──────────────────────────────────────────────────────────────────────────────────────────────────────
export type PaidCheckout = { events: FlowEvent[]; created: string[]; customerId: string };

/**
 * The hosted page's payment: finds or creates the customer (external id = the checkout's external_customer_id), then
 * the subscription and its first order (a $0 order during a trial), or the one-time order. Polar's order of events.
 */
export function payCheckout(state: PolarFakeState, c: Checkout): PaidCheckout {
  const product = productById(c.product_id)!;
  const events: FlowEvent[] = [];
  const created: string[] = [];
  let customer = c.customer_id ? state.customers.get(c.customer_id) : c.external_customer_id ? state.customerByExternalId(c.external_customer_id) : null;
  let newCustomerCreated = false;
  if (!customer) {
    customer = newCustomer({ email: c.customer_email ?? "unknown@example.test", externalId: c.external_customer_id, name: c.customer_name });
    state.customers.set(customer.id, customer);
    newCustomerCreated = true;
  }
  c.customer_id = customer.id;
  c.status = "succeeded";
  touch(c);
  // Observed in the sandbox (2026-12-24, SANDBOX-RUNBOOK "Reality versus the fake"): the customer first, then the
  // order's events, the subscription's activation, the checkout's `succeeded`, and `subscription.created` LAST — the
  // opposite of the documented created → active → order sequence. The fake replays the observed order.
  if (newCustomerCreated) events.push({ type: "customer.created", data: customerJson(customer) });

  if (product.interval) {
    const trialDays = c.allow_trial ? c.trial_days : 0;
    const s = newSubscription({ customerId: customer.id, product, trialDays, checkoutId: c.id, metadata: c.metadata });
    state.subscriptions.set(s.id, s);
    created.push(s.id);
    c.paid_subscription_id = s.id;
    // Its first version (the oldest modified_at), delivered last as the sandbox does: an older version arriving last.
    const createdEvent = subEvent(state, "subscription.created", s);
    const o = newOrder({
      customerId: customer.id,
      productId: product.id,
      amount: trialDays > 0 ? 0 : product.priceCents,
      reason: "subscription_create",
      subscriptionId: s.id,
      checkoutId: c.id,
      metadata: c.metadata,
    });
    state.orders.set(o.id, o);
    created.push(o.id);
    c.paid_order_id = o.id;
    events.push(...chargeEvents(state, o), subEvent(state, "subscription.active", s));
    events.push({ type: "checkout.updated", data: checkoutJson(state, c) }, createdEvent);
  } else {
    const o = newOrder({ customerId: customer.id, productId: product.id, amount: product.priceCents, reason: "purchase", subscriptionId: null, checkoutId: c.id, metadata: c.metadata });
    state.orders.set(o.id, o);
    created.push(o.id);
    c.paid_order_id = o.id;
    events.push(...chargeEvents(state, o), { type: "checkout.updated", data: checkoutJson(state, c) });
  }
  return { events, created, customerId: customer.id };
}

/** A declined card at the end: the checkout fails (`checkout.updated`, status failed). */
export function failCheckout(state: PolarFakeState, c: Checkout): FlowEvent[] {
  c.status = "failed";
  touch(c);
  return [{ type: "checkout.updated", data: checkoutJson(state, c) }];
}

// ── subscription changes ──────────────────────────────────────────────────────────────────────────────────────────
export function isLive(s: Subscription): boolean {
  return s.status === "active" || s.status === "trialing" || s.status === "past_due";
}

/** Cancel at the period end: still active; `subscription.updated` + `subscription.canceled`. */
export function scheduleCancel(state: PolarFakeState, s: Subscription, reason: string | null = null, comment: string | null = null): FlowEvent[] {
  const now = Date.now();
  s.cancel_at_period_end = true;
  s.canceled_at = iso(now);
  s.ends_at = s.current_period_end;
  s.customer_cancellation_reason = reason;
  s.customer_cancellation_comment = comment;
  return [subEvent(state, "subscription.updated", s), subEvent(state, "subscription.canceled", s)];
}

export function uncancel(state: PolarFakeState, s: Subscription): FlowEvent[] {
  s.cancel_at_period_end = false;
  s.canceled_at = null;
  s.ends_at = null;
  s.customer_cancellation_reason = null;
  s.customer_cancellation_comment = null;
  return [subEvent(state, "subscription.updated", s), subEvent(state, "subscription.uncanceled", s)];
}

/** Ends it now (DELETE, revoke, a lost dispute, dunning exhausted): updated, canceled, revoked (status canceled). */
export function revoke(state: PolarFakeState, s: Subscription): FlowEvent[] {
  const now = iso(Date.now());
  s.status = "canceled";
  s.cancel_at_period_end = false;
  s.canceled_at ??= now;
  s.ends_at = now;
  s.ended_at = now;
  s.pending_update = null;
  return [subEvent(state, "subscription.updated", s), subEvent(state, "subscription.canceled", s), subEvent(state, "subscription.revoked", s)];
}

/** The unused part of the current period at the old price (per second, as Polar prorates). */
function unusedCredit(s: Subscription, now: number): number {
  const start = Date.parse(s.current_period_start);
  const end = Date.parse(s.current_period_end);
  if (end <= start) return 0;
  const left = Math.max(0, Math.min(end - now, end - start));
  return Math.round((left / (end - start)) * s.amount);
}

/** A plan change. `invoice`: now (prorated charge; during a trial no charge); `next_period`: a pending update. */
export function changePlan(state: PolarFakeState, s: Subscription, product: FakeProduct, behavior: "invoice" | "next_period"): FlowEvent[] {
  const now = Date.now();
  if (behavior === "next_period") {
    s.pending_update = { id: randomUUID(), created_at: iso(now), modified_at: iso(now), applies_at: s.current_period_end, product_id: product.id };
    return [subEvent(state, "subscription.updated", s)];
  }
  const interval = product.interval ?? "month";
  s.pending_update = null;
  if (s.status === "trialing") {
    // The trial continues on the new product; its end is the first charge.
    s.product_id = product.id;
    s.amount = product.priceCents;
    s.recurring_interval = interval;
    return [subEvent(state, "subscription.updated", s)];
  }
  const amount = Math.max(0, product.priceCents - unusedCredit(s, now));
  const intervalChanged = interval !== s.recurring_interval;
  s.product_id = product.id;
  s.amount = product.priceCents;
  s.recurring_interval = interval;
  if (intervalChanged) {
    // An interval change bills now and starts a new period (polar-api-notes §5: prorate becomes invoice).
    s.current_period_start = iso(now);
    s.current_period_end = iso(periodEnd(now, interval));
  }
  const o = charge(state, s, amount, "subscription_update", product.id);
  return [subEvent(state, "subscription.updated", s), ...chargeEvents(state, o)];
}

/** The period end arrived and the charge went through: cycled, updated, order (subscription_cycle) created → paid. */
export function renew(state: PolarFakeState, s: Subscription): FlowEvent[] {
  const now = Date.now();
  if (s.pending_update?.product_id) {
    const next = productById(s.pending_update.product_id);
    if (next?.interval) {
      s.product_id = next.id;
      s.amount = next.priceCents;
      s.recurring_interval = next.interval;
    }
  }
  s.pending_update = null;
  if (s.status === "trialing") s.trial_end = iso(now);
  s.status = "active";
  s.past_due_at = null;
  s.current_period_start = iso(now);
  s.current_period_end = iso(periodEnd(now, s.recurring_interval));
  const cycled = subEvent(state, "subscription.cycled", s);
  const updated = subEvent(state, "subscription.updated", s);
  const o = charge(state, s, s.amount, "subscription_cycle");
  return [cycled, updated, ...chargeEvents(state, o)];
}

/** The renewal charge failed: the period moves on, an open order waits for the retry, the subscription is past_due. */
export function failRenewal(state: PolarFakeState, s: Subscription): FlowEvent[] {
  const now = Date.now();
  if (s.status === "trialing") s.trial_end = iso(now);
  s.status = "active";
  s.current_period_start = iso(now);
  s.current_period_end = iso(periodEnd(now, s.recurring_interval));
  const cycled = subEvent(state, "subscription.cycled", s);
  const o = charge(state, s, s.amount, "subscription_cycle");
  o.next_payment_attempt_at = iso(plusDays(now, 2));
  const created = orderEvent(state, "order.created", o);
  s.status = "past_due";
  s.past_due_at = iso(now);
  return [cycled, created, subEvent(state, "subscription.updated", s), subEvent(state, "subscription.past_due", s)];
}

/** A retry (or a new card) paid the open orders: they are paid, the subscription is active again. */
export function recover(state: PolarFakeState, s: Subscription): FlowEvent[] {
  const events: FlowEvent[] = [];
  for (const o of state.ordersOf(s.customer_id).filter((x) => x.subscription_id === s.id && x.status === "pending")) {
    o.status = "paid";
    o.next_payment_attempt_at = null;
    events.push(orderEvent(state, "order.updated", o), orderEvent(state, "order.paid", o));
  }
  s.status = "active";
  s.past_due_at = null;
  events.push(subEvent(state, "subscription.updated", s), subEvent(state, "subscription.active", s));
  return events;
}

/** Every retry failed: the open orders are void and the subscription is revoked (status canceled, ended now). */
export function exhaustDunning(state: PolarFakeState, s: Subscription): FlowEvent[] {
  const events: FlowEvent[] = [];
  for (const o of state.ordersOf(s.customer_id).filter((x) => x.subscription_id === s.id && x.status === "pending")) {
    o.status = "void";
    o.next_payment_attempt_at = null;
    events.push(orderEvent(state, "order.updated", o));
  }
  return [...events, ...revoke(state, s)];
}

/**
 * The current period (or trial) ends now: a scheduled cancel ends the subscription (natural end: ended_at = the period
 * end), a scheduled pause pauses it, anything else renews it (a pending plan change applies first). `fail` makes the
 * renewal charge fail instead.
 */
export function endPeriod(state: PolarFakeState, s: Subscription, fail = false): FlowEvent[] {
  const now = iso(Date.now());
  if (s.cancel_at_period_end) {
    s.current_period_end = now;
    if (s.status === "trialing" && s.trial_end) s.trial_end = now;
    s.status = "canceled";
    s.ends_at = now;
    s.ended_at = now;
    s.cancel_at_period_end = false;
    return [subEvent(state, "subscription.updated", s), subEvent(state, "subscription.revoked", s)];
  }
  if (s.pause_at_period_end) {
    s.current_period_end = now;
    s.status = "paused";
    s.paused_at = now;
    s.pause_at_period_end = false;
    return [subEvent(state, "subscription.updated", s), subEvent(state, "subscription.paused", s)];
  }
  return fail ? failRenewal(state, s) : renew(state, s);
}

/** Resume a paused subscription: a new period starting now, charged now. */
export function resume(state: PolarFakeState, s: Subscription): FlowEvent[] {
  const now = Date.now();
  s.status = "active";
  s.paused_at = null;
  s.resumes_at = null;
  s.current_period_start = iso(now);
  s.current_period_end = iso(periodEnd(now, s.recurring_interval));
  const updated = subEvent(state, "subscription.updated", s);
  const resumed = subEvent(state, "subscription.resumed", s);
  const o = charge(state, s, s.amount, "subscription_cycle");
  return [updated, resumed, ...chargeEvents(state, o)];
}

// ── refunds and disputes ──────────────────────────────────────────────────────────────────────────────────────────
/** A refund of `amount` (net cents): refund.created → refund.updated (succeeded) → order.refunded → order.updated. */
export function refundOrder(
  state: PolarFakeState,
  o: Order,
  input: { amount: number; reason: string; comment?: string | null; revokeBenefits?: boolean },
): { refund: Refund; events: FlowEvent[] } {
  const now = Date.now();
  const r: Refund = {
    id: randomUUID(),
    created_at: iso(now),
    modified_at: iso(now),
    status: "pending",
    reason: input.reason,
    amount: input.amount,
    order_id: o.id,
    subscription_id: o.subscription_id,
    customer_id: o.customer_id,
    comment: input.comment ?? null,
    revoke_benefits: input.revokeBenefits ?? false,
    metadata: {},
  };
  state.refunds.set(r.id, r);
  const created = refundEvent("refund.created", r);
  r.status = "succeeded";
  o.refunded_amount += input.amount;
  o.status = o.refunded_amount >= o.total_amount ? "refunded" : "partially_refunded";
  // Observed order (sandbox): refund.created → order.refunded → order.updated → refund.updated.
  return { refund: r, events: [created, orderEvent(state, "order.refunded", o), orderEvent(state, "order.updated", o), refundEvent("refund.updated", r)] };
}

/**
 * A chargeback on an order: dispute.created (needs_response) → dispute.updated (lost | won). Polar ends a disputed
 * subscription itself (polar-api-notes "Discrepancies": lost → ended now, won → canceled at the period end).
 */
export function disputeOrder(state: PolarFakeState, o: Order, outcome: "lost" | "won"): FlowEvent[] {
  const now = Date.now();
  const d: Dispute = { id: randomUUID(), created_at: iso(now), modified_at: iso(now), status: "needs_response", amount: o.total_amount, order_id: o.id, customer_id: o.customer_id };
  state.disputes.set(d.id, d);
  const events = [disputeEvent("dispute.created", d)];
  d.status = outcome;
  events.push(disputeEvent("dispute.updated", d));
  const s = o.subscription_id ? state.subscriptions.get(o.subscription_id) : undefined;
  if (s && isLive(s)) events.push(...(outcome === "lost" ? revoke(state, s) : s.cancel_at_period_end ? [] : scheduleCancel(state, s, "other", null)));
  return events;
}

/** Days → ms (seeds). */
export function daysMs(days: number): number {
  return days * DAY_MS;
}

// The fake's state and its Polar-shaped objects (API 2027-01; polar-api-notes §2-§7, §11). Objects are stored without
// their embedded copies (customer, product, subscription) and serialised with them, so every read and every webhook
// shows the object as it is at that instant. `modified_at` strictly increases per object (`touch`): the app orders its
// compare-and-set writes by it, and an out-of-order delivery must read as older.
import { randomUUID } from "node:crypto";
import { FAKE_ORGANIZATION_ID, fakeCatalog, productById, type FakeProduct } from "./catalog";

export type Json = Record<string, unknown>;

const DAY_MS = 86_400_000;

export function iso(ms: number): string {
  return new Date(ms).toISOString();
}

/** Moves `modified_at` forward: now, or 1 ms after the previous value when the clock has not moved. */
export function touch(o: { created_at: string; modified_at: string | null }, at: number = Date.now()): void {
  const prev = Date.parse(o.modified_at ?? o.created_at);
  o.modified_at = iso(Math.max(at, prev + 1));
}

/** A period of `interval` starting at `startMs` (calendar month / year, as Polar bills). */
export function periodEnd(startMs: number, interval: "month" | "year"): number {
  const d = new Date(startMs);
  if (interval === "year") d.setUTCFullYear(d.getUTCFullYear() + 1);
  else d.setUTCMonth(d.getUTCMonth() + 1);
  return d.getTime();
}

export function plusDays(ms: number, days: number): number {
  return ms + days * DAY_MS;
}

// ── objects ───────────────────────────────────────────────────────────────────────────────────────────────────────
export type Customer = {
  id: string;
  created_at: string;
  modified_at: string | null;
  external_id: string | null;
  email: string;
  name: string | null;
  metadata: Record<string, string>;
  default_payment_method_id: string | null;
};

export type SubscriptionStatus = "incomplete" | "incomplete_expired" | "trialing" | "active" | "past_due" | "canceled" | "unpaid" | "paused" | "trial_ended";

export type PendingUpdate = { id: string; created_at: string; modified_at: string | null; applies_at: string; product_id: string | null };

export type Subscription = {
  id: string;
  created_at: string;
  modified_at: string | null;
  amount: number;
  currency: string;
  recurring_interval: "month" | "year";
  recurring_interval_count: number;
  status: SubscriptionStatus;
  current_period_start: string;
  current_period_end: string;
  trial_start: string | null;
  trial_end: string | null;
  cancel_at_period_end: boolean;
  canceled_at: string | null;
  started_at: string;
  ends_at: string | null;
  ended_at: string | null;
  past_due_at: string | null;
  pause_at_period_end: boolean;
  paused_at: string | null;
  resumes_at: string | null;
  customer_id: string;
  product_id: string;
  discount_id: null;
  checkout_id: string | null;
  customer_cancellation_reason: string | null;
  customer_cancellation_comment: string | null;
  metadata: Record<string, string>;
  pending_update: PendingUpdate | null;
};

export type OrderStatus = "pending" | "paid" | "refunded" | "partially_refunded" | "void";
export type BillingReason = "purchase" | "subscription_create" | "subscription_cycle" | "subscription_update";

export type Order = {
  id: string;
  created_at: string;
  modified_at: string | null;
  status: OrderStatus;
  /** Tax-inclusive prices (the catalogue's tax_behavior): the fake charges no tax on top and reports tax 0. */
  total_amount: number;
  refunded_amount: number;
  billing_reason: BillingReason;
  customer_id: string;
  product_id: string;
  subscription_id: string | null;
  checkout_id: string | null;
  next_payment_attempt_at: string | null;
  is_invoice_generated: boolean;
  metadata: Record<string, string>;
};

export type Refund = {
  id: string;
  created_at: string;
  modified_at: string | null;
  status: "pending" | "succeeded" | "failed" | "canceled";
  reason: string;
  amount: number;
  order_id: string;
  subscription_id: string | null;
  customer_id: string;
  comment: string | null;
  revoke_benefits: boolean;
  metadata: Record<string, string>;
};

export type Dispute = {
  id: string;
  created_at: string;
  modified_at: string | null;
  status: "prevented" | "early_warning" | "needs_response" | "under_review" | "lost" | "won";
  amount: number;
  order_id: string;
  customer_id: string;
};

export type CheckoutStatus = "open" | "expired" | "confirmed" | "succeeded" | "failed";

export type Checkout = {
  id: string;
  created_at: string;
  modified_at: string | null;
  status: CheckoutStatus;
  client_secret: string;
  url: string;
  expires_at: string;
  success_url: string | null;
  return_url: string | null;
  product_id: string;
  products: string[];
  allow_trial: boolean;
  trial_days: number;
  customer_id: string | null;
  external_customer_id: string | null;
  customer_email: string | null;
  customer_name: string | null;
  metadata: Record<string, string>;
  currency: string;
  /** Set when the fake pays it (Polar does not expose these on the checkout; the orders list's checkout_id filter does). */
  paid_subscription_id: string | null;
  paid_order_id: string | null;
};

// ── behaviour controls ────────────────────────────────────────────────────────────────────────────────────────────
export type FakeControl = {
  /** The hosted page declines the card: the checkout stays open, then `checkout.updated` (failed) is delivered. */
  decline: boolean;
  /** The hosted page never finishes (the checkout reads `confirmed`). */
  hang: boolean;
  /** The REST API hides what a paid checkout created (checkout `confirmed`) until its webhooks are delivered. */
  pendingUntilWebhook: boolean;
  /** Deliver webhooks at all (false: the app learns only through its own reads). */
  webhook: boolean;
  /** Wait before the first event of a checkout flow (API-driven flows wait min(this, 200 ms)). */
  webhookDelayMs: number;
  /** Deliver each flow's events in a random order. */
  shuffle: boolean;
  /** Deliver each event twice with the same webhook-id. */
  duplicate: boolean;
  /** After a flow, re-send its first delivery (same webhook-id, fresh timestamp) once more `replay` ms later (true: 500). */
  replay: boolean | number;
  /** Swap two events of each flow (two versions of the same object when there are, else the first two). */
  outOfOrder: boolean;
  /** The next N API calls answer 429 with Retry-After: 1. */
  rateLimit: number;
  /** The next N API calls answer 503. */
  serverError: number;
  /** Every API answer waits this long. */
  slowMs: number;
  /** Webhooks carry `webhook-api-version: 2026-10` (and the same api_version in the payload). */
  wrongVersion: boolean;
  /** A plan change that charges now answers 402 PaymentFailed (declined card). */
  changeDecline: boolean;
  /** A plan change that charges now answers 402 PaymentActionRequired (3-D Secure). */
  actionRequiredOnUpgrade: boolean;
};

export const DEFAULT_CONTROL: FakeControl = {
  decline: false,
  hang: false,
  pendingUntilWebhook: false,
  webhook: true,
  webhookDelayMs: 1_500,
  shuffle: false,
  duplicate: false,
  replay: false,
  outOfOrder: false,
  rateLimit: 0,
  serverError: 0,
  slowMs: 0,
  wrongVersion: false,
  changeDecline: false,
  actionRequiredOnUpgrade: false,
};

export type DeliveryRecord = {
  seq: number;
  webhookId: string;
  eventId: string;
  type: string;
  /** `data.id` of the event. */
  objectId: string | null;
  customerId: string | null;
  /** The checkout / action / API call that produced the event. */
  flowId: string;
  /** The member's lower-cased email (filtering only; never in a control answer). */
  email: string | null;
  /** 1 for the first delivery of this webhook-id; more for duplicates, replays and redeliveries. */
  attempt: number;
  /** The app's HTTP status; 0 = unreachable; null = still in flight. */
  status: number | null;
  at: number;
  apiVersion: string;
  /** The stored body, re-signed with a fresh timestamp on every attempt (Polar keeps one payload per event). */
  body: string;
};

export type ApiRequestRecord = { method: string; path: string; status: number; at: number; customerId: string | null };

export class PolarFakeState {
  customers = new Map<string, Customer>();
  checkouts = new Map<string, Checkout>();
  subscriptions = new Map<string, Subscription>();
  orders = new Map<string, Order>();
  refunds = new Map<string, Refund>();
  disputes = new Map<string, Dispute>();
  /** Ids the REST API answers 404 for (and leaves out of lists) until their flow's webhooks are delivered. */
  hidden = new Set<string>();
  /** Checkouts whose decline is already scheduled (the hosted page may be reloaded). */
  declined = new Set<string>();
  /** Customer-portal sessions by token (the portal page's back link is the session's return_url). */
  portalSessions = new Map<string, { customerId: string; returnUrl: string | null }>();
  /** Flows whose remaining deliveries are dropped (a checkout failed after its redirect: `failCheckout`). */
  canceledFlows = new Set<string>();
  control: FakeControl = { ...DEFAULT_CONTROL };
  /** Per-customer overrides of `control` (key: the lower-cased email). */
  controlByEmail = new Map<string, Partial<FakeControl>>();
  /** A bearer token the API refuses with 401 (`"*"`: every token). */
  wrongToken: string | null = null;
  deliveries: DeliveryRecord[] = [];
  api: ApiRequestRecord[] = [];
  /** Customers whose email the app changed (PATCH /v1/customers/{id}): ids only. */
  customerEmailUpdates: string[] = [];
  /** Per-customer delivery chains: Polar holds an event while an earlier one to the endpoint is pending. */
  queues = new Map<string, Promise<void>>();
  seq = 0;

  reset(): void {
    Object.assign(this, new PolarFakeState());
  }

  controlFor(email: string | null | undefined): FakeControl {
    const own = email ? this.controlByEmail.get(email.toLowerCase()) : undefined;
    return { ...this.control, ...(own ?? {}) };
  }

  emailOfCustomer(customerId: string | null | undefined): string | null {
    return customerId ? (this.customers.get(customerId)?.email ?? null) : null;
  }

  customersByEmail(email: string): Customer[] {
    const e = email.toLowerCase();
    return [...this.customers.values()].filter((c) => c.email.toLowerCase() === e);
  }

  customerByExternalId(ref: string): Customer | null {
    return [...this.customers.values()].find((c) => c.external_id === ref) ?? null;
  }

  /** The customer's subscriptions, newest first. */
  subscriptionsOf(customerId: string): Subscription[] {
    return [...this.subscriptions.values()].filter((s) => s.customer_id === customerId).sort((a, b) => b.started_at.localeCompare(a.started_at));
  }

  /** The customer's orders, newest first. */
  ordersOf(customerId: string): Order[] {
    return [...this.orders.values()].filter((o) => o.customer_id === customerId).sort((a, b) => b.created_at.localeCompare(a.created_at));
  }
}

// ── builders ──────────────────────────────────────────────────────────────────────────────────────────────────────
export function newCustomer(input: { email: string; externalId: string | null; name?: string | null; id?: string }, at = Date.now()): Customer {
  return {
    id: input.id ?? randomUUID(),
    created_at: iso(at),
    modified_at: iso(at),
    external_id: input.externalId,
    email: input.email,
    name: input.name ?? null,
    metadata: {},
    default_payment_method_id: null,
  };
}

export function newSubscription(
  input: {
    customerId: string;
    product: FakeProduct;
    trialDays: number;
    checkoutId: string | null;
    metadata: Record<string, string>;
    id?: string;
  },
  at = Date.now(),
): Subscription {
  const interval = input.product.interval ?? "month";
  const trialing = input.trialDays > 0;
  const end = trialing ? plusDays(at, input.trialDays) : periodEnd(at, interval);
  return {
    id: input.id ?? randomUUID(),
    created_at: iso(at),
    modified_at: iso(at),
    amount: input.product.priceCents,
    currency: "usd",
    recurring_interval: interval,
    recurring_interval_count: 1,
    status: trialing ? "trialing" : "active",
    current_period_start: iso(at),
    current_period_end: iso(end),
    trial_start: trialing ? iso(at) : null,
    trial_end: trialing ? iso(end) : null,
    cancel_at_period_end: false,
    canceled_at: null,
    started_at: iso(at),
    ends_at: null,
    ended_at: null,
    past_due_at: null,
    pause_at_period_end: false,
    paused_at: null,
    resumes_at: null,
    customer_id: input.customerId,
    product_id: input.product.id,
    discount_id: null,
    checkout_id: input.checkoutId,
    customer_cancellation_reason: null,
    customer_cancellation_comment: null,
    metadata: { ...input.metadata },
    pending_update: null,
  };
}

export function newOrder(
  input: {
    customerId: string;
    productId: string;
    amount: number;
    reason: BillingReason;
    subscriptionId: string | null;
    checkoutId: string | null;
    metadata: Record<string, string>;
    status?: OrderStatus;
    id?: string;
  },
  at = Date.now(),
): Order {
  return {
    id: input.id ?? randomUUID(),
    created_at: iso(at),
    modified_at: iso(at),
    status: input.status ?? "pending",
    total_amount: input.amount,
    refunded_amount: 0,
    billing_reason: input.reason,
    customer_id: input.customerId,
    product_id: input.productId,
    subscription_id: input.subscriptionId,
    checkout_id: input.checkoutId,
    next_payment_attempt_at: null,
    is_invoice_generated: false,
    metadata: { ...input.metadata },
  };
}

// ── serialisation (the API 2027-01 shapes) ────────────────────────────────────────────────────────────────────────
export function customerJson(c: Customer): Json {
  return {
    id: c.id,
    created_at: c.created_at,
    modified_at: c.modified_at,
    metadata: c.metadata,
    external_id: c.external_id,
    email: c.email,
    email_verified: true,
    type: "individual",
    name: c.name,
    billing_name: c.name,
    billing_address: null,
    tax_id: null,
    locale: null,
    organization_id: FAKE_ORGANIZATION_ID,
    default_payment_method_id: c.default_payment_method_id,
    deleted_at: null,
    first_user_event_at: null,
    avatar_url: null,
  };
}

const PRODUCT_CREATED_AT = "2026-12-01T00:00:00.000Z";

export function productJson(p: FakeProduct): Json {
  const recurring = p.interval !== null;
  return {
    id: p.id,
    created_at: PRODUCT_CREATED_AT,
    modified_at: PRODUCT_CREATED_AT,
    trial_interval: p.trialDays > 0 ? "day" : null,
    trial_interval_count: p.trialDays > 0 ? p.trialDays : null,
    name: p.name,
    description: null,
    visibility: "public",
    recurring_interval: p.interval,
    recurring_interval_count: recurring ? 1 : null,
    is_recurring: recurring,
    is_archived: false,
    organization_id: FAKE_ORGANIZATION_ID,
    metadata: {},
    prices: [priceJson(p)],
    benefits: [],
    medias: [],
    attached_custom_fields: [],
  };
}

function priceJson(p: FakeProduct): Json {
  return {
    id: `${p.id.slice(0, -4)}f${p.id.slice(-3)}`,
    created_at: PRODUCT_CREATED_AT,
    modified_at: PRODUCT_CREATED_AT,
    source: "catalog",
    amount_type: "fixed",
    price_currency: "usd",
    tax_behavior: "inclusive",
    is_archived: false,
    product_id: p.id,
    type: p.interval ? "recurring" : "one_time",
    recurring_interval: p.interval,
    price_amount: p.priceCents,
  };
}

function productOrUnknown(id: string): Json {
  const p = productById(id);
  return p ? productJson(p) : { id, name: "Unknown product", is_recurring: false, recurring_interval: null, prices: [] };
}

export function subscriptionJson(state: PolarFakeState, s: Subscription): Json {
  const customer = state.customers.get(s.customer_id);
  const product = productById(s.product_id);
  return {
    ...s,
    current_meter_period_start: null,
    current_meter_period_end: null,
    seats: null,
    units: null,
    custom_field_data: {},
    pending_update: s.pending_update
      ? { ...s.pending_update, seats: null, units: null, discount_id: null, discount_unset: false, catalog_migration_id: null }
      : null,
    customer: customer ? customerJson(customer) : null,
    product: productOrUnknown(s.product_id),
    discount: null,
    prices: product ? [priceJson(product)] : [],
    meters: [],
  };
}

export function orderJson(state: PolarFakeState, o: Order): Json {
  const customer = state.customers.get(o.customer_id);
  const sub = o.subscription_id ? state.subscriptions.get(o.subscription_id) : undefined;
  const refundable = Math.max(0, o.total_amount - o.refunded_amount);
  const product = productById(o.product_id);
  return {
    id: o.id,
    created_at: o.created_at,
    modified_at: o.modified_at,
    status: o.status,
    paid: o.status === "paid" || o.status === "refunded" || o.status === "partially_refunded",
    subtotal_amount: o.total_amount,
    discount_amount: 0,
    net_amount: o.total_amount,
    tax_amount: 0,
    tax_behavior: "inclusive",
    total_amount: o.total_amount,
    applied_balance_amount: 0,
    due_amount: o.status === "pending" ? o.total_amount : 0,
    refunded_amount: o.refunded_amount,
    refunded_tax_amount: 0,
    currency: "usd",
    billing_reason: o.billing_reason,
    billing_name: customer?.name ?? null,
    billing_address: null,
    tax_id: null,
    invoice_number: `FAKE-${o.id.slice(0, 8).toUpperCase()}`,
    is_invoice_generated: o.is_invoice_generated,
    receipt_number: o.status === "pending" ? null : `R-${o.id.slice(0, 8).toUpperCase()}`,
    seats: null,
    units: null,
    customer_id: o.customer_id,
    product_id: o.product_id,
    discount_id: null,
    subscription_id: o.subscription_id,
    checkout_id: o.checkout_id,
    next_payment_attempt_at: o.next_payment_attempt_at,
    metadata: o.metadata,
    custom_field_data: {},
    platform_fee_amount: 0,
    platform_fee_currency: "usd",
    customer: customer ? customerJson(customer) : null,
    product: productOrUnknown(o.product_id),
    discount: null,
    subscription: sub
      ? {
          id: sub.id,
          created_at: sub.created_at,
          modified_at: sub.modified_at,
          amount: sub.amount,
          currency: sub.currency,
          recurring_interval: sub.recurring_interval,
          status: sub.status,
          current_period_start: sub.current_period_start,
          current_period_end: sub.current_period_end,
          cancel_at_period_end: sub.cancel_at_period_end,
          customer_id: sub.customer_id,
          product_id: sub.product_id,
          checkout_id: sub.checkout_id,
          metadata: sub.metadata,
        }
      : null,
    items: [{ id: `${o.id.slice(0, -4)}a${o.id.slice(-3)}`, created_at: o.created_at, modified_at: o.modified_at, label: product?.name ?? "Item", amount: o.total_amount, tax_amount: 0, proration: o.billing_reason === "subscription_update" }],
    description: product?.name ?? "Order",
    refundable_amount: o.status === "paid" || o.status === "partially_refunded" ? refundable : 0,
    refundable_tax_amount: 0,
  };
}

export function refundJson(r: Refund): Json {
  return { ...r, tax_amount: 0, currency: "usd", organization_id: FAKE_ORGANIZATION_ID, dispute: null };
}

export function disputeJson(d: Dispute): Json {
  return { ...d, tax_amount: 0, currency: "usd", payment_id: `${d.order_id.slice(0, -4)}b${d.order_id.slice(-3)}` };
}

export function checkoutJson(state: PolarFakeState, c: Checkout): Json {
  const product = productById(c.product_id);
  const amount = product?.priceCents ?? 0;
  const trial = c.allow_trial && c.trial_days > 0;
  const core: Partial<Checkout> = { ...c };
  delete core.trial_days;
  delete core.paid_subscription_id;
  delete core.paid_order_id;
  return {
    ...core,
    // pendingUntilWebhook: a paid checkout reads `confirmed` (Pay clicked, outcome unknown) until its webhooks go out.
    status: c.status === "succeeded" && state.hidden.has(c.id) ? "confirmed" : c.status,
    payment_processor: "stripe",
    embed_origin: null,
    amount,
    seats: null,
    min_seats: null,
    max_seats: null,
    units: null,
    min_units: null,
    max_units: null,
    discount_amount: 0,
    net_amount: amount,
    tax_amount: 0,
    tax_behavior: "inclusive",
    total_amount: amount,
    active_trial_interval: trial ? "day" : null,
    active_trial_interval_count: trial ? c.trial_days : null,
    trial_end: trial ? iso(Date.parse(c.created_at) + c.trial_days * DAY_MS) : null,
    trial_interval: null,
    trial_interval_count: null,
    organization_id: FAKE_ORGANIZATION_ID,
    discount_id: null,
    allow_discount_codes: false,
    require_billing_address: false,
    is_discount_applicable: false,
    is_free_product_price: false,
    is_payment_required: !trial,
    is_payment_setup_required: trial,
    is_payment_form_required: true,
    is_business_customer: false,
    customer_ip_address: null,
    customer_billing_name: null,
    customer_billing_address: null,
    customer_tax_id: null,
    locale: null,
    payment_method_type: null,
    payment_processor_metadata: {},
    billing_address_fields: {},
    product: product ? productJson(product) : null,
    product_price: product ? priceJson(product) : null,
    prices: product ? { [product.id]: [priceJson(product)] } : {},
    discount: null,
    subscription_id: null,
    attached_custom_fields: [],
    customer_metadata: {},
    custom_field_data: {},
  };
}

/** Every product the fake sells (for a product read). */
export function catalogJson(): Json[] {
  return fakeCatalog().map(productJson);
}

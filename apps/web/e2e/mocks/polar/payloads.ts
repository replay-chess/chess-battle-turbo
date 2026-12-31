// Stand-alone provider payloads for specs that post webhooks themselves (fixtures/billing-webhook.ts, webhooks.spec.ts):
// the same objects the fake builds and serialises, without a running fake. Every builder is pure apart from ids and the
// clock (both injectable).
import { FAKE_API_VERSION, productByKey, type FakeProductKey } from "./catalog";
import { envelope } from "./deliver";
import {
  PolarFakeState,
  iso,
  newCustomer,
  newOrder,
  newSubscription,
  orderJson,
  periodEnd,
  plusDays,
  subscriptionJson,
  type Json,
  type OrderStatus,
  type SubscriptionStatus,
} from "./state";

/** The endpoint secret the web under test verifies with (the fake's and the specs' environment). */
export function webhookSecretFromEnv(env: Readonly<Record<string, string | undefined>> = process.env): string | undefined {
  return env.POLAR_WEBHOOK_SECRET?.trim() || undefined;
}

/** The env name of that secret, for skip messages. */
export const WEBHOOK_SECRET_ENV = "POLAR_WEBHOOK_SECRET";

/** The webhook API version the app is pinned to, and an older one it must refuse. */
export const PINNED_WEBHOOK_VERSION = FAKE_API_VERSION;
export const OLD_WEBHOOK_VERSION = "2026-04"; // a version the app does not read (it reads 2027-01 and 2026-10)

export type MemberRef = {
  /** Our users."referenceId": the provider customer's external id. */
  customerRef: string;
  /** The provider customer id (default: a fresh uuid). */
  customerId?: string;
  email: string;
};

export type SubscriptionPayloadInput = MemberRef & {
  product?: Exclude<FakeProductKey, "lifetime">;
  subscriptionId?: string;
  status?: SubscriptionStatus;
  /** When the subscription started (default now). */
  startedAt?: Date;
  /** Trial days from startedAt (default 0: a paid period). */
  trialDays?: number;
  cancelAtPeriodEnd?: boolean;
  /** The object's version: `modified_at` (default now). The app orders its writes by it. */
  modifiedAt?: Date;
  /** Ended / revoked at (status canceled). */
  endedAt?: Date;
  pastDueAt?: Date;
  metadata?: Record<string, string>;
};

export function subscriptionPayload(input: SubscriptionPayloadInput): Json {
  const state = new PolarFakeState();
  const start = (input.startedAt ?? new Date()).getTime();
  const customer = newCustomer({ email: input.email, externalId: input.customerRef, id: input.customerId }, start);
  state.customers.set(customer.id, customer);
  const product = productByKey(input.product ?? "monthly");
  const s = newSubscription({ customerId: customer.id, product, trialDays: input.trialDays ?? 0, checkoutId: null, metadata: input.metadata ?? {}, id: input.subscriptionId }, start);
  if (input.status) s.status = input.status;
  if (input.cancelAtPeriodEnd) {
    s.cancel_at_period_end = true;
    s.canceled_at = iso(Date.now());
    s.ends_at = s.current_period_end;
  }
  if (input.pastDueAt) s.past_due_at = iso(input.pastDueAt.getTime());
  if (input.endedAt) {
    s.ended_at = iso(input.endedAt.getTime());
    s.ends_at = s.ended_at;
    s.canceled_at ??= s.ended_at;
  }
  s.modified_at = iso((input.modifiedAt ?? new Date()).getTime());
  return subscriptionJson(state, s);
}

export type OrderPayloadInput = MemberRef & {
  product?: FakeProductKey;
  orderId?: string;
  subscriptionId?: string | null;
  billingReason?: "purchase" | "subscription_create" | "subscription_cycle" | "subscription_update";
  status?: OrderStatus;
  totalCents?: number;
  refundedCents?: number;
  createdAt?: Date;
  modifiedAt?: Date;
  metadata?: Record<string, string>;
};

export function orderPayload(input: OrderPayloadInput): Json {
  const state = new PolarFakeState();
  const created = (input.createdAt ?? new Date()).getTime();
  const customer = newCustomer({ email: input.email, externalId: input.customerRef, id: input.customerId }, created);
  state.customers.set(customer.id, customer);
  const product = productByKey(input.product ?? "lifetime");
  const o = newOrder(
    {
      customerId: customer.id,
      productId: product.id,
      amount: input.totalCents ?? product.priceCents,
      reason: input.billingReason ?? (product.interval ? "subscription_create" : "purchase"),
      subscriptionId: input.subscriptionId ?? null,
      checkoutId: null,
      metadata: input.metadata ?? {},
      status: input.status ?? "paid",
      id: input.orderId,
    },
    created,
  );
  o.refunded_amount = input.refundedCents ?? 0;
  o.modified_at = iso((input.modifiedAt ?? new Date()).getTime());
  return orderJson(state, o);
}

/** The JSON body of one delivery (envelope around `data`). */
export function webhookBody(type: string, data: Json, opts: { at?: Date; eventId?: string; apiVersion?: string } = {}): string {
  return JSON.stringify(envelope(type, data, opts));
}

/** Days after `from` (a convenience for period maths in specs). */
export function daysAfter(from: Date, days: number): Date {
  return new Date(plusDays(from.getTime(), days));
}

/** The end of a billing period that starts at `from`. */
export function periodEndAfter(from: Date, interval: "month" | "year"): Date {
  return new Date(periodEnd(from.getTime(), interval));
}

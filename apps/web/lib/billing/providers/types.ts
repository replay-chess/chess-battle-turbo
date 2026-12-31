// The provider-neutral billing interface (docs/decisions.md "Billing provider"). Every caller in the app — routes, the
// DAL, the webhook pipeline, the reconcile task, scripts — speaks only these types. One adapter per payment provider
// lives under lib/billing/providers/<name>/ and is the ONLY code that knows the provider's API, field names, status
// strings, env names or SDK; lib/billing/providers/index.ts is the one place that picks the adapter. Changing provider
// = a new adapter implementing `BillingProvider` + its env file + its e2e fake; nothing else changes.
//
// Vocabulary (ours, stored in users."subscriptionStatus"; the provider's raw string goes to "providerSubscriptionStatus"):
//   pending    a subscription that has not started yet (first charge / card check still running)  never entitled
//   active     paid or trialing; also a lifetime purchase                                          entitled
//   past_due   a renewal charge failed, the provider is retrying                                   entitled until currentPeriodEnd (capped grace)
//   on_hold    a renewal is blocked waiting on the customer                                        entitled until currentPeriodEnd
//   paused     the provider paused billing                                                         not entitled
//   cancelled  ended early (revoked, refunded, dunning exhausted)                                  not entitled (unless cancelAtPeriodEnd and period left)
//   expired    ended at the natural end of its period                                              not entitled
//   failed     never started (the first charge failed)                                             not entitled

/** Our subscription status vocabulary (see above). */
export type BillingStatus = "pending" | "active" | "past_due" | "on_hold" | "paused" | "cancelled" | "expired" | "failed";

export const BILLING_STATUSES: readonly BillingStatus[] = ["pending", "active", "past_due", "on_hold", "paused", "cancelled", "expired", "failed"];

/** What we sell. `monthly` / `yearly` are subscriptions, `lifetime` a one-time purchase whose access never ends. */
export type ProductKey = "monthly" | "yearly" | "lifetime";

/** One subscription as the adapter maps it. Dates are Date objects; every field uses our vocabulary. */
export interface SubscriptionSnapshot {
  subscriptionId: string;
  /** The provider's customer id. */
  customerId: string;
  /** Our users."referenceId" as the provider stores it on the customer (we set it at checkout), or null. */
  customerRef: string | null;
  /** The customer's email at the provider (matching fallback only; never logged). */
  customerEmail: string | null;
  productId: string;
  status: BillingStatus;
  /** The provider's own status string (audit, drift, logs). */
  providerStatus: string;
  /** Access-until for this status: the next renewal, the trial end, or the end of a scheduled cancellation. */
  currentPeriodEnd: Date | null;
  currentPeriodStart: Date | null;
  cancelAtPeriodEnd: boolean;
  createdAt: Date | null;
  /** When the subscription ended (revoked or expired), else null. */
  endedAt: Date | null;
  interval: "month" | "year" | null;
  /** The free-trial window, when this subscription has (or had) one. */
  trial: { start: Date; end: Date } | null;
  /** A plan change waiting for the period end. Undefined: the source does not say (leave the stored value alone). */
  scheduledChange?: { productId: string; effectiveAt: Date } | null;
  /** The provider's own paused-at, when its pause is used (P10 D6 fallback). Undefined: not reported. */
  pausedAt?: Date | null;
  /** The provider's time of THIS object version (its modification time). The compare-and-set key. Never now(). */
  providerTime: Date | null;
  /** The metadata the server set at checkout (string values only). */
  metadata: Record<string, string>;
}

/** Why an order exists. */
export type OrderKind = "purchase" | "subscription_create" | "subscription_cycle" | "subscription_update" | "other";

/** One order (a charge, or a $0 trial start) as the adapter maps it. Amounts are in cents of `currency`. */
export interface OrderSnapshot {
  orderId: string;
  customerId: string;
  customerRef: string | null;
  customerEmail: string | null;
  productId: string | null;
  subscriptionId: string | null;
  kind: OrderKind;
  /** pending: not paid yet; paid; refunded / partially_refunded; void: will never be paid. */
  status: "pending" | "paid" | "refunded" | "partially_refunded" | "void";
  /** What the customer was charged, tax included. */
  totalCents: number;
  /** Tax inside totalCents. */
  taxCents: number;
  /** totalCents without tax (refunds are expressed in this unit; the provider refunds the tax share itself). */
  netCents: number;
  /** Refunded so far (net, without tax). */
  refundedCents: number;
  /** What can still be refunded (net, without tax). */
  refundableCents: number;
  currency: string;
  createdAt: Date;
  providerTime: Date | null;
  metadata: Record<string, string>;
}

export type RefundReason = "guarantee" | "customer_request" | "duplicate" | "dispute_prevention" | "other";

/** One refund. */
export interface RefundSnapshot {
  refundId: string;
  orderId: string;
  customerId: string | null;
  subscriptionId: string | null;
  amountCents: number;
  status: "pending" | "succeeded" | "failed" | "canceled";
  /** Why: `guarantee` marks the money-back guarantee (one per person); `dispute_prevention` is the provider's own. */
  reason: RefundReason;
  createdAt: Date;
  providerTime: Date | null;
}

/** A payment dispute (chargeback) on an order. */
export interface DisputeSnapshot {
  disputeId: string;
  orderId: string | null;
  customerId: string | null;
  /** lost / prevented end the purchase's access at the provider; won keeps it. */
  status: "open" | "won" | "lost" | "prevented";
  providerTime: Date | null;
}

/** A checkout session's state as the activation and checkout guards need it. */
export interface CheckoutSnapshot {
  sessionId: string;
  /** open: the buyer can still pay; paid: payment succeeded; failed: refused; expired: abandoned or timed out. */
  state: "open" | "processing" | "paid" | "failed" | "expired";
  customerId: string | null;
  customerRef: string | null;
  productId: string | null;
  metadata: Record<string, string>;
  /** The subscription the checkout created (once paid), when the provider says. */
  subscriptionId: string | null;
  /** The order it created (once paid), when the provider says. */
  orderId: string | null;
  providerTime: Date | null;
  /** The provider's hosted page of this checkout while it can still be paid (tester ff067f6b: Finish Checkout). */
  url?: string | null;
  /** When the provider expires the checkout (unpaid). */
  expiresAt?: Date | null;
}

/** The input of a checkout session. Every value comes from the server (the users row, the catalogue, the ledger). */
export interface CheckoutInput {
  productKey: ProductKey;
  /** The provider product id for productKey (from the adapter's catalogue). */
  productId: string;
  /** Our users."referenceId": the provider customer's external id. Ties every later object to this member. */
  customerRef: string;
  /** The member's provider customer, when we already know it. */
  customerId: string | null;
  email: string;
  name: string | null;
  /** Server-set, copied onto the subscription/order (string values; no PII). */
  metadata: Record<string, string>;
  /** The trial-ledger decision: false disables the product's trial for this session. Subscriptions only. */
  trial: boolean;
  /** Where the provider sends the buyer after paying: an allow-listed path on our origin (the adapter appends its id). */
  successUrl: string;
  /** The checkout page's back link: an allow-listed path on our origin. */
  returnUrl: string;
  theme: "dark" | "light" | "system";
}

/** How a plan change bills: `now` charges the prorated difference immediately; `period_end` switches at renewal. */
export type PlanChangeTiming = "now" | "period_end";

/** One saved card. */
export interface PaymentMethodSnapshot {
  id: string;
  network: string | null;
  last4: string | null;
  expMonth: string | null;
  expYear: string | null;
  lastUsedAt: string | null;
}

/**
 * Per-call options (the routes' own deadlines). `retry: false` turns off the adapter's one retry of a read: the
 * webhook answers within the provider's 10 s window, so its calls get one short attempt each and a failure is retried
 * by the provider's redelivery instead (security review M1).
 */
export type CallOptions = { timeoutMs?: number; signal?: AbortSignal; retry?: boolean };

/** A verified webhook delivery (signature, timestamp and size checked by the adapter). */
export interface VerifiedDelivery {
  /** The delivery id (Standard Webhooks `webhook-id`): the idempotency key. */
  deliveryId: string;
  /** The provider's event type string (logs, `webhook_events.type`). */
  type: string;
  /** The provider's event time (the envelope timestamp). */
  occurredAt: Date | null;
  /** The parsed JSON body. */
  body: unknown;
  /** The webhook API version the provider says it used (null when not sent). */
  apiVersion: string | null;
}

/**
 * What one webhook event means to us (`mapEvent`). The pipeline (lib/billing/webhook-apply.ts) acts on it; every effect
 * is idempotent and ordered by `providerTime`.
 */
export type BillingEvent =
  | { kind: "subscription"; snapshot: SubscriptionSnapshot; paymentFailed: boolean }
  | { kind: "order"; order: OrderSnapshot }
  | { kind: "refund"; refund: RefundSnapshot }
  | { kind: "dispute"; dispute: DisputeSnapshot }
  | { kind: "checkout"; checkout: CheckoutSnapshot }
  | { kind: "ignored"; reason: string };

/** Static facts about the provider, for copy (legal pages, checkout hint) and telemetry. */
export interface ProviderInfo {
  /** Stable adapter id, stored in users."billingProvider" and webhook_events.provider. ≤ 16 chars. */
  id: string;
  /** The name members see ("Secure checkout by …", receipts). */
  displayName: string;
  /** The legal entity for the privacy page's processor list. */
  legalName: string;
  /** Public website. */
  website: string;
  /** Merchant-of-record style: the provider sells to the member and handles sales tax/VAT. */
  merchantOfRecord: boolean;
  /** Prices shown on our pages are what the checkout charges, tax included (true) or tax added at checkout (false). */
  pricesIncludeTax: boolean;
}

/** What this provider can do; the neutral code picks a fallback where it cannot. */
export interface ProviderCapabilities {
  /** An exact proration preview endpoint exists (else the app shows a local estimate). */
  planChangePreview: boolean;
  /** How a member updates their card: the provider portal, or a dedicated link. */
  paymentMethodUpdate: "portal" | "link";
  /** Moving the next renewal date (P10 D6 `defer` pause). */
  deferRenewal: boolean;
  /** A provider-side pause flag (P10 D6 fallback). */
  providerPause: boolean;
}

/** A provider error the routes map to HTTP (no provider message ever reaches a member). */
export class BillingProviderError extends Error {
  constructor(
    message: string,
    readonly kind: "timeout" | "rate_limited" | "unavailable" | "not_found" | "rejected" | "unauthorized" | "bad_response",
    readonly status: number | null = null,
    /** The provider's machine-readable error type, when any (logs only). */
    readonly code: string | null = null,
    readonly retryAfterSec: number | null = null,
  ) {
    super(message);
    this.name = "BillingProviderError";
  }
}

/** A webhook that failed verification (bad/missing signature, stale timestamp, oversize body, unknown version). */
export class WebhookVerificationError extends Error {
  constructor(readonly reason: "missing_headers" | "bad_signature" | "stale_timestamp" | "too_large" | "bad_json" | "wrong_version" | "not_configured") {
    super(`webhook verification failed: ${reason}`);
    this.name = "WebhookVerificationError";
  }
}

/** The configuration of the billing environment is invalid (fails closed at first use). */
export class BillingConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BillingConfigError";
  }
}

/** The adapter interface. Every method that reaches the provider is bounded (timeouts, one retry for reads only). */
export interface BillingProvider {
  readonly info: ProviderInfo;
  readonly capabilities: ProviderCapabilities;
  /** Our product key → the provider's product id (null when not configured). */
  productId(key: ProductKey): string | null;
  /** The provider product id → our product key (null for anything we do not sell). */
  productKeyOf(productId: string | null | undefined): ProductKey | null;

  // checkout
  createCheckout(input: CheckoutInput): Promise<{ sessionId: string; checkoutUrl: string }>;
  retrieveCheckout(sessionId: string, options?: CallOptions): Promise<CheckoutSnapshot>;

  // customers
  /** The customer whose external id is `customerRef`, or null. */
  findCustomerByRef(customerRef: string, options?: CallOptions): Promise<string | null>;
  updateCustomerEmail(customerId: string, email: string): Promise<void>;
  /** Account deletion (M5): delete the customer and anonymise its personal data at the provider, which also ends its
   *  live subscriptions and frees its email and external id for a later sign-up. Idempotent: an unknown or already
   *  deleted customer is done. */
  deleteCustomer(customerId: string): Promise<void>;

  // subscriptions
  listSubscriptions(customerId: string, options?: CallOptions): Promise<SubscriptionSnapshot[]>;
  retrieveSubscription(subscriptionId: string, options?: CallOptions): Promise<SubscriptionSnapshot>;
  /** Cancel at the end of the current period (or the trial): no further charge. */
  scheduleCancel(subscriptionId: string, input: { reason?: string | null; comment?: string | null }, options?: CallOptions): Promise<void>;
  /** Undo a period-end cancellation. */
  undoScheduledCancel(subscriptionId: string): Promise<void>;
  /** End the subscription now (no refund): account deletion, refunds, lifetime upgrade, duplicates. Idempotent. */
  cancelNow(subscriptionId: string, options?: CallOptions): Promise<void>;
  changePlan(subscriptionId: string, request: { productId: string; timing: PlanChangeTiming }): Promise<void>;
  /** Drop a plan change scheduled for the period end. */
  cancelPlanChange(subscriptionId: string): Promise<void>;
  /** P10 D6 `defer`: move the next renewal to `at` (capabilities.deferRenewal). */
  deferRenewal(subscriptionId: string, at: Date): Promise<void>;
  /** P10 D6 provider pause (capabilities.providerPause). */
  setProviderPause(subscriptionId: string, paused: boolean): Promise<void>;

  // orders, cards, refunds
  listOrders(customerId: string, options?: CallOptions & { limit?: number }): Promise<OrderSnapshot[]>;
  retrieveOrder(orderId: string, options?: CallOptions): Promise<OrderSnapshot>;
  /** The orders a checkout session created (the provider object of a paid checkout). */
  ordersOfCheckout(sessionId: string, options?: CallOptions): Promise<OrderSnapshot[]>;
  /** A short-lived URL of the order's invoice PDF. */
  invoiceUrl(orderId: string): Promise<string>;
  listPaymentMethods(customerId: string, options?: CallOptions): Promise<PaymentMethodSnapshot[]>;
  /** Refund (part of) a paid order. Server-side callers only (admin, support script, the lifetime-upgrade rule). */
  refund(
    orderId: string,
    input: { amountCents: number; reason: Exclude<RefundReason, "dispute_prevention">; comment: string | null },
    options?: CallOptions,
  ): Promise<{ refundId: string }>;

  // portal
  /** A short-lived customer portal URL for this customer only. */
  portalSession(customerId: string, returnUrl: string): Promise<{ url: string }>;

  // webhooks
  /** Verifies the raw body against the headers (throws WebhookVerificationError). Pure apart from the clock. */
  verifyWebhook(rawBody: string, headers: Headers, now?: Date): VerifiedDelivery;
  /** Maps a verified delivery to what it means for us. Pure. */
  mapEvent(delivery: VerifiedDelivery): BillingEvent;
  /** The part of a delivery we store (ids, statuses, times, amounts; never names, emails or addresses). Pure. */
  trimPayload(delivery: VerifiedDelivery): Record<string, unknown>;
}

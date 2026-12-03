// The Dodo REST calls of phase 4 (checkout, activation self-heal, the webhook's duplicate-trial guard), behind one
// small interface so routes and the DAL are tested with a fake (setDodoApi) and never reach Dodo in CI (D4-19).
//
//   getDodoApi()  → null when DODO_PAYMENTS_API_KEY is unset (callers answer 503 not_configured)
//
// Every call has a 5 s timeout and one retry (refresh.ts DODO_TIMEOUT_MS / DODO_MAX_RETRIES: a polled GET never waits
// on the SDK's 60 s default). The base URL is the SDK's own for DODO_PAYMENTS_ENVIRONMENT (test_mode unless
// "live_mode"), or DODO_API_BASE_URL in a test build only (dodo-env.ts; refused, i.e. thrown, anywhere else). The SDK
// loads lazily so route modules stay importable by the contract tests.
import type { SubscriptionSnapshot } from "./entitlement-rules";
import { dodoApiBaseUrl } from "./dodo-env";
import { DODO_MAX_RETRIES, DODO_TIMEOUT_MS, MAX_SUBSCRIPTIONS } from "./refresh";
import { timedProviderApi } from "./timed-api";

type Env = Readonly<Record<string, string | undefined>>;

/**
 * The checkout create's own timeout (D3). The first "Start 7-day free trial" of a fresh user failed with "Couldn't
 * open checkout. Nothing was charged." and the retry worked: Dodo's first session of a new customer (a customer record
 * is created with it) took longer than the 5 s polled-GET budget, so both attempts timed out (≈ 10 s) and the route
 * answered 502. The create is a click the member waits on, not a poll: 12 s, one retry, inside the route's
 * maxDuration 30 (app/api/checkout/route.ts).
 */
export const CHECKOUT_CREATE_TIMEOUT_MS = 12_000;

export type CheckoutSessionInput = {
  productId: string;
  /** An existing Dodo customer, else the email and name from the users row (never from the request). */
  customer: { customerId: string } | { email: string; name?: string };
  metadata: Record<string, string>;
  trialDays: number | null;
  returnUrl: string;
  theme: "dark" | "light" | "system";
};

/** A subscription read by id, with the fields the activation ownership check and the CAS need. */
export type DodoSubscription = SubscriptionSnapshot & {
  metadata?: Record<string, string> | null;
  updated_at?: string | null;
  /** P10 BIL-4: the card the subscription charges (the billing card's line). */
  payment_method_id?: string | null;
  /** P10 BIL-8's local estimate: the start of the current period. */
  previous_billing_date?: string | Date | null;
};

export interface DodoApi {
  createCheckoutSession(input: CheckoutSessionInput): Promise<{ sessionId: string; checkoutUrl: string }>;
  /** The customer's subscriptions (bounded by MAX_SUBSCRIPTIONS). */
  listSubscriptions(customerId: string): Promise<SubscriptionSnapshot[]>;
  retrieveSubscription(subscriptionId: string): Promise<DodoSubscription>;
  /** `payment_status` of a checkout session (null while the customer is still on the details step). */
  retrieveCheckoutSession(sessionId: string): Promise<{ paymentStatus: string | null }>;
  /** Plan 8.4.5: the duplicate trial ends at its trial end without a charge. Idempotent at Dodo. */
  cancelAtNextBillingDate(subscriptionId: string): Promise<void>;
}

// ── P10 membership calls (phase-10 plan §7.3, §7.7, §8.4; build-plan rule A7) ────────────────────────────────────
// Provider-neutral names on the same seam: the payment provider moves after the feature phases, and only this file
// changes then. The P10 routes read them with `billingProviderApi()` (below); P4's narrower fakes stay valid.

/** How a plan change bills (the provider's proration modes this app uses). */
export type PlanChangeBilling = "prorated_immediately" | "do_not_bill";

/** A plan change as the provider takes it (built by subscription-actions.ts from `decidePlanChange`). */
export type PlanChangeRequest = {
  productId: string;
  billing: PlanChangeBilling;
  effectiveAt: "immediately" | "next_billing_date";
};

/** The provider's preview answer, loosely typed (subscription-action-rules.ts `mapPlanChangePreview` maps it). */
export type RawPlanChangePreview = {
  immediate_charge?: {
    effective_at?: string | null;
    line_items?: ReadonlyArray<object> | null;
    summary?: { currency?: string | null; total_amount?: number | null; tax?: number | null; customer_credits?: number | null } | null;
  } | null;
  new_plan?: { product_id?: string | null; next_billing_date?: string | null; status?: string | null } | null;
};

/** One saved card (BIL-4). */
export type ProviderPaymentMethod = {
  id: string;
  network: string | null;
  last4: string | null;
  expMonth: string | null;
  expYear: string | null;
  lastUsedAt: string | null;
};

/** One payment of the customer (BIL-4 invoice rows). */
export type ProviderPayment = {
  paymentId: string;
  createdAt: string;
  /** The provider's status (`succeeded`, `failed`, …) or null. */
  status: string | null;
  totalAmount: number;
  currency: string;
  subscriptionId: string | null;
  productId: string | null;
  refunded: boolean;
  paymentMethodId: string | null;
};

/** Which customer a payment belongs to (BIL-5's ownership check). */
export type ProviderPaymentOwner = { paymentId: string; customerId: string | null };

/** Timeouts of the P10 calls: BIL-4 aborts after 4 s, BIL-8 after 4 s, the rest keep the seam's 5 s (one retry). */
export type CallOptions = { timeoutMs?: number; signal?: AbortSignal };

export interface BillingProviderApi extends DodoApi {
  /** D6 `defer`: move the next charge to `nextBillingDate` (the pause, cancel pause). */
  deferRenewal(subscriptionId: string, nextBillingDate: Date): Promise<void>;
  /** D6 fallback `PAUSE_MODE=provider`: the provider's own pause flag. */
  setProviderPause(subscriptionId: string, paused: boolean): Promise<void>;
  /** BIL-10: cancel at the period end with the member's reason. */
  scheduleCancel(subscriptionId: string, input: { feedback?: string; comment?: string }): Promise<void>;
  /** BIL-11: undo a period-end cancellation. */
  undoScheduledCancel(subscriptionId: string): Promise<void>;
  /** BIL-7: `paymentLink` when the provider wants the member to confirm a charge. */
  changePlan(subscriptionId: string, request: PlanChangeRequest): Promise<{ paymentLink: string | null }>;
  /** BIL-8 (read-only on the provider). */
  previewPlanChange(subscriptionId: string, request: PlanChangeRequest, options?: CallOptions): Promise<RawPlanChangePreview>;
  /** BIL-9: drop a scheduled plan change. */
  cancelPlanChange(subscriptionId: string): Promise<void>;
  /** BIL-13. */
  paymentMethodUpdateLink(subscriptionId: string, returnUrl: string): Promise<{ paymentLink: string; expiresOn: string | null }>;
  listPaymentMethods(customerId: string, options?: CallOptions): Promise<ProviderPaymentMethod[]>;
  listPayments(customerId: string, options?: CallOptions & { limit?: number }): Promise<ProviderPayment[]>;
  retrievePayment(paymentId: string): Promise<ProviderPaymentOwner>;
  /** BIL-5: the invoice PDF as a stream (the caller sets the headers). */
  invoicePdf(paymentId: string): Promise<ReadableStream<Uint8Array>>;
  /** BIL-14 / the portal alias. */
  portalSession(customerId: string): Promise<{ url: string }>;
  /** INT-P3: the member's current email on the provider's customer. */
  updateCustomerEmail(customerId: string, email: string): Promise<void>;
  /** Account deletion (P10 WP5 `billing_cancel`): end the subscription now. */
  cancelNow(subscriptionId: string): Promise<void>;
}

/** True when a DodoApi (perhaps a P4 test fake) also carries the P10 membership calls. */
export function isBillingProviderApi(api: DodoApi | null): api is BillingProviderApi {
  return !!api && typeof (api as Partial<BillingProviderApi>).deferRenewal === "function";
}

/**
 * The provider with the P10 calls, or null without a key (routes answer 503 not_configured). A test override that is
 * only P4's narrow fake counts as "not configured" for the P10 routes.
 */
export async function billingProviderApi(env: Env = process.env): Promise<BillingProviderApi | null> {
  const api = await getDodoApi(env);
  return isBillingProviderApi(api) ? api : null;
}

/** Thrown when Dodo answered without the field the caller needs (e.g. a session without a checkout URL). */
export class DodoResponseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DodoResponseError";
  }
}

/** `details.kind` of a 502 upstream_unavailable from a Dodo failure (D4-05). */
export function dodoErrorKind(err: unknown): "timeout" | "error" {
  const name = err instanceof Error ? err.name : "";
  return /timeout/i.test(name) || (err as { code?: unknown })?.code === "ETIMEDOUT" ? "timeout" : "error";
}

let override: DodoApi | null | undefined;

/** Test seam (contract, unit and integration tests); returns a restore function. */
export function setDodoApi(api: DodoApi | null): () => void {
  const previous = override;
  override = api;
  return () => {
    override = previous;
  };
}

/** The Dodo API, or null without DODO_PAYMENTS_API_KEY. Throws DodoBaseUrlRefusedError on a refused override. */
export async function getDodoApi(env: Env = process.env): Promise<DodoApi | BillingProviderApi | null> {
  if (override !== undefined) return override;
  const key = env.DODO_PAYMENTS_API_KEY?.trim();
  if (!key) return null;
  const baseURL = dodoApiBaseUrl(env);
  const { default: DodoPayments } = await import("dodopayments");
  // The SDK refuses `environment` together with `baseURL` ("Ambiguous URL"): the override replaces the environment.
  const client = new DodoPayments({
    bearerToken: key,
    ...(baseURL ? { baseURL } : { environment: env.DODO_PAYMENTS_ENVIRONMENT === "live_mode" ? "live_mode" : "test_mode" }),
    timeout: DODO_TIMEOUT_MS,
    maxRetries: DODO_MAX_RETRIES,
  });
  // §10.2 `billing.dodo.latency_ms{call}` on every call of the real client (FIX-1, verify-1 M10).
  return timedProviderApi<DodoApi | BillingProviderApi>(realDodoApi(client), (call, ms, ok) => {
    void import("@/lib/p10/metrics.server").then((m) => m.serverMetric("distribution", "billing.dodo.latency_ms", ms, { call, ok })).catch(() => undefined);
  });
}

function realDodoApi(client: InstanceType<(typeof import("dodopayments"))["default"]>): DodoApi | BillingProviderApi {
  return {
    async createCheckoutSession(input) {
      const session = await client.checkoutSessions.create({
        product_cart: [{ product_id: input.productId, quantity: 1 }],
        customer: "customerId" in input.customer ? { customer_id: input.customer.customerId } : { email: input.customer.email, name: input.customer.name },
        metadata: input.metadata,
        ...(input.trialDays ? { subscription_data: { trial_period_days: input.trialDays } } : {}),
        return_url: input.returnUrl,
        customization: { theme: input.theme, show_order_details: true },
        // Land straight back in the app (the activating page confirms activation itself).
        feature_flags: { redirect_immediately: true, allow_discount_code: true },
      }, { timeout: CHECKOUT_CREATE_TIMEOUT_MS, maxRetries: DODO_MAX_RETRIES });
      if (!session.checkout_url) throw new DodoResponseError("checkout session without a checkout_url");
      return { sessionId: session.session_id, checkoutUrl: session.checkout_url };
    },
    async listSubscriptions(customerId) {
      const out: SubscriptionSnapshot[] = [];
      for await (const subscription of client.subscriptions.list({ customer_id: customerId })) {
        out.push(subscription);
        if (out.length >= MAX_SUBSCRIPTIONS) break;
      }
      return out;
    },
    async retrieveSubscription(subscriptionId) {
      const sub = await client.subscriptions.retrieve(subscriptionId);
      return sub as DodoSubscription;
    },
    async retrieveCheckoutSession(sessionId) {
      const status = await client.checkoutSessions.retrieve(sessionId);
      return { paymentStatus: status.payment_status ?? null };
    },
    async cancelAtNextBillingDate(subscriptionId) {
      await client.subscriptions.update(subscriptionId, { cancel_at_next_billing_date: true });
    },
    // ── P10 (BillingProviderApi) ──
    async deferRenewal(subscriptionId, nextBillingDate) {
      await client.subscriptions.update(subscriptionId, { next_billing_date: nextBillingDate.toISOString() });
    },
    async setProviderPause(subscriptionId, paused) {
      await client.subscriptions.update(subscriptionId, { pause: paused });
    },
    async scheduleCancel(subscriptionId, input) {
      await client.subscriptions.update(subscriptionId, {
        cancel_at_next_billing_date: true,
        cancel_reason: "cancelled_by_customer",
        ...(input.feedback ? { cancellation_feedback: input.feedback } : {}),
        ...(input.comment ? { cancellation_comment: input.comment } : {}),
      } as never);
    },
    async undoScheduledCancel(subscriptionId) {
      await client.subscriptions.update(subscriptionId, { cancel_at_next_billing_date: false });
    },
    async changePlan(subscriptionId, request) {
      const res = (await client.subscriptions.changePlan(subscriptionId, changePlanBody(request))) as unknown as { payment_link?: string | null } | undefined;
      return { paymentLink: res?.payment_link ?? null };
    },
    async previewPlanChange(subscriptionId, request, options) {
      const res = await client.subscriptions.previewChangePlan(subscriptionId, changePlanBody(request), callOptions(options));
      return res as unknown as RawPlanChangePreview;
    },
    async cancelPlanChange(subscriptionId) {
      await client.subscriptions.cancelChangePlan(subscriptionId);
    },
    async paymentMethodUpdateLink(subscriptionId, returnUrl) {
      const res = (await client.subscriptions.updatePaymentMethod(subscriptionId, { payment_method: { type: "new", return_url: returnUrl } })) as unknown as {
        payment_link?: string | null;
        expires_on?: string | null;
      };
      if (!res?.payment_link) throw new DodoResponseError("payment-method update without a payment_link");
      return { paymentLink: res.payment_link, expiresOn: res.expires_on ?? null };
    },
    async listPaymentMethods(customerId, options) {
      const res = (await client.customers.retrievePaymentMethods(customerId, callOptions(options))) as unknown as {
        items?: { payment_method_id: string; last_used_at?: string | null; card?: { card_network?: string | null; last4_digits?: string | null; expiry_month?: string | null; expiry_year?: string | null } | null }[];
      };
      return (res.items ?? []).map((m) => ({
        id: m.payment_method_id,
        network: m.card?.card_network ?? null,
        last4: m.card?.last4_digits ?? null,
        expMonth: m.card?.expiry_month ?? null,
        expYear: m.card?.expiry_year ?? null,
        lastUsedAt: m.last_used_at ?? null,
      }));
    },
    async listPayments(customerId, options) {
      const limit = options?.limit ?? 12;
      const out: ProviderPayment[] = [];
      const page = await client.payments.list({ customer_id: customerId, page_size: limit } as never, callOptions(options));
      for (const p of (page as unknown as { items?: Record<string, unknown>[] }).items ?? []) {
        out.push({
          paymentId: String(p.payment_id),
          createdAt: String(p.created_at),
          status: typeof p.status === "string" ? p.status : null,
          totalAmount: typeof p.total_amount === "number" ? p.total_amount : 0,
          currency: typeof p.currency === "string" ? p.currency : "USD",
          subscriptionId: typeof p.subscription_id === "string" ? p.subscription_id : null,
          productId: typeof p.product_id === "string" ? p.product_id : null,
          refunded: p.refund_status === "succeeded" || p.refund_status === "refunded",
          paymentMethodId: typeof p.payment_method_id === "string" ? p.payment_method_id : null,
        });
        if (out.length >= limit) break;
      }
      return out;
    },
    async retrievePayment(paymentId) {
      const p = (await client.payments.retrieve(paymentId)) as unknown as { payment_id: string; customer?: { customer_id?: string | null } | null };
      return { paymentId: p.payment_id, customerId: p.customer?.customer_id ?? null };
    },
    async invoicePdf(paymentId) {
      const res = (await client.invoices.payments.retrieve(paymentId)) as unknown as Response;
      if (!res.body) throw new DodoResponseError("invoice without a body");
      return res.body;
    },
    async portalSession(customerId) {
      const session = await client.customers.customerPortal.create(customerId, { send_email: false });
      if (!session.link) throw new DodoResponseError("portal session without a link");
      return { url: session.link };
    },
    async updateCustomerEmail(customerId, email) {
      await client.customers.update(customerId, { email });
    },
    async cancelNow(subscriptionId) {
      await client.subscriptions.update(subscriptionId, { status: "cancelled" });
    },
  } satisfies BillingProviderApi;
}

/** The provider's change-plan body (BIL-7 / BIL-8 share it). */
function changePlanBody(request: PlanChangeRequest) {
  return {
    product_id: request.productId,
    quantity: 1,
    proration_billing_mode: request.billing,
    effective_at: request.effectiveAt,
    on_payment_failure: "prevent_change",
    // A member who scheduled a downgrade and then upgrades (or the reverse) is not blocked by the pending schedule.
    cancel_scheduled_change_plan: true,
  } as never;
}

function callOptions(options: CallOptions | undefined): { timeout?: number; signal?: AbortSignal; maxRetries?: number } {
  if (!options) return {};
  return {
    ...(options.timeoutMs ? { timeout: options.timeoutMs, maxRetries: 0 } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  };
}

// The Polar adapter: implements the neutral BillingProvider over Polar's REST API (pinned to POLAR_API_VERSION).
// Endpoints, fields and scopes: ~/.config/replay-chess/build/polar/polar-api-notes.md (each with its doc URL).
//
//   createCheckout        POST /v1/checkouts/          products, external_customer_id (our referenceId), customer_email,
//                                                      customer_name, metadata, allow_trial (subscriptions), currency usd,
//                                                      allow_discount_codes false, success_url (+checkout_id={CHECKOUT_ID}),
//                                                      return_url; the hosted page gets ?theme=
//   retrieveCheckout      GET  /v1/checkouts/{id}
//   ordersOfCheckout      GET  /v1/orders/?checkout_id=
//   findCustomerByRef     GET  /v1/customers/external/{ref}
//   updateCustomerEmail   PATCH /v1/customers/{id} {email}
//   deleteCustomer        DELETE /v1/customers/{id}?anonymize=true (204; 404 = already gone; sandbox-checked 2026-12-24:
//                                                      email and external id are free again afterwards)
//   listSubscriptions     GET  /v1/subscriptions/?customer_id=&limit=100
//   retrieveSubscription  GET  /v1/subscriptions/{id}
//   scheduleCancel        PATCH {cancel_at_period_end:true, customer_cancellation_reason, customer_cancellation_comment}
//   undoScheduledCancel   PATCH {cancel_at_period_end:false}
//   cancelNow             DELETE /v1/subscriptions/{id} (revoke; 403 AlreadyCanceledSubscription = done)
//   changePlan            PATCH {product_id, proration_behavior: invoice (now) | next_period (period end)}
//   cancelPlanChange      PATCH {pending_update:null}
//   deferRenewal          PATCH {current_billing_period_end}
//   setProviderPause      PATCH {pause_at_period_end} (pause) / {resume:true} (resume)
//   listOrders            GET  /v1/orders/?customer_id=&limit=
//   retrieveOrder         GET  /v1/orders/{id}
//   invoiceUrl            GET  /v1/orders/{id}/invoice (POST first when not generated yet)
//   listPaymentMethods    GET  /v1/customers/{id}/payment-methods (best effort: [] when absent)
//   refund                POST /v1/refunds/ {order_id, reason, amount (net), comment}
//   portalSession         POST /v1/customer-sessions/ {customer_id, return_url}
import {
  BillingProviderError,
  type BillingProvider,
  type CallOptions,
  type CheckoutSnapshot,
  type OrderSnapshot,
  type ProductKey,
  type SubscriptionSnapshot,
} from "../types";
import { polarConfig, polarServer, polarWebhookSecrets, type PolarConfig } from "./env";
import { CHECKOUT_CREATE_TIMEOUT_MS, createHttp } from "./http";
import { POLAR_INFO } from "./info";
import { cancellationReason, polarRefundReason, itemsOf, mapCheckout, mapOrder, mapPaymentMethod, mapSubscription, obj, str } from "./map";
import { mapPolarEvent, trimPolarPayload, verifyPolarWebhook } from "./webhook";

export { polarProductIds } from "./env";

type Env = Readonly<Record<string, string | undefined>>;

/** A customer has never had more subscriptions than this; the primary one is among the newest anyway. */
export const MAX_SUBSCRIPTIONS = 100;

function must<T>(value: T | null, what: string): T {
  if (value === null) throw new BillingProviderError(`provider answered without a valid ${what}`, "bad_response");
  return value;
}

/** Appends `checkout_id={CHECKOUT_ID}` to an allow-listed success URL (URLSearchParams escaping, then the literal token). */
export function withCheckoutIdPlaceholder(successUrl: string): string {
  const url = new URL(successUrl);
  url.searchParams.delete("checkout_id");
  const sep = url.search ? "&" : "?";
  // Polar substitutes the literal `{CHECKOUT_ID}`; URL serialisation would percent-encode the braces.
  return `${url.toString()}${sep}checkout_id={CHECKOUT_ID}`;
}

export function createPolarProviderFromConfig(config: PolarConfig, fetchImpl?: typeof fetch): BillingProvider {
  const http = createHttp({ baseUrl: config.baseUrl, accessToken: config.accessToken, fetchImpl });
  const products = config.products;
  const keyOf = (productId: string | null | undefined): ProductKey | null => {
    if (!productId) return null;
    if (productId === products.monthly) return "monthly";
    if (productId === products.yearly) return "yearly";
    if (productId === products.lifetime) return "lifetime";
    return null;
  };
  const subscription = (raw: unknown): SubscriptionSnapshot => must(mapSubscription(raw), "subscription");
  const order = (raw: unknown): OrderSnapshot => must(mapOrder(raw), "order");
  const patch = (id: string, body: unknown, options?: CallOptions) =>
    http.request("PATCH", `/v1/subscriptions/${encodeURIComponent(id)}`, { ...(options ?? {}), body });

  return {
    info: POLAR_INFO,
    capabilities: { planChangePreview: false, paymentMethodUpdate: "portal", deferRenewal: true, providerPause: true },
    productId: (key) => products[key],
    productKeyOf: keyOf,

    async createCheckout(input) {
      const recurring = input.productKey !== "lifetime";
      const body = (prefill: boolean) => ({
        products: [input.productId],
        // 2027-01 refuses customer_id together with external_customer_id: the external id is the one that ties the
        // purchase to the member (it matches the existing customer, or creates it on payment).
        external_customer_id: input.customerRef,
        ...(prefill ? { customer_email: input.email, ...(input.name ? { customer_name: input.name } : {}) } : {}),
        metadata: input.metadata,
        ...(recurring ? { allow_trial: input.trial } : {}),
        allow_discount_codes: false,
        currency: "usd",
        success_url: withCheckoutIdPlaceholder(input.successUrl),
        return_url: input.returnUrl,
      });
      let res: unknown;
      try {
        res = await http.request<unknown>("POST", "/v1/checkouts/", { timeoutMs: CHECKOUT_CREATE_TIMEOUT_MS, body: body(true) });
      } catch (err) {
        // Polar validates the prefilled email (a domain that does not exist is refused). The prefill is a convenience:
        // the session is created without it and the buyer types the address on the provider's page.
        if (!(err instanceof BillingProviderError && err.status === 422 && /customer_(email|name)/.test(err.code ?? ""))) throw err;
        res = await http.request<unknown>("POST", "/v1/checkouts/", { timeoutMs: CHECKOUT_CREATE_TIMEOUT_MS, body: body(false) });
      }
      const o = obj(res);
      const sessionId = must(str(o?.id), "checkout id");
      const rawUrl = must(str(o?.url), "checkout url");
      const url = new URL(rawUrl);
      if (url.protocol !== "https:" && !config.overridden) throw new BillingProviderError("checkout url is not https", "bad_response");
      if (input.theme !== "system") url.searchParams.set("theme", input.theme);
      return { sessionId, checkoutUrl: url.toString() };
    },
    async retrieveCheckout(sessionId, options) {
      return must(mapCheckout(await http.request("GET", `/v1/checkouts/${encodeURIComponent(sessionId)}`, options ?? {})), "checkout") as CheckoutSnapshot;
    },
    async ordersOfCheckout(sessionId, options) {
      const res = await http.request("GET", "/v1/orders/", { ...(options ?? {}), query: { checkout_id: sessionId, limit: 10 } });
      return itemsOf(res).map(mapOrder).filter((x): x is OrderSnapshot => x !== null);
    },

    async findCustomerByRef(customerRef, options) {
      try {
        const res = await http.request("GET", `/v1/customers/external/${encodeURIComponent(customerRef)}`, options ?? {});
        return str(obj(res)?.id);
      } catch (err) {
        if (err instanceof BillingProviderError && err.kind === "not_found") return null;
        throw err;
      }
    },
    async updateCustomerEmail(customerId, email) {
      await http.request("PATCH", `/v1/customers/${encodeURIComponent(customerId)}`, { body: { email } });
    },
    async deleteCustomer(customerId) {
      try {
        await http.request("DELETE", `/v1/customers/${encodeURIComponent(customerId)}`, { query: { anonymize: "true" }, expect: "none" });
      } catch (err) {
        // Already deleted (or never existed): nothing personal is left at the provider. Idempotent by design.
        if (err instanceof BillingProviderError && err.kind === "not_found") return;
        throw err;
      }
    },

    async listSubscriptions(customerId, options) {
      const res = await http.request("GET", "/v1/subscriptions/", {
        ...(options ?? {}),
        query: { customer_id: customerId, limit: MAX_SUBSCRIPTIONS, sorting: "-started_at" },
      });
      return itemsOf(res).map(mapSubscription).filter((x): x is SubscriptionSnapshot => x !== null);
    },
    async retrieveSubscription(subscriptionId, options) {
      return subscription(await http.request("GET", `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`, options ?? {}));
    },
    async scheduleCancel(subscriptionId, input, options) {
      const reason = cancellationReason(input.reason);
      const comment = input.comment?.trim().slice(0, 500) || null;
      await patch(
        subscriptionId,
        {
          cancel_at_period_end: true,
          ...(reason ? { customer_cancellation_reason: reason } : {}),
          ...(comment ? { customer_cancellation_comment: comment } : {}),
        },
        options,
      );
    },
    async undoScheduledCancel(subscriptionId) {
      await patch(subscriptionId, { cancel_at_period_end: false });
    },
    async cancelNow(subscriptionId, options) {
      try {
        await http.request("DELETE", `/v1/subscriptions/${encodeURIComponent(subscriptionId)}`, options ?? {});
      } catch (err) {
        // Already ended: the goal (no further charge, no access) holds. Idempotent by design.
        if (err instanceof BillingProviderError && err.status === 403 && err.code === "AlreadyCanceledSubscription") return;
        throw err;
      }
    },
    async changePlan(subscriptionId, request) {
      await patch(subscriptionId, { product_id: request.productId, proration_behavior: request.timing === "now" ? "invoice" : "next_period" });
    },
    async cancelPlanChange(subscriptionId) {
      await patch(subscriptionId, { pending_update: null });
    },
    async deferRenewal(subscriptionId, at) {
      await patch(subscriptionId, { current_billing_period_end: at.toISOString() });
    },
    async setProviderPause(subscriptionId, paused) {
      await patch(subscriptionId, paused ? { pause_at_period_end: true } : { resume: true });
    },

    async listOrders(customerId, options) {
      const limit = Math.min(Math.max(options?.limit ?? 12, 1), 100);
      const res = await http.request("GET", "/v1/orders/", { ...(options ?? {}), query: { customer_id: customerId, limit, sorting: "-created_at" } });
      return itemsOf(res).map(mapOrder).filter((x): x is OrderSnapshot => x !== null);
    },
    async retrieveOrder(orderId, options) {
      return order(await http.request("GET", `/v1/orders/${encodeURIComponent(orderId)}`, options ?? {}));
    },
    async invoiceUrl(orderId) {
      const path = `/v1/orders/${encodeURIComponent(orderId)}/invoice`;
      const read = async () => str(obj(await http.request("GET", path))?.url);
      try {
        const url = await read();
        if (url) return url;
      } catch (err) {
        if (!(err instanceof BillingProviderError) || (err.kind !== "not_found" && err.kind !== "rejected")) throw err;
      }
      await http.request("POST", path, { expect: "none" });
      return must(await read(), "invoice url");
    },
    async listPaymentMethods(customerId, options) {
      try {
        const res = await http.request("GET", `/v1/customers/${encodeURIComponent(customerId)}/payment-methods`, { ...(options ?? {}), query: { limit: 10 } });
        return itemsOf(res).map(mapPaymentMethod).filter((x) => x !== null);
      } catch (err) {
        if (err instanceof BillingProviderError && err.kind === "not_found") return [];
        throw err;
      }
    },
    async refund(orderId, input, options) {
      const res = await http.request("POST", "/v1/refunds/", {
        ...(options ?? {}),
        body: {
          order_id: orderId,
          reason: polarRefundReason(input.reason),
          amount: input.amountCents,
          ...(input.comment ? { comment: input.comment.slice(0, 500) } : {}),
        },
      });
      return { refundId: must(str(obj(res)?.id), "refund id") };
    },

    async portalSession(customerId, returnUrl) {
      const res = await http.request("POST", "/v1/customer-sessions/", { body: { customer_id: customerId, return_url: returnUrl } });
      const url = must(str(obj(res)?.customer_portal_url), "portal url");
      if (!url.startsWith("https://") && !config.overridden) throw new BillingProviderError("portal url is not https", "bad_response");
      return { url };
    },

    verifyWebhook: (rawBody, headers, now) => verifyPolarWebhook(rawBody, headers, config.webhookSecrets, now),
    mapEvent: mapPolarEvent,
    trimPayload: trimPolarPayload,
  };
}

/** The adapter for this environment, or null without an access token (throws BillingConfigError when unsafe). */
export function createPolarProvider(env: Env): BillingProvider | null {
  const config = polarConfig(env);
  return config ? createPolarProviderFromConfig(config) : null;
}

/**
 * Webhook verification only (the webhook route): needs the secrets and a valid server setting, not the access token.
 * Null when no secret is configured.
 */
export function createPolarWebhooks(env: Env): Pick<BillingProvider, "info" | "verifyWebhook" | "mapEvent" | "trimPayload"> | null {
  polarServer(env);
  const secrets = polarWebhookSecrets(env);
  if (secrets.length === 0) return null;
  return {
    info: POLAR_INFO,
    verifyWebhook: (rawBody, headers, now) => verifyPolarWebhook(rawBody, headers, secrets, now),
    mapEvent: mapPolarEvent,
    trimPayload: trimPolarPayload,
  };
}

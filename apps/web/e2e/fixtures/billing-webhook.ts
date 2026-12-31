// Signed payment-provider webhooks for the e2e specs (phase-04 plan §12.4 "Infrastructure"; D4-19; DESIGN "Webhook").
//
// Signs any event with the web server's webhook secret (Standard Webhooks, the billing fake's own signer: e2e/mocks/
// polar/signer.ts) and POSTs it to /api/webhook/billing. The secret is the one playwright.config.ts gives the web and
// the fake for this run (or the harness env file's); against a deployed site it differs, so specs that use this are
// `@local-only`. The payload builders are the fake's (the provider's API shapes, version-pinned).
//
//   const data = billingSubscription({ customerRef: row.referenceId, email, status: "active" });
//   expect((await sendBillingWebhook(request, "subscription.active", data)).status).toBe(200);
//
// Pure apart from the network call (no Playwright import), so the unit test checks it against the app's verifier.
import {
  OLD_WEBHOOK_VERSION,
  PINNED_WEBHOOK_VERSION,
  WEBHOOK_SECRET_ENV,
  daysAfter,
  orderPayload,
  periodEndAfter,
  subscriptionPayload,
  webhookBody,
  webhookSecretFromEnv,
  type OrderPayloadInput,
  type SubscriptionPayloadInput,
} from "../mocks/polar/payloads";
import { newWebhookId, newWebhookSecret, signedHeaders } from "../mocks/polar/signer";
import { WEBHOOK_PATH } from "../mocks/polar/deliver";

export { OLD_WEBHOOK_VERSION, PINNED_WEBHOOK_VERSION, WEBHOOK_PATH, daysAfter, newWebhookId, newWebhookSecret, periodEndAfter };
export type { OrderPayloadInput, SubscriptionPayloadInput };

/** A provider subscription object (data of `subscription.*` events). */
export const billingSubscription = subscriptionPayload;
/** A provider order object (data of `order.*` events). */
export const billingOrder = orderPayload;

/** The server's webhook secret, or undefined (specs skip with this reason). */
export function billingWebhookSecret(): string | undefined {
  return webhookSecretFromEnv();
}
export const BILLING_WEBHOOK_SKIP_REASON = `${WEBHOOK_SECRET_ENV} is not set: run through playwright.config.ts (one per run) or the harness env file`;

export type SignedWebhook = { body: string; headers: Record<string, string> };

export type SignOptions = {
  /** Default: the server's secret. */
  secret?: string;
  /** The delivery id (`webhook-id`); default a fresh one. The same id again is a redelivery. */
  id?: string;
  /** The event time (envelope `timestamp`); default now. */
  at?: Date;
  /** The signing time (`webhook-timestamp`); default now. A time > 5 minutes away is refused by the app. */
  signedAt?: Date;
  /** The `webhook-api-version` header and payload `api_version` (default the pinned one; null leaves the header out). */
  apiVersion?: string | null;
  eventId?: string;
};

/** The signed request for one event. Throws without a secret: never send unsigned. */
export function signBillingWebhook(type: string, data: unknown, opts: SignOptions = {}): SignedWebhook {
  const secret = opts.secret ?? billingWebhookSecret();
  if (!secret) throw new Error(BILLING_WEBHOOK_SKIP_REASON);
  const apiVersion = opts.apiVersion === undefined ? PINNED_WEBHOOK_VERSION : opts.apiVersion;
  const body = webhookBody(type, data as Record<string, unknown>, { at: opts.at, eventId: opts.eventId, apiVersion: apiVersion ?? PINNED_WEBHOOK_VERSION });
  return { body, headers: signedHeaders(secret, body, { id: opts.id ?? newWebhookId(), at: opts.signedAt, apiVersion }) };
}

/** Anything with Playwright's `request.post` shape (an APIRequestContext), or a base URL for plain fetch. */
type Poster = { post(url: string, init: { data: string; headers: Record<string, string> }): Promise<{ status(): number; text(): Promise<string> }> };

/** Posts an already signed request (a replay re-posts the same one). */
export async function postBillingWebhook(target: Poster | string, signed: SignedWebhook): Promise<{ status: number; body: string }> {
  if (typeof target === "string") {
    const res = await fetch(`${target.replace(/\/$/, "")}${WEBHOOK_PATH}`, {
      method: "POST",
      headers: signed.headers,
      body: signed.body,
      signal: AbortSignal.timeout(30_000),
    });
    return { status: res.status, body: await res.text() };
  }
  const res = await target.post(WEBHOOK_PATH, { data: signed.body, headers: signed.headers });
  return { status: res.status(), body: await res.text() };
}

/** Signs and POSTs one event to /api/webhook/billing; returns the status and body. */
export async function sendBillingWebhook(target: Poster | string, type: string, data: unknown, opts: SignOptions = {}): Promise<{ status: number; body: string }> {
  return postBillingWebhook(target, signBillingWebhook(type, data, opts));
}

export type { SubscriptionPayloadInput as BillingSubscriptionInput };

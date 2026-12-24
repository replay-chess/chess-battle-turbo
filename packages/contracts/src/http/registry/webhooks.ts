import { defineEndpoint } from "../endpoint";
import { WebhookAckData } from "../webhooks";

export const webhookEndpoints = {
  /** A8. The payment provider's events: Standard Webhooks signature; deduped on webhook-id; compare-and-set apply. */
  billing: defineEndpoint({
    id: "webhook.billing",
    method: "POST",
    path: "/api/webhook/billing",
    auth: "webhook",
    class: "WH",
    cache: "no-store",
    maxBodyBytes: 262_144,
    response: WebhookAckData,
    summary: "Payment provider subscription, order, refund and dispute events",
  }),
  /** Native store purchases: App Store Server Notifications V2. The payload is a JWS signed by Apple; deduped on its UUID. */
  appStore: defineEndpoint({
    id: "webhook.appStore",
    method: "POST",
    path: "/api/webhook/app-store",
    auth: "webhook",
    class: "WH",
    cache: "no-store",
    maxBodyBytes: 262_144,
    response: WebhookAckData,
    summary: "App Store subscription, refund and revocation events",
  }),
  /** Native store purchases: Google Play real-time developer notifications, a Pub/Sub push with a Google OIDC token. */
  googlePlay: defineEndpoint({
    id: "webhook.googlePlay",
    method: "POST",
    path: "/api/webhook/google-play",
    auth: "webhook",
    class: "WH",
    cache: "no-store",
    maxBodyBytes: 65_536,
    response: WebhookAckData,
    summary: "Google Play subscription, purchase and refund events",
  }),
  /** A7. Svix signature; user.created, user.updated, user.deleted. */
  clerk: defineEndpoint({
    id: "webhook.clerk",
    method: "POST",
    path: "/api/webhook/clerk",
    auth: "webhook",
    class: "WH",
    cache: "no-store",
    maxBodyBytes: 262_144,
    response: WebhookAckData,
    summary: "Clerk user lifecycle events",
  }),
} as const;

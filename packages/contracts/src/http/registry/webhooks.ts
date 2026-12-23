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

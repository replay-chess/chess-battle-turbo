import { webhookEndpoints } from "@repo/contracts/http/registry";
import { ApiError } from "@/lib/api/api-error";
import { getRouteDeps } from "@/lib/api/context";
import { route } from "@/lib/api/route";
import { BillingConfigError, BillingProviderError } from "@/lib/billing/providers/types";
import { readPlayPush } from "@/lib/billing/stores/google/map";
import { GoogleOidcError, verifyGooglePush } from "@/lib/billing/stores/google/oidc";
import { safeLogError } from "@/lib/webhooks/record";

export const maxDuration = 30;

/**
 * Google Play real-time developer notifications, pushed by Pub/Sub (docs/runbooks/store-billing.md). The sender is
 * proven by the OIDC token Google signs for our push subscription (→ 401 otherwise). The message only names a purchase;
 * its state is read from Google. The Pub/Sub message id is the idempotency key. A message we cannot read is
 * acknowledged and logged: Pub/Sub would deliver it again for days. 503 while store purchases are off, or when Google's
 * public keys cannot be read.
 */
export const POST = route({ ...webhookEndpoints.googlePlay, rawBody: true }, async ({ req, rawBody, after, now }) => {
  const { googlePlay } = await import("@/lib/billing/stores/iap.server");
  let play;
  try {
    play = googlePlay(getRouteDeps().env);
  } catch (err) {
    if (!(err instanceof BillingConfigError)) throw err;
    safeLogError("[billing] Google Play notification refused: unsafe configuration");
  }
  if (!play?.config.pubsub) throw new ApiError("not_configured");

  try {
    await verifyGooglePush(req.headers.get("authorization"), play.config.pubsub, now);
  } catch (err) {
    if (err instanceof GoogleOidcError) throw new ApiError("unauthorized", { message: "Invalid webhook signature." });
    if (err instanceof BillingProviderError) throw new ApiError("unavailable", { retryAfterSec: 30 });
    throw err;
  }
  const n = readPlayPush(rawBody ?? "");
  if (!n) {
    safeLogError("[billing] an unreadable Google Play notification was dropped");
    return { received: true as const, duplicate: false };
  }
  const [{ handlePlayNotification }, { runStoreWebhook }] = await Promise.all([
    import("@/lib/billing/stores/notifications.server"),
    import("@/lib/billing/stores/webhook.server"),
  ]);
  const source = play;
  return runStoreWebhook({ store: "google_play", eventId: n.messageId, type: n.type, eventTime: n.eventTime, payload: { kind: n.kind }, now, after, handle: () => handlePlayNotification(source, n, now) });
});

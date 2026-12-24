import { webhookEndpoints } from "@repo/contracts/http/registry";
import { ApiError } from "@/lib/api/api-error";
import { getRouteDeps } from "@/lib/api/context";
import { route } from "@/lib/api/route";
import { AppStoreJwsError, verifyAppStoreJws } from "@/lib/billing/stores/apple/jws";
import { AppleNotification, readApple } from "@/lib/billing/stores/apple/map";
import { appStoreConfig } from "@/lib/billing/stores/config";
import { PurchaseRefusedError } from "@/lib/billing/stores/errors";
import { BillingConfigError } from "@/lib/billing/providers/types";
import { safeLogError } from "@/lib/webhooks/record";

export const maxDuration = 30;

/**
 * App Store Server Notifications V2 (docs/runbooks/store-billing.md). Body `{ signedPayload }`, a JWS whose signed parts
 * are JWS too: each is verified against Apple's pinned root before any database statement. Not signed by Apple → 401;
 * signed, but about another app → 400 (nothing is written for either). The notification's UUID is the idempotency key.
 * 503 while store purchases are off.
 */
export const POST = route({ ...webhookEndpoints.appStore, rawBody: true }, async ({ rawBody, after, now }) => {
  let config;
  try {
    config = appStoreConfig(getRouteDeps().env);
  } catch (err) {
    if (!(err instanceof BillingConfigError)) throw err;
    safeLogError("[billing] App Store notification refused: unsafe configuration");
  }
  if (!config) throw new ApiError("not_configured");

  const { handleAppleNotification, isOurApp, openNotification } = await import("@/lib/billing/stores/notifications.server");
  let signed;
  try {
    let signedPayload: unknown;
    try {
      signedPayload = (JSON.parse(rawBody ?? "") as { signedPayload?: unknown } | null)?.signedPayload;
    } catch {
      throw new ApiError("invalid_json");
    }
    if (typeof signedPayload !== "string") throw new ApiError("validation_failed", { message: "Unsupported webhook payload." });
    const notification = readApple(AppleNotification, verifyAppStoreJws(signedPayload, now));
    if (!isOurApp(config, notification)) {
      safeLogError("[billing] App Store notification for another app refused");
      throw new ApiError("validation_failed", { message: "This notification is for another app." });
    }
    signed = openNotification(notification, now);
  } catch (err) {
    if (err instanceof AppStoreJwsError) throw new ApiError("unauthorized", { message: "Invalid webhook signature." });
    if (err instanceof PurchaseRefusedError) throw new ApiError("validation_failed", { message: "Unsupported webhook payload." });
    throw err;
  }
  const { notification: n, tx } = signed;
  const { runStoreWebhook } = await import("@/lib/billing/stores/webhook.server");
  return runStoreWebhook({
    store: "app_store",
    eventId: n.notificationUUID,
    type: n.subtype ? `${n.notificationType}.${n.subtype}` : n.notificationType,
    eventTime: new Date(n.signedDate),
    payload: {
      environment: n.data?.environment ?? null,
      status: n.data?.status ?? null,
      transactionId: tx?.transactionId ?? null,
      originalTransactionId: tx?.originalTransactionId ?? null,
      productId: tx?.productId ?? null,
    },
    now,
    after,
    handle: () => handleAppleNotification(config, signed, now),
  });
});

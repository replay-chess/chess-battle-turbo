import { webhookEndpoints } from "@repo/contracts/http/registry";
import { ApiError } from "@/lib/api/api-error";
import { route } from "@/lib/api/route";
import { syncClerkClaims } from "@/lib/auth/claims";
import { billingProvider, billingWebhooks } from "@/lib/billing/providers";
import { BillingConfigError, WebhookVerificationError, type BillingProvider, type VerifiedDelivery } from "@/lib/billing/providers/types";
import { countWebhookEvent, processWebhook, safeLogError, WebhookHandlerError, WebhookInFlightError } from "@/lib/webhooks/record";

// The provider wants a 2xx within 10 s: the pipeline's provider calls share an 8 s budget (webhook-apply.ts), so a
// delivery normally ends well inside this. An unfinished claim keeps the event's other deliveries out for the lease
// (just over maxDuration): a killed attempt is re-admitted by the provider's next retry (security review M1).
export const maxDuration = 15;
const CLAIM_LEASE_SEC = 30;

/**
 * A8 · the payment provider's webhook (provider-neutral; the adapter verifies and maps).
 *
 * 1. Verify on the RAW body before any database statement (lib/billing/providers/<adapter>: Standard Webhooks
 *    HMAC-SHA256, constant-time, ±300 s, two secrets during a rotation, ≤ 256 KiB): bad → 401, a payload version other
 *    than the pinned one → 400, no secret or an unsafe configuration → 503. Nothing is written for a refused delivery.
 * 2. Claim `webhook-id` in `webhook_events` (first statement); a finished duplicate → 200 `{ duplicate: true }`; an
 *    attempt still running inside its lease → 503 with Retry-After (the provider retries; only a finished row is a
 *    duplicate). The stored payload is the adapter's trimmed copy (no names, emails, addresses).
 * 3. Map + apply (lib/billing/webhook-apply.ts): compare-and-set writes ordered by the provider object's own time;
 *    money/access provider calls run once per object (effect claims; one still in flight → 503, retried). A failure
 *    marks the event `error` → 500, the provider retries, the claim re-admits the retry. Unknown event types are
 *    `ignored` with 200 (never a failure: ten failures in a row disable the endpoint at the provider).
 * 4. In after(): the Clerk claims sync when the row changed, the payment-failure emit and the backlog release
 *    (fanout.ts), the P10/P12 effects (webhook-p10.ts), `webhook_processed`.
 *
 * The secret is read per request, never at module load (`next build` imports this module without it).
 */
export const POST = route({ ...webhookEndpoints.billing, rawBody: true }, async ({ req, rawBody, after, now }) => {
  // fix-r27: `webhook.event{provider,type,outcome}`. A delivery refused before it is verified has no type and, until
  // the adapter is known, the provider `billing`; processWebhook counts every delivery that gets past verification.
  let hooks;
  try {
    hooks = billingWebhooks();
  } catch (err) {
    countWebhookEvent("billing", null, "refused");
    if (err instanceof BillingConfigError) {
      safeLogError("[billing] webhook refused: unsafe billing configuration");
      throw new ApiError("not_configured");
    }
    throw err;
  }
  if (!hooks) {
    countWebhookEvent("billing", null, "refused");
    safeLogError("[billing] webhook secret is not set; refusing the webhook");
    throw new ApiError("not_configured");
  }
  const providerId = hooks.info.id;

  let delivery: VerifiedDelivery;
  try {
    delivery = hooks.verifyWebhook(rawBody ?? "", req.headers, now);
  } catch (err) {
    countWebhookEvent(providerId, null, "refused");
    if (err instanceof WebhookVerificationError) {
      if (err.reason === "not_configured") throw new ApiError("not_configured");
      if (err.reason === "wrong_version" || err.reason === "bad_json") {
        safeLogError("[billing] webhook payload refused", undefined, { reason: err.reason });
        throw new ApiError("validation_failed", { message: "Unsupported webhook payload." });
      }
      throw new ApiError("unauthorized", { message: "Invalid webhook signature." });
    }
    throw err;
  }

  const event = hooks.mapEvent(delivery);
  try {
    const { duplicate } = await processWebhook({
      provider: providerId,
      eventId: delivery.deliveryId.slice(0, 100),
      type: delivery.type,
      eventTime: delivery.occurredAt,
      payload: hooks.trimPayload(delivery),
      receivedAt: now,
      leaseSec: CLAIM_LEASE_SEC,
      handle: async () => {
        const { handleBillingEvent, defaultWebhookApplyDeps } = await import("@/lib/billing/webhook-apply");
        // The API half (cancel, refund, reads) needs the access token; without it those effects fail (500 → retry).
        let api: BillingProvider | null = null;
        try {
          api = billingProvider();
        } catch {
          api = null;
        }
        // Per delivery: the provider-call budget (no read retry, short timeouts) and the ids an alert may carry.
        return handleBillingEvent(event, await defaultWebhookApplyDeps(api, providerId, { eventId: delivery.deliveryId.slice(0, 100) }));
      },
      after,
      userRefOf: (outcome) => outcome.userRef,
      onProcessed: async (outcome) => {
        if (outcome.userId && outcome.changed) await syncClerkClaims(outcome.userId);
        if (outcome.userId && outcome.userRef) {
          let releaseBacklog = false;
          if (outcome.paidAt) {
            const { defaultWebhookApplyDeps } = await import("@/lib/billing/webhook-apply");
            releaseBacklog = await (await defaultWebhookApplyDeps(null, providerId)).backlogPending(outcome.userId as bigint);
          }
          if (outcome.paymentFailed || releaseBacklog) {
            const { onPaymentEffects } = await import("@/lib/billing/fanout");
            await onPaymentEffects({
              userId: outcome.userId,
              userRef: outcome.userRef,
              paymentFailed: outcome.paymentFailed === true,
              releaseBacklog,
              withCause: true,
            });
          }
        }
        const { onP10WebhookEffects } = await import("@/lib/billing/webhook-p10");
        await onP10WebhookEffects(outcome, delivery.deliveryId);
      },
    });
    return { received: true as const, duplicate };
  } catch (err) {
    if (err instanceof WebhookInFlightError) throw new ApiError("unavailable", { retryAfterSec: err.retryAfterSec });
    if (err instanceof WebhookHandlerError) {
      // A provider failure: its kind, HTTP status and error name (never a body) say what to fix or wait out.
      const o = err.original as { name?: string; kind?: string; status?: number | null; code?: string | null };
      const provider: Record<string, string> =
        o?.name === "BillingProviderError" ? { kind: String(o.kind), status: String(o.status ?? ""), code: String(o.code ?? "") } : {};
      safeLogError("[billing] webhook handler failed", err.original, { type: delivery.type, ...provider });
      throw new ApiError("internal");
    }
    throw err;
  }
});

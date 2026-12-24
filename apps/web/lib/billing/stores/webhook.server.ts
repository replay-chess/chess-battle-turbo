// The part the two store webhook routes share: claim the notification id, run the handler, answer. Same rules as the
// web provider's (app/api/webhook/billing/route.ts): a finished duplicate is a 200, one still running a retryable 503, a
// failure a 500 that makes the store deliver again.
import "server-only";
import { ApiError } from "@/lib/api/api-error";
import { getRouteDeps } from "@/lib/api/context";
import { processWebhook, safeLogError, WebhookHandlerError, WebhookInFlightError } from "@/lib/webhooks/record";
import type { StoreId } from "./ids";
import type { StoreWebhookOutcome } from "./notifications.server";
import { followUp } from "./project.server";

/** The routes' maxDuration, and the lease that keeps a second delivery out while the first still runs. */
export const STORE_WEBHOOK_LEASE_SEC = 45;

export async function runStoreWebhook(o: {
  store: StoreId;
  eventId: string;
  type: string;
  eventTime: Date | null;
  /** Ids and states only: never a signed payload or a purchase token. */
  payload: Record<string, unknown>;
  now: Date;
  after: (task: () => unknown) => void;
  handle: () => Promise<StoreWebhookOutcome>;
}): Promise<{ received: true; duplicate: boolean }> {
  try {
    const { duplicate } = await processWebhook({
      provider: o.store,
      eventId: o.eventId.slice(0, 100),
      type: o.type.toLowerCase().slice(0, 64),
      eventTime: o.eventTime,
      payload: o.payload,
      receivedAt: o.now,
      leaseSec: STORE_WEBHOOK_LEASE_SEC,
      handle: o.handle,
      after: o.after,
      userRefOf: (outcome) => outcome.userRef,
      onProcessed: (outcome) => {
        const { syncClaims } = getRouteDeps();
        for (const p of outcome.projections ?? []) followUp(p, { now: o.now, after: o.after, syncClaims });
      },
    });
    return { received: true, duplicate };
  } catch (err) {
    if (err instanceof WebhookInFlightError) throw new ApiError("unavailable", { retryAfterSec: err.retryAfterSec });
    if (err instanceof WebhookHandlerError) {
      const original = err.original as { kind?: string; status?: number | null } | null;
      safeLogError("[billing] store notification failed", err.original, { store: o.store, type: o.type, kind: String(original?.kind ?? ""), status: String(original?.status ?? "") });
      throw new ApiError("internal");
    }
    throw err;
  }
}

import { NextRequest } from "next/server";
import { webhookEndpoints } from "@repo/contracts/http/registry";
import { ApiError } from "@/lib/api/api-error";
import { route } from "@/lib/api/route";
import { recordAccountCreated, signupSourceOf } from "@/lib/auth/account-created";
import { audit } from "@/lib/audit";
import { NEW_USER_CLAIMS, syncClerkClaims } from "@/lib/auth/claims";
import { clerkEventTime, type ClerkEvent, type ClerkOutcome } from "@/lib/webhooks/clerk-events";
import { countWebhookEvent, processWebhook, safeLogError, WebhookHandlerError, WebhookInFlightError } from "@/lib/webhooks/record";
import { importSentry } from "@/lib/sentry/import";

// P10: 30 s (was 15): `user.deleted` runs the account deletion transaction (plan §7.1 ME-15 maxDuration 30).
export const maxDuration = 30;
/** An unfinished claim keeps other deliveries of the event out this long: just over maxDuration (security review M1). */
const CLAIM_LEASE_SEC = 45;

/** New users get the default claims directly (no read of Clerk first); a failure is only a warning. */
async function writeNewUserClaims(outcome: ClerkOutcome): Promise<void> {
  if (!outcome.clerkUserId) return;
  try {
    const { clerkClient } = await import("@clerk/nextjs/server");
    await (await clerkClient()).users.updateUserMetadata(outcome.clerkUserId, { publicMetadata: { ...NEW_USER_CLAIMS } });
  } catch (err) {
    const Sentry = await importSentry();
    const status = err && typeof err === "object" && "status" in err ? String((err as { status: unknown }).status) : "none";
    Sentry.captureMessage("claims_sync_failed", { level: "warning", tags: { user: String(outcome.userId ?? ""), status } });
  }
}

/**
 * A7 · Clerk webhook (plan phase-01 §7.7): `user.created`, `user.updated`, `user.deleted`.
 *
 * Svix signature verified on the raw body with `verifyWebhook` (`CLERK_WEBHOOK_SIGNING_SECRET`); bad →
 * 401. `svix-id` is claimed in `webhook_events` with payload NULL (Clerk payloads hold PII and are
 * never stored); a duplicate → 200 `{ duplicate: true }`; an attempt still running inside its lease → 503 (retried).
 * Claims are written in after().
 *
 * Phase 11 (plan §7.7, S12): when this delivery's insert created the row, after() also copies the allowlisted
 * `unsafe_metadata.signupSource` (≤ 200 chars) into `User.signupSource` and sends `account_created`
 * (lib/auth/account-created.ts); provisionUser() does the same when the first request wins, so it happens once.
 */
export const POST = route({ ...webhookEndpoints.clerk, rawBody: true }, async ({ req, rawBody, after, now }) => {
  const signingSecret = process.env.CLERK_WEBHOOK_SIGNING_SECRET?.trim();
  // fix-r27: `webhook.event{provider,type,outcome}`: a refused delivery here (no type: the body is unverified);
  // processWebhook counts every verified one.
  if (!signingSecret) {
    countWebhookEvent("clerk", null, "refused");
    safeLogError("[Clerk] CLERK_WEBHOOK_SIGNING_SECRET is not set; refusing the webhook");
    throw new ApiError("not_configured");
  }

  const body = rawBody ?? "";
  let event: ClerkEvent;
  try {
    // Lazy: @clerk/nextjs is CommonJS, and the contract tests import every route module under plain Node ESM.
    const clerkWebhooks = await import("@clerk/nextjs/webhooks");
    const verifyWebhook =
      clerkWebhooks.verifyWebhook ?? (clerkWebhooks as unknown as { default: typeof clerkWebhooks }).default.verifyWebhook;
    // route() already read the body (bounded); verifyWebhook reads it from a fresh Request.
    event = await verifyWebhook(new NextRequest(req.url, { method: "POST", headers: req.headers, body }), { signingSecret });
  } catch {
    countWebhookEvent("clerk", null, "refused");
    throw new ApiError("unauthorized", { message: "Invalid webhook signature." });
  }

  const eventId = req.headers.get("svix-id")!.trim();
  try {
    const { duplicate } = await processWebhook({
      provider: "clerk",
      eventId,
      type: event.type,
      eventTime: clerkEventTime(body, req.headers.get("svix-timestamp")),
      payload: null,
      receivedAt: now,
      leaseSec: CLAIM_LEASE_SEC,
      // P10 (phase-10 plan §7.5): username on create, email sync on update, hard delete on delete, each behind
      // `account-v3` for that member; with the flag off this is exactly P1's handleClerkEvent.
      handle: async () => (await import("@/lib/account/clerk-webhook.server")).handleClerkEventV3(event, { now, eventId, after }),
      after,
      userRefOf: (outcome) => outcome.userRef,
      onProcessed: (outcome) => {
        if (outcome.claims === "new") {
          const created =
            outcome.userId != null && outcome.userRef
              ? recordAccountCreated({ userId: outcome.userId, userRef: outcome.userRef, user: event.data })
              : undefined;
          // P12 (phase-12 plan §10.3): the admin feed's "New sign-up from {signupSource}" line (never an email).
          const audited = outcome.userId != null ? audit(null, { category: "ACCOUNT", action: "account.created", actorKind: "WEBHOOK", actorUserId: outcome.userId as bigint, targetType: "user", targetId: outcome.userRef ?? null, meta: { signupSource: signupSourceOf(event.data) }, at: now }).catch(() => undefined) : undefined;
          return Promise.all([writeNewUserClaims(outcome), created, audited]);
        }
        if (outcome.claims === "sync" && outcome.userId) return syncClerkClaims(outcome.userId);
        return undefined;
      },
    });
    return { received: true as const, duplicate };
  } catch (err) {
    // Another attempt is still running this event: a retryable answer (Svix retries), never `duplicate`.
    if (err instanceof WebhookInFlightError) throw new ApiError("unavailable", { retryAfterSec: err.retryAfterSec });
    if (err instanceof WebhookHandlerError) {
      safeLogError("[Clerk] webhook handler failed", err.original, { type: event.type });
      throw new ApiError("internal");
    }
    throw err;
  }
});

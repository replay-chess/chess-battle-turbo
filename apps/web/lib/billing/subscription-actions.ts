// The legacy membership handlers' shared steps (account-v3 off: MembershipSection / MembershipModal). Same rules as the
// P10 actions (membership-actions.server.ts) over the provider-neutral billing interface; the bodies keep the legacy
// `{ error, code? }` shape. A provider's own message never reaches the member.
import "server-only";
import { NextResponse } from "next/server";
import { STORE_IN_SENTENCE } from "@repo/contracts/http/billing.plain";
import { prisma } from "@/lib/prisma";
import { logger } from "@/lib/logger";
import {
  ENTITLEMENT_SELECT,
  applySubscriptionSnapshot,
  summarizeUserEntitlement,
  type EntitlementSummary,
} from "./entitlement";
import { LIFETIME_INTERVAL } from "./entitlement-rules";
import { linkBillingCustomer, meteredBillingProvider } from "./membership-actions.server";
import { budgetedBillingProvider } from "./provider-budget";
import { resolvePlanFromProductId } from "./plans";
import { BillingNotConfiguredError, getProductCatalog } from "./products";
import { BillingConfigError, BillingProviderError, type BillingProvider, type SubscriptionSnapshot } from "./providers/types";
import { storeOf } from "./stores/ids";
import type { CurrentPlanKey } from "./subscription-action-rules";

export type { SubscriptionSnapshot };

/** A failure the route should turn into a JSON response. */
export interface ActionError {
  status: number;
  message: string;
  code?: string;
}

export interface OwnedSubscription {
  user: {
    id: bigint;
    billingCustomerId: string | null;
  };
  /** Fresh from the provider. */
  subscription: SubscriptionSnapshot;
  /** Plan the subscription's product maps to, or null for an unknown product. */
  planKey: CurrentPlanKey;
  /** The provider the subscription was read from (the route's next call uses the same one). */
  api: BillingProvider;
}

export type OwnedSubscriptionResult =
  | { ok: true; owned: OwnedSubscription }
  | { ok: false; error: ActionError };

/** Client-facing view of a pending plan change. */
export interface ScheduledChangeSummary {
  productId: string;
  planKey: CurrentPlanKey;
  effectiveAt: string;
}

export function summarizeScheduledChange(
  change: SubscriptionSnapshot["scheduledChange"],
): ScheduledChangeSummary | null {
  if (!change) return null;
  return {
    productId: change.productId,
    planKey: resolvePlanFromProductId(change.productId, getProductCatalog())?.planKey ?? null,
    effectiveAt: change.effectiveAt.toISOString(),
  };
}

const NOT_CONFIGURED: ActionError = { status: 503, message: "Billing is not available right now." };

/** The provider, or the 503 the legacy handlers answer without one. Members' calls: budgeted (security review M4). */
export function legacyBillingProvider(): { ok: true; api: BillingProvider } | { ok: false; error: ActionError } {
  try {
    const api = meteredBillingProvider();
    return api ? { ok: true, api: budgetedBillingProvider(api) } : { ok: false, error: NOT_CONFIGURED };
  } catch (err) {
    if (err instanceof BillingConfigError) {
      logger.error(`[billing] ${err.message}`);
      return { ok: false, error: NOT_CONFIGURED };
    }
    throw err;
  }
}

/**
 * Loads the signed-in user's subscription from the provider and proves it belongs to them: the subscription's customer
 * must be the provider customer linked to the user row. A row without a customer yet links it when the provider names
 * our reference for that customer (never by email). Without that check a user could act on any subscription id that
 * happened to be stored against their account.
 */
export async function getOwnedSubscription(clerkUserId: string): Promise<OwnedSubscriptionResult> {
  const user = await prisma.user.findUnique({
    where: { googleId: clerkUserId },
    select: { id: true, referenceId: true, billingCustomerId: true, ...ENTITLEMENT_SELECT },
  });
  if (!user) {
    return { ok: false, error: { status: 404, message: "User not found" } };
  }
  const store = storeOf(user.subscriptionId);
  if (store) {
    return { ok: false, error: { status: 409, code: "managed_by_store", message: `Your membership is billed by ${STORE_IN_SENTENCE[store]}. Manage it there.` } };
  }
  if (user.planInterval === LIFETIME_INTERVAL) {
    return { ok: false, error: { status: 409, code: "lifetime_member", message: "A lifetime membership has no renewals to change." } };
  }
  if (!user.subscriptionId) {
    return {
      ok: false,
      error: {
        status: 404,
        code: "no_subscription",
        message: "You do not have a subscription yet.",
      },
    };
  }
  const provider = legacyBillingProvider();
  if (!provider.ok) return provider;
  const { api } = provider;

  let subscription: SubscriptionSnapshot;
  try {
    subscription = await api.retrieveSubscription(user.subscriptionId);
  } catch (err) {
    return { ok: false, error: describeProviderError(err, "load your subscription") };
  }

  let customerId = user.billingCustomerId;
  if (!customerId && subscription.customerRef === user.referenceId && subscription.customerId) {
    if (await linkBillingCustomer(prisma, user.id, subscription.customerId, api.info.id)) customerId = subscription.customerId;
  }

  if (!customerId || subscription.customerId !== customerId) {
    logger.warn(`[billing] Subscription ${subscription.subscriptionId} does not belong to user ${user.id}`);
    return {
      ok: false,
      error: {
        status: 403,
        message: "This subscription is not linked to your account.",
      },
    };
  }

  return {
    ok: true,
    owned: {
      user: { id: user.id, billingCustomerId: customerId },
      subscription,
      planKey: resolvePlanFromProductId(subscription.productId, getProductCatalog())?.planKey ?? null,
      api,
    },
  };
}

/**
 * Re-reads the subscription after a mutation and persists it on the user row,
 * so the client can update its store from the response without waiting for
 * the webhook.
 */
export async function refreshEntitlement(owned: OwnedSubscription): Promise<{
  entitlement: EntitlementSummary;
  subscription: SubscriptionSnapshot;
}> {
  const subscription = await owned.api.retrieveSubscription(owned.subscription.subscriptionId);
  const outcome = await applySubscriptionSnapshot(subscription, {
    source: "api",
    userId: owned.user.id,
  });
  const entitlement =
    ("entitlement" in outcome ? outcome.entitlement : null) ??
    summarizeUserEntitlement(
      await prisma.user.findUniqueOrThrow({
        where: { id: owned.user.id },
        select: ENTITLEMENT_SELECT,
      }),
    );
  return { entitlement, subscription };
}

/**
 * Completes a mutation route: refreshes the entitlement and builds the JSON
 * body. If the refresh itself fails the change has still been made, so the
 * client is told to refetch (`refresh_failed`) rather than retry the mutation.
 */
export async function respondAfterMutation(
  owned: OwnedSubscription,
  message: string,
  extra: (refreshed: { subscription: SubscriptionSnapshot }) => Record<string, unknown> = () => ({}),
): Promise<NextResponse> {
  try {
    const refreshed = await refreshEntitlement(owned);
    return NextResponse.json({
      entitlement: refreshed.entitlement,
      message,
      ...extra(refreshed),
    });
  } catch (err) {
    logger.error(
      `[billing] Change applied to ${owned.subscription.subscriptionId} but refresh failed`,
      err,
    );
    return NextResponse.json(
      {
        error: "Your change was saved but we could not refresh it yet. Reload to see the update.",
        code: "refresh_failed",
      },
      { status: 502 },
    );
  }
}

/**
 * Turns a provider failure into a status + message for the legacy body. The provider's 4xx answer to a request is a
 * 409 the member can act on (for a plan change: the charge was declined); nothing found is a 404; everything else
 * (timeouts, outages, our credentials refused) is a 502. Logs carry the provider's error name, never its message.
 */
export function describeProviderError(err: unknown, action: string, declined = false): ActionError {
  if (err instanceof BillingNotConfiguredError || err instanceof BillingConfigError) {
    logger.error(`[billing] ${err.message}`);
    return { status: 503, message: "This plan is not available right now." };
  }
  if (err instanceof BillingProviderError) {
    if (err.kind === "not_found") {
      logger.warn(`[billing] provider has nothing to ${action}`);
      return { status: 404, message: "We could not find that at our billing provider." };
    }
    if (err.kind === "rejected") {
      logger.warn(`[billing] provider rejected ${action}: ${err.status ?? "?"} ${err.code ?? ""}`.trim());
      return declined
        ? { status: 409, code: "payment_declined", message: "The payment was declined. Nothing changed." }
        : { status: 409, message: `Our billing provider could not ${action}. Nothing changed.` };
    }
    logger.error(`[billing] provider failed to ${action}: ${err.kind} ${err.status ?? ""}`.trim());
    return { status: 502, message: `Our billing provider could not ${action}. Please try again.` };
  }
  logger.error(`[billing] Unexpected error trying to ${action}`, err);
  return { status: 502, message: `We could not ${action}. Please try again.` };
}

export function errorResponse(error: ActionError): NextResponse {
  return NextResponse.json(
    { error: error.message, ...(error.code ? { code: error.code } : {}) },
    { status: error.status },
  );
}

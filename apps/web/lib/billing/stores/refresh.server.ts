// `POST /api/billing/refresh` for a membership a store bills (the web provider knows nothing about it): claims and re-reads
// the member's store purchases, and answers from the row. When the store membership is over, the member's own customer
// at the web provider is read too (they may have started a web membership since).
import "server-only";
import type { BillingRefreshDataV10 } from "@repo/contracts/http/billing";
import { entitlementOf, isPaywallEnabled } from "@/lib/auth/membership";
import { toLegacySubscription } from "@/lib/auth/viewer-dto";
import { logger } from "@/lib/logger";
import { prisma } from "@/lib/prisma";
import { summarizeUserEntitlement } from "../entitlement";
import { actionDeps, membershipFromDb, readBillingRow, refreshFromProvider } from "../membership-actions.server";
import type { IapContext } from "./iap.server";
import { storeOf } from "./ids";
import { refreshMember } from "./reconcile.server";

/** null: the web provider (or nobody) holds the membership; the caller goes on as always. */
export async function refreshStoreMembership(ctx: IapContext): Promise<BillingRefreshDataV10 | null> {
  const { viewer, now, env } = ctx;
  const db = prisma as unknown as Parameters<typeof readBillingRow>[0];
  let { refreshed } = await refreshMember({ userId: viewer.id, userRef: viewer.ref }, ctx);
  let row = await readBillingRow(db, viewer.id);
  if (!storeOf(row.subscriptionId)) return null;
  if (!summarizeUserEntitlement(row, now).entitled && row.billingCustomerId) {
    try {
      // The viewer as loaded still names a store's id (or an older web one): the provider is asked by customer.
      await refreshFromProvider({ ...viewer, billing: { ...viewer.billing, subscriptionId: null, billingCustomerId: row.billingCustomerId } }, await actionDeps(now));
      row = await readBillingRow(db, viewer.id);
    } catch (err) {
      refreshed = false;
      logger.warn("[billing] refresh: the web provider did not answer for a store member", { error: err instanceof Error ? err.name : "unknown" });
    }
  }
  const summary = summarizeUserEntitlement(row, now);
  const paywall = isPaywallEnabled();
  return {
    entitlement: entitlementOf(summary, { role: row.role, billingCustomerId: row.billingCustomerId, now, paywallEnabled: paywall }),
    refreshed,
    legacy: toLegacySubscription(summary, { customerId: row.billingCustomerId, productId: row.subscriptionProductId, paywall }),
    membership: await membershipFromDb({ db, now, env }, viewer.id),
  };
}

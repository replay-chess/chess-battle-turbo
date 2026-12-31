// POST /api/billing/refresh (plan A19, CA AP-31): the one place a viewer-triggered request reads the payment provider.
//
//   1. a row without a provider customer links the customer whose external id is the member's referenceId (our
//      checkout set it; never looked up by email);
//   2. list the customer's subscriptions, pick the primary one (pickPrimarySubscription) — a lifetime row reads its
//      order instead (subscriptionId = the order id);
//   3. apply it with the compare-and-set (applySubscriptionSnapshot / applyLifetimeOrder, plan §8.11, 1B·F4b);
//   4. return the resulting summary. Provider unreachable or a lost compare-and-set → the stored summary,
//      `refreshed: false`.
//
// Statements: the link (rare) + the apply's read + its compare-and-set ≤ 3, plus route()'s viewer read ≤ 4.
// The provider and the apply are injected so the logic is unit-tested without a provider or Postgres (refresh.test.ts);
// entitlement.ts (server-only) and the provider load lazily so route modules stay importable by the contract tests.
import type { EntitlementSummary, SubscriptionSnapshot } from "./entitlement-rules";
import { LIFETIME_INTERVAL, pickPrimarySubscription } from "./entitlement-rules";
import type { ApplyOptions, ApplyOutcome } from "./entitlement";
import type { BillingProvider, OrderSnapshot } from "./providers/types";

/** What a refresh reads from the provider (the billing interface's calls). */
export type RefreshProvider = Pick<BillingProvider, "findCustomerByRef" | "listSubscriptions" | "retrieveOrder"> & {
  info?: Pick<BillingProvider["info"], "id">;
};

/** Per-call limit: the activation poll calls this every 2 s, so a read never waits long. */
export const REFRESH_TIMEOUT_MS = 5_000;

export type RefreshInput = {
  userId: bigint;
  /** users."referenceId": the provider customer's external id. */
  userRef: string;
  billingCustomerId: string | null;
  subscriptionId: string | null;
  subscriptionProductId: string | null;
  /** users."planInterval" (`lifetime` → the order is read, not a subscription). */
  planInterval: string | null;
  /** The stored state (the viewer's summary), returned whenever the provider can't be read. */
  stored: EntitlementSummary;
};

export type RefreshDeps = {
  provider: RefreshProvider;
  /** Sets users.billingCustomerId when still NULL; false when another row already holds the id. */
  linkCustomer(userId: bigint, customerId: string): Promise<boolean>;
  apply(snapshot: SubscriptionSnapshot, options: ApplyOptions): Promise<ApplyOutcome>;
  applyLifetime(order: OrderSnapshot, options: ApplyOptions): Promise<ApplyOutcome>;
  warn(message: string, context: Record<string, string>): void;
  now: Date;
};

export type RefreshResult = {
  summary: EntitlementSummary;
  /** The customer id after the refresh (linked now, or already stored). */
  customerId: string | null;
  /** The product of the subscription the summary describes (for the legacy body). */
  productId: string | null;
  /** False when the provider was unreachable or the compare-and-set gave up: `summary` is the stored state. */
  refreshed: boolean;
  /** True when the users row was written (the caller syncs the Clerk claims). */
  changed: boolean;
  /**
   * The primary subscription's scheduled plan change from this provider read (null: none). Undefined when the
   * provider was not read, so the caller can tell "none" from "unknown".
   */
  scheduledChange?: { productId: string; effectiveAt: string } | null;
};

function scheduledChangeOf(primary: SubscriptionSnapshot | null): RefreshResult["scheduledChange"] {
  const change = primary?.scheduledChange;
  if (!change) return null;
  return { productId: change.productId, effectiveAt: change.effectiveAt.toISOString() };
}

function errorName(err: unknown): string {
  return err instanceof Error ? err.name : typeof err;
}

export async function refreshMembership(input: RefreshInput, deps: RefreshDeps): Promise<RefreshResult> {
  const stored: RefreshResult = {
    summary: input.stored,
    customerId: input.billingCustomerId,
    productId: input.subscriptionProductId,
    refreshed: false,
    changed: false,
  };
  const options: ApplyOptions = { source: "api", userId: input.userId, now: deps.now };
  const call = { timeoutMs: REFRESH_TIMEOUT_MS };

  let customerId = input.billingCustomerId;
  let changed = false;
  try {
    // A lifetime purchase: its order is the truth (a refund the webhooks missed revokes it here).
    if (input.planInterval === LIFETIME_INTERVAL && input.subscriptionId) {
      const outcome = await deps.applyLifetime(await deps.provider.retrieveOrder(input.subscriptionId, call), options);
      if (outcome.status === "applied" || outcome.status === "stale") {
        return { summary: outcome.entitlement, customerId, productId: input.subscriptionProductId, refreshed: true, changed: outcome.changed, scheduledChange: null };
      }
      deps.warn("[billing] refresh: lifetime order not applied", { user: String(input.userId), status: outcome.status });
      return { ...stored, customerId };
    }
    if (!customerId) {
      const found = await deps.provider.findCustomerByRef(input.userRef, call);
      if (found) {
        if (await deps.linkCustomer(input.userId, found)) {
          customerId = found;
          changed = true;
        } else {
          deps.warn("[billing] refresh: customer id already linked to another user", { user: String(input.userId) });
        }
      }
    }
    if (!customerId) return { ...stored, refreshed: true, changed };

    const primary = pickPrimarySubscription(await deps.provider.listSubscriptions(customerId, call), deps.now);
    if (!primary) return { ...stored, customerId, refreshed: true, changed, scheduledChange: null };

    const outcome = await deps.apply(primary, options);
    // A duplicate (FIX-2: a second entitled subscription next to the one the row holds) is never applied: the stored
    // row stays the truth, as for a stale snapshot; the duplicate's own webhook cancels it at the provider. A lifetime
    // member's row (`superseded`) likewise keeps its own state.
    if (outcome.status === "applied" || outcome.status === "stale" || outcome.status === "duplicate" || outcome.status === "superseded") {
      return {
        summary: outcome.entitlement,
        customerId,
        // A stale snapshot lost to a newer webhook: the stored row (and its product) is the truth.
        productId: outcome.status === "applied" ? primary.productId : input.subscriptionProductId,
        refreshed: true,
        changed: changed || outcome.changed,
        scheduledChange: outcome.status === "applied" || outcome.status === "stale" ? scheduledChangeOf(primary) : null,
      };
    }
    deps.warn("[billing] refresh: snapshot not applied", { user: String(input.userId), status: outcome.status });
    return { ...stored, customerId, changed };
  } catch (err) {
    deps.warn("[billing] refresh: provider unreachable, using the stored entitlement", {
      user: String(input.userId),
      error: errorName(err),
    });
    return { ...stored, customerId, changed };
  }
}

/** Production dependencies (the provider-neutral customer link, the compare-and-set, logger). */
export async function defaultRefreshDeps(provider: RefreshProvider, now: Date): Promise<RefreshDeps> {
  const [{ prisma }, { logger }, { BILLING_PROVIDER_INFO }] = await Promise.all([
    import("@/lib/prisma"),
    import("@/lib/logger"),
    import("./providers/info"),
  ]);
  const providerId = provider.info?.id ?? BILLING_PROVIDER_INFO.id;
  return {
    provider,
    now,
    async linkCustomer(userId, customerId) {
      try {
        const res = await prisma.user.updateMany({
          where: { id: userId, billingCustomerId: null },
          data: { billingCustomerId: customerId, billingProvider: providerId },
        });
        return res.count === 1;
      } catch (err) {
        if ((err as { code?: unknown })?.code === "P2002") return false;
        throw err;
      }
    },
    // entitlement.ts is server-only: loaded only when there is something to apply.
    apply: async (snapshot, options) => (await import("./entitlement")).applySubscriptionSnapshot(snapshot, options),
    applyLifetime: async (order, options) => (await import("./entitlement")).applyLifetimeOrder(order, options),
    warn(message, context) {
      try {
        logger.warn(message, context);
      } catch {
        // Logging never fails a refresh.
      }
    },
  };
}

// ── P10 BIL-15 (phase-10 plan §7.1, §7.3) ────────────────────────────────────────────────────────────────────────────
// With `account-v3` on, `POST /api/billing/refresh` reads through the billing interface (lib/billing/providers, so test
// builds reach the e2e fake): the member's one subscription (or lifetime order; without one, the customer's primary)
// is retrieved and applied with the compare-and-set ordered by the provider object's own time; the answer is P4's
// body plus the re-derived `membership`. A provider failure → 502 `upstream_unavailable {kind:"refresh"}` carrying the
// stored view. Server-only modules load lazily (this file stays importable by the unit tests).
export async function refreshMembershipV10(
  viewer: import("@/lib/auth/viewer").Viewer,
  now: Date,
): Promise<import("@repo/contracts/http/billing").BillingRefreshDataV10> {
  const [actions, { entitlementOf, isPaywallEnabled }, { toLegacySubscription }, { summarizeUserEntitlement }] = await Promise.all([
    import("./membership-actions.server"),
    import("@/lib/auth/membership"),
    import("@/lib/auth/viewer-dto"),
    import("./entitlement"),
  ]);
  const deps = await actions.actionDeps(now);
  const out = await actions.refreshFromProvider(viewer, deps);
  const row = await actions.readBillingRow(deps.db, viewer.id);
  const summary = summarizeUserEntitlement(row, now);
  const paywall = isPaywallEnabled();
  return {
    entitlement: entitlementOf(summary, { role: row.role, billingCustomerId: row.billingCustomerId, now, paywallEnabled: paywall }),
    refreshed: out.refreshed,
    legacy: toLegacySubscription(summary, { customerId: row.billingCustomerId, productId: row.subscriptionProductId, paywall }),
    membership: out.membership,
  };
}

// POST /api/billing/refresh (plan §7.4 A19, CA AP-31): re-reads the viewer's membership from the payment provider and
// applies it with the compare-and-set (lib/billing/refresh.ts). The only request path that reads the provider for the
// viewer: GET /api/subscription and GET /api/me are DB-only. Rate limit `billing-refresh` 10 / 60 s per user fits the
// activation poll (1 + 6 calls in about 12 s). Provider unreachable → the stored state with `refreshed: false`; billing
// not configured → 503 not_configured. When the users row changed, the Clerk claims are synced after the response. The
// response also carries the primary subscription's scheduled plan change (MembershipSection), from the same read.
import { billingEndpoints } from "@repo/contracts/http/registry";
import { captureServerEvent } from "@/lib/analytics/server-capture";
import { route } from "@/lib/api/route";
import { entitlementOf, isPaywallEnabled } from "@/lib/auth/membership";
import { toLegacySubscription } from "@/lib/auth/viewer-dto";
import { defaultRefreshDeps, refreshMembership } from "@/lib/billing/refresh";

export const dynamic = "force-dynamic";
export const maxDuration = 30; // phase-10 plan §7.1 BIL-15

/**
 * fix-r28: `billing_refreshed.result` of a viewer-triggered provider read: the provider did not answer
 * (`upstream_down`), or it did and the stored membership changed or not. Sent after the response; no amounts.
 */
function refreshResult(refreshed: boolean, changed: boolean): "changed" | "unchanged" | "upstream_down" {
  if (!refreshed) return "upstream_down";
  return changed ? "changed" : "unchanged";
}

/** What "the membership changed" means for the event (the account-v3 path reports no `changed` of its own). */
function entitlementKey(e: { entitled: boolean; status: string | null; planKey: string | null; currentPeriodEnd: string | null; cancelAtPeriodEnd: boolean }): string {
  return [e.entitled, e.status, e.planKey, e.currentPeriodEnd, e.cancelAtPeriodEnd].join("|");
}

export const POST = route(billingEndpoints.refresh, async (ctx) => {
  // auth "user": route() answered 401 already when there is no viewer.
  const viewer = ctx.viewer!;
  // P10 BIL-15 (phase-10 plan §7.1, §7.3): with `account-v3` on, the one subscription is read through the provider seam
  // and applied with its own time as the event time; the answer also carries the re-derived `membership`.
  // The flag read goes straight to lib/flags (no server-only service module on this P1 route's import path).
  const { getFlags } = await import("@/lib/flags");
  if ((await getFlags(viewer))["account-v3"]) {
    const { refreshMembershipV10 } = await import("@/lib/billing/refresh");
    const data = await refreshMembershipV10(viewer, ctx.now);
    const changed = entitlementKey(data.entitlement) !== entitlementKey(viewer.entitlement);
    ctx.after(() => captureServerEvent("billing_refreshed", { result: refreshResult(data.refreshed, changed), source: "membership" }, viewer.ref));
    return data;
  }
  // 503 not_configured without a provider here (membership-actions.server.ts is server-only: loaded on call).
  const { requireBillingApi } = await import("@/lib/billing/membership-actions.server");
  const provider = await requireBillingApi();

  const result = await refreshMembership(
    {
      userId: viewer.id,
      userRef: viewer.ref,
      billingCustomerId: viewer.billing.billingCustomerId,
      subscriptionId: viewer.billing.subscriptionId,
      subscriptionProductId: viewer.billing.subscriptionProductId,
      planInterval: viewer.billing.row?.planInterval ?? null,
      stored: viewer.billing.summary,
    },
    await defaultRefreshDeps(provider, ctx.now),
  );
  // fix-r28: `billing_refreshed` had a schema and no call site.
  ctx.after(() => captureServerEvent("billing_refreshed", { result: refreshResult(result.refreshed, result.changed), source: "membership" }, viewer.ref));
  if (result.changed) {
    ctx.after(async () => {
      const { syncClerkClaims } = await import("@/lib/auth/claims");
      await syncClerkClaims(viewer.id);
    });
  }

  // The scheduled plan change rides on the same provider read (P1-18: no GET reads the provider). products.ts is server-only,
  // so it loads lazily like the provider, keeping this module importable by the contract tests.
  let scheduledChange: { productId: string; planKey: string | null; effectiveAt: string } | null | undefined;
  if (result.scheduledChange) {
    const [{ getProductCatalog }, { resolvePlanFromProductId }] = await Promise.all([
      import("@/lib/billing/products"),
      import("@/lib/billing/plans"),
    ]);
    const planKey = resolvePlanFromProductId(result.scheduledChange.productId, getProductCatalog())?.planKey ?? null;
    scheduledChange = { ...result.scheduledChange, planKey };
  } else {
    scheduledChange = result.scheduledChange;
  }

  const paywall = isPaywallEnabled();
  return {
    entitlement: entitlementOf(result.summary, {
      role: viewer.role === "admin" ? "ADMIN" : "USER",
      billingCustomerId: result.customerId,
      now: ctx.now,
      paywallEnabled: paywall,
    }),
    refreshed: result.refreshed,
    ...(scheduledChange === undefined ? {} : { scheduledChange }),
    legacy: toLegacySubscription(result.summary, { customerId: result.customerId, productId: result.productId, paywall }),
  };
});

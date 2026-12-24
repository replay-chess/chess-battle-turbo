// POST /api/billing/refresh (plan §7.4 A19, CA AP-31): re-reads the viewer's membership from the payment provider and
// applies it with the compare-and-set (lib/billing/refresh.ts). The only request path that reads the provider for the
// viewer: GET /api/subscription and GET /api/me are DB-only. Rate limit `billing-refresh` 10 / 60 s per user fits the
// activation poll (1 + 6 calls in about 12 s). Provider unreachable → the stored state with `refreshed: false`; billing
// not configured → 503 not_configured. When the users row changed, the Clerk claims are synced after the response. The
// response also carries the primary subscription's scheduled plan change (MembershipSection), from the same read.
import { billingEndpoints } from "@repo/contracts/http/registry";
import { getRouteDeps } from "@/lib/api/context";
import { route } from "@/lib/api/route";
import { entitlementOf, isPaywallEnabled } from "@/lib/auth/membership";
import { toLegacySubscription } from "@/lib/auth/viewer-dto";
import { defaultRefreshDeps, refreshMembership } from "@/lib/billing/refresh";
import { storePurchasesOn } from "@/lib/billing/stores/config";
import { storeOf } from "@/lib/billing/stores/ids";

export const dynamic = "force-dynamic";
export const maxDuration = 30; // phase-10 plan §7.1 BIL-15

export const POST = route(billingEndpoints.refresh, async (ctx) => {
  // auth "user": route() answered 401 already when there is no viewer.
  const viewer = ctx.viewer!;
  // Native store purchases (docs/runbooks/store-billing.md): while they are on, or for a row a store bills, the stores are
  // asked first. An answer means a store holds the membership; null leaves everything below as it is.
  const { env, syncClaims } = getRouteDeps();
  if (storePurchasesOn(env) || storeOf(viewer.billing.subscriptionId)) {
    const { refreshStoreMembership } = await import("@/lib/billing/stores/refresh.server");
    const answer = await refreshStoreMembership({ viewer, now: ctx.now, after: ctx.after, syncClaims, env });
    if (answer) return answer;
  }
  // P10 BIL-15 (phase-10 plan §7.1, §7.3): with `account-v3` on, the one subscription is read through the provider seam
  // and applied with its own time as the event time; the answer also carries the re-derived `membership`.
  // The flag read goes straight to lib/flags (no server-only service module on this P1 route's import path).
  const { getFlags } = await import("@/lib/flags");
  if ((await getFlags(viewer))["account-v3"]) {
    const { refreshMembershipV10 } = await import("@/lib/billing/refresh");
    return refreshMembershipV10(viewer, ctx.now);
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

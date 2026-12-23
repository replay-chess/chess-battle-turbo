// BIL-4 `GET /api/billing/details` (phase-10 plan §7.3, §4.15 "Billing card"): the card on file and the last 12
// orders (lib/billing/billing-details.ts: the billing provider, Next's data cache 300 s under `billing:{customerId}`,
// a 4 s abort → the degraded body, still 200). `no-store` to the browser: the membership page reads it client-side
// with its own skeleton so the provider's latency never blocks the plan card. 404 while `account-v3` is off.
import { accountEndpoints } from "@repo/contracts/http/registry";
import { cachedData } from "@/lib/api/context";
import { route } from "@/lib/api/route";
import { fetchBillingDetails } from "@/lib/billing/billing-details";
import { requireBillingApi } from "@/lib/billing/membership-actions.server";
import { captureMembershipEvent } from "@/lib/billing/membership-events.server";
import { getMembership } from "@/lib/billing/membership.server";
import { resolveCatalogPlan } from "@/lib/billing/products";
import { accountV3Gate } from "@/lib/services/profile";
import { serverMetric } from "@/lib/p10/metrics.server";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export const GET = route({ ...accountEndpoints.billingDetails, gate: accountV3Gate }, async (ctx) => {
  const viewer = ctx.viewer!;
  const view = getMembership(viewer, ctx.now);
  const api = await requireBillingApi();
  return fetchBillingDetails(
    viewer.billing.billingCustomerId,
    {
      pastDue: view.state === "past_due",
      trialStartedAt: viewer.billing.row?.trialStartedAt ?? null,
      trialActive: view.trial.active,
    },
    {
      api,
      productKeyOf: (productId) => resolveCatalogPlan(productId)?.planKey ?? null,
      cache: (fn, keyParts, options) => cachedData(fn, keyParts, options),
      now: () => Date.now(),
      onDegraded: (ms) => {
        // §10.2 `billing.details.degraded` (FIX-1, verify-1 M10) beside the PostHog event.
        serverMetric("count", "billing.details.degraded", 1);
        ctx.after(() => captureMembershipEvent("billing_degraded", { ms: Math.min(ms, 60_000) }, viewer.ref));
      },
    },
  );
});

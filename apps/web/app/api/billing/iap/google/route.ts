// POST /api/billing/iap/google (docs/native/analysis/02-auth-account-billing.md §9.3): the Android app sends the Play
// purchase token; the server reads the purchase from Google, records it for the member, acknowledges it and answers
// with their membership. Safe to repeat. A payment that is not done yet answers `purchase.result: "pending"` and
// changes nothing. 503 not_configured while store purchases are off. docs/runbooks/store-billing.md.
import { billingEndpoints } from "@repo/contracts/http/registry";
import { getRouteDeps } from "@/lib/api/context";
import { route } from "@/lib/api/route";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export const POST = route(billingEndpoints.iapGoogle, async (ctx) => {
  const { claimGooglePurchase } = await import("@/lib/billing/stores/iap.server");
  const { env, syncClaims } = getRouteDeps();
  return claimGooglePurchase(ctx.body, { viewer: ctx.viewer!, now: ctx.now, after: ctx.after, syncClaims, env });
});

// POST /api/billing/iap/apple (docs/native/analysis/02-auth-account-billing.md §9.3): the iOS app sends the signed
// StoreKit 2 transaction it was given; the server verifies it against Apple's root, records it for the member and
// answers with their membership. Safe to repeat. 503 not_configured while store purchases are off. The app finishes the
// transaction only after a 2xx. docs/runbooks/store-billing.md.
import { billingEndpoints } from "@repo/contracts/http/registry";
import { getRouteDeps } from "@/lib/api/context";
import { route } from "@/lib/api/route";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export const POST = route(billingEndpoints.iapApple, async (ctx) => {
  const { claimApplePurchase } = await import("@/lib/billing/stores/iap.server");
  const { env, syncClaims } = getRouteDeps();
  return claimApplePurchase(ctx.body.signedTransaction, { viewer: ctx.viewer!, now: ctx.now, after: ctx.after, syncClaims, env });
});

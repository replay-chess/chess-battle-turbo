// BIL-14 `POST /api/billing/portal` (phase-10 plan §7.1, §5.2 "Manage billing"): a billing-portal session for the
// viewer's own customer (resolved from the users row, never from the request) → `{ url }`. The page opens a blank tab
// synchronously and points it here, so popup blockers never eat it. No customer yet → 404 `not_found {reason:
// "no_customer"}`. Provider calls go through the seam (lib/billing/dodo-api.ts). 404 while `account-v3` is off.
import { accountEndpoints } from "@repo/contracts/http/registry";
import { route } from "@/lib/api/route";
import { portalUrl, requireBillingApi } from "@/lib/billing/membership-actions.server";
import { accountV3Gate } from "@/lib/services/profile";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export const POST = route({ ...accountEndpoints.billingPortal, gate: accountV3Gate }, async (ctx) => {
  const viewer = ctx.viewer!;
  const url = await portalUrl(viewer, await requireBillingApi());
  return { url };
});

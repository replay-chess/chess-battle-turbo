// BIL-14 `POST /api/billing/portal` (phase-10 plan §7.1, §5.2 "Manage billing"): a billing-portal session for the
// viewer's own customer (resolved from the users row, never from the request) → `{ url }`. The page opens a blank tab
// synchronously and points it here, so popup blockers never eat it. The portal returns to an allow-listed path
// (`returnPath` when it is one, else the membership page) on the billing return origin (BILLING_RETURN_ORIGIN, as the
// checkout; never the request's Host: security review L9). No customer yet → 404 `not_found {reason: "no_customer"}`.
// Provider calls go through the billing interface (lib/billing/providers). 404 while `account-v3` is off.
import { accountEndpoints } from "@repo/contracts/http/registry";
import { getRouteDeps } from "@/lib/api/context";
import { route } from "@/lib/api/route";
import { portalUrl, requireBillingApi } from "@/lib/billing/membership-actions.server";
import { accountV3Gate } from "@/lib/services/profile";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

export const POST = route({ ...accountEndpoints.billingPortal, gate: accountV3Gate }, async (ctx) => {
  const viewer = ctx.viewer!;
  const url = await portalUrl(viewer, await requireBillingApi(), { env: getRouteDeps().env, returnPath: ctx.body?.returnPath ?? null });
  return { url };
});

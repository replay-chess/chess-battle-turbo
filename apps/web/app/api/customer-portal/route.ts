// ALIAS `GET /api/customer-portal` (phase-10 plan §7.1, one release; registered GET side effect `portal_session`).
// With `account-v3` on: route() — a portal session through the billing interface for the viewer's own customer, 302 to it;
// no customer yet → 302 to the pricing page's explained notice (BIL-14 `POST /api/billing/portal` is the real call).
// With it off: the legacy handler below. Both return to the billing return origin (BILLING_RETURN_ORIGIN, as the
// checkout), never the request's Host (security review L9). Tester F1 (975dac41): a member without a provider customer
// (a membership set up by hand) used to be bounced to /pricing or /settings/membership with no word; both handlers now
// send them to PORTAL_UNAVAILABLE_PATH, where the page says who handles their billing.
import { accountEndpoints } from "@repo/contracts/http/registry"
import { MEMBERSHIP_PATH } from "@repo/contracts/http/billing.plain"
import { route } from "@/lib/api/route"
import { withAccountV3 } from "@/lib/billing/account-v3-route"
import { billingReturnUrl, portalUrl, requireBillingApi } from "@/lib/billing/membership-actions.server"
import { getRouteDeps } from "@/lib/api/context"
import { PORTAL_UNAVAILABLE_PATH } from "@/lib/billing/manage-billing"
import { accountV3Gate } from "@/lib/services/profile"
import { NextResponse } from "next/server"
import { prisma } from "@/lib/prisma"
import { describeProviderError, errorResponse, legacyBillingProvider } from "@/lib/billing/subscription-actions"

/**
 * Opens the billing provider's customer portal for the signed-in member.
 *
 * The customer is always resolved from the caller's own user row; nothing in
 * the query string is read, so a portal session can never be opened for
 * somebody else's customer ID.
 */
async function legacyGET(req: Request) {
  // route()'s auth seam: Clerk's auth() in production (lib/api/context.ts defaultDeps), injectable in the int tests.
  const { userId } = await getRouteDeps().getAuth()
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const user = await prisma.user.findUnique({
    where: { googleId: userId },
    select: { billingCustomerId: true },
  })
  if (!user?.billingCustomerId) {
    // No billing account to open: the pricing page explains (never a silent bounce, tester F1).
    return NextResponse.redirect(new URL(PORTAL_UNAVAILABLE_PATH, req.url))
  }

  const provider = legacyBillingProvider()
  if (!provider.ok) return errorResponse(provider.error)
  try {
    const session = await provider.api.portalSession(user.billingCustomerId, billingReturnUrl(MEMBERSHIP_PATH, process.env))
    return NextResponse.redirect(session.url)
  } catch (err) {
    return errorResponse(describeProviderError(err, "open the billing portal"))
  }
}

const p10GET = route({ ...accountEndpoints.customerPortal, gate: accountV3Gate }, async (ctx) => {
  const viewer = ctx.viewer!
  if (!viewer.billing.billingCustomerId) {
    return NextResponse.redirect(new URL(PORTAL_UNAVAILABLE_PATH, ctx.req.url), 302)
  }
  const url = await portalUrl(viewer, await requireBillingApi(), { env: getRouteDeps().env })
  return NextResponse.redirect(url, 302)
})

export const GET = withAccountV3(p10GET, legacyGET)

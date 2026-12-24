// ALIAS `GET /api/customer-portal` (phase-10 plan §7.1, one release; registered GET side effect `portal_session`).
// With `account-v3` on: route() — a portal session through the billing interface for the viewer's own customer, 302 to it;
// no customer yet → 302 to /settings/membership (BIL-14 `POST /api/billing/portal` is the real call). With it off:
// the legacy handler below. Both return to the billing return origin (BILLING_RETURN_ORIGIN, as the checkout), never
// the request's Host (security review L9).
import { accountEndpoints } from "@repo/contracts/http/registry"
import { MEMBERSHIP_PATH } from "@repo/contracts/http/billing.plain"
import { route } from "@/lib/api/route"
import { withAccountV3 } from "@/lib/billing/account-v3-route"
import { billingReturnUrl, portalUrl, requireBillingApi } from "@/lib/billing/membership-actions.server"
import { getRouteDeps } from "@/lib/api/context"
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
  // Loaded on call (the P10 route() handler next to it must stay importable under plain Node in the int tests).
  const { auth } = await import("@clerk/nextjs/server")
  const { userId } = await auth()
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const user = await prisma.user.findUnique({
    where: { googleId: userId },
    select: { billingCustomerId: true },
  })
  if (!user?.billingCustomerId) {
    // Nothing to manage yet: send them to the plan picker instead of failing.
    return NextResponse.redirect(new URL("/pricing", req.url))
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
    return NextResponse.redirect(new URL(MEMBERSHIP_PATH, ctx.req.url), 302)
  }
  const url = await portalUrl(viewer, await requireBillingApi(), { env: getRouteDeps().env })
  return NextResponse.redirect(url, 302)
})

export const GET = withAccountV3(p10GET, legacyGET)

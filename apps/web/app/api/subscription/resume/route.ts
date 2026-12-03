// BIL-11 `POST /api/subscription/resume` (phase-10 plan §7.1 "KEEP + pause", §8.4). With `account-v3` on: route() with
// `{what?: "cancellation" | "pause"}` (a pause: cancel it before it starts, or resume now), `{membership, message}`,
// 409 `nothing_to_resume` / `ended`. With it off: the legacy handler below, unchanged.
import { accountEndpoints } from "@repo/contracts/http/registry"
import { route } from "@/lib/api/route"
import { withAccountV3 } from "@/lib/billing/account-v3-route"
import { actionDeps, resumeMembership } from "@/lib/billing/membership-actions.server"
import { accountV3Gate } from "@/lib/services/profile"
import { NextResponse } from "next/server"
import { dodo } from "@/lib/dodo"
import { logger } from "@/lib/logger"
import { resumeRejection } from "@/lib/billing/subscription-action-rules"
import {
  describeDodoError,
  errorResponse,
  getOwnedSubscription,
  respondAfterMutation,
} from "@/lib/billing/subscription-actions"

/** POST: undo a cancellation scheduled for the end of the period. */
async function legacyPOST() {
  // Loaded on call (the P10 route() handler next to it must stay importable under plain Node in the int tests).
  const { auth } = await import("@clerk/nextjs/server")
  const { userId } = await auth()
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const result = await getOwnedSubscription(userId)
  if (!result.ok) return errorResponse(result.error)
  const { owned } = result

  const rejection = resumeRejection(
    owned.subscription.status,
    owned.subscription.cancel_at_next_billing_date,
  )
  if (rejection) {
    return NextResponse.json({ error: rejection.message }, { status: rejection.status })
  }

  try {
    await dodo.subscriptions.update(owned.subscription.subscription_id, {
      cancel_at_next_billing_date: false,
    })
  } catch (err) {
    return errorResponse(describeDodoError(err, "resume your subscription"))
  }

  logger.info(
    `[billing] user ${owned.user.id} resumed ${owned.subscription.subscription_id}`,
  )
  return respondAfterMutation(owned, "Your subscription will continue to renew.")
}

const p10POST = route({ ...accountEndpoints.subscriptionResume, gate: accountV3Gate }, async (ctx) =>
  resumeMembership(ctx.viewer!, ctx.body?.what ?? "cancellation", await actionDeps(ctx.now)),
)

export const POST = withAccountV3(p10POST, legacyPOST)

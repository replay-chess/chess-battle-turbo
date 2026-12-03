// BIL-7 `POST` / BIL-9 `DELETE /api/subscription/change-plan` (phase-10 plan §7.1, §8.3). With `account-v3` on:
// route() handlers through the provider seam — POST needs an Idempotency-Key (a replay answers the stored body),
// answers `{membership, message, change, paymentLink}`, past due → 402 `payment_update_required`, a provider decline →
// 409 `payment_declined` with the provider's message; DELETE answers `{membership}` or 409 `no_scheduled_change`.
// With it off: the legacy handlers below, unchanged.
import { accountEndpoints } from "@repo/contracts/http/registry"
import type { ChangePlanData } from "@repo/contracts/http/billing"
import { IDEMPOTENCY_REPLAYED_HEADER, readIdempotencyKey, requestHash, withIdempotency } from "@/lib/api/idempotency"
import { respondWith } from "@/lib/api/respond"
import { route } from "@/lib/api/route"
import { withAccountV3 } from "@/lib/billing/account-v3-route"
import { actionDeps, cancelPlanChange, changePlan } from "@/lib/billing/membership-actions.server"
import { accountV3Gate } from "@/lib/services/profile"
import { isSubscriptionInTrial } from "@/lib/billing/trial-rules"
import { NextRequest, NextResponse } from "next/server"
import { z } from "zod"
import { dodo } from "@/lib/dodo"
import { logger } from "@/lib/logger"
import { BILLING_PLANS, PLAN_KEYS } from "@/lib/billing/plans"
import {
  decidePlanChange,
  isPlanChangeRejection,
} from "@/lib/billing/subscription-action-rules"
import {
  buildChangePlanParams,
  describeDodoError,
  errorResponse,
  getOwnedSubscription,
  respondAfterMutation,
  summarizeScheduledChange,
} from "@/lib/billing/subscription-actions"

const changePlanBodySchema = z.object({
  plan: z.enum(PLAN_KEYS),
})

// No GET: the scheduled plan change used to be read here from Dodo on every profile view. It now comes with
// POST /api/billing/refresh (the one viewer-triggered Dodo read, plan P1-18), as `scheduledChange`.

/**
 * POST: move the member's subscription to another plan.
 *
 * Upgrades (monthly -> yearly, legacy -> anything) apply immediately with the
 * unused part of the current period credited. Downgrades (yearly -> monthly)
 * are scheduled for the renewal date so nothing already paid for is lost.
 */
async function legacyPOST(req: NextRequest) {
  // Loaded on call (the P10 route() handler next to it must stay importable under plain Node in the int tests).
  const { auth } = await import("@clerk/nextjs/server")
  const { userId } = await auth()
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  let rawBody: unknown
  try {
    rawBody = await req.json()
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 })
  }
  const parsed = changePlanBodySchema.safeParse(rawBody)
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Choose a monthly or yearly plan" },
      { status: 400 },
    )
  }

  const result = await getOwnedSubscription(userId)
  if (!result.ok) return errorResponse(result.error)
  const { owned } = result

  const decision = decidePlanChange(
    owned.planKey,
    owned.subscription.status,
    parsed.data.plan,
    { inTrial: isSubscriptionInTrial(owned.subscription) },
  )
  if (isPlanChangeRejection(decision)) {
    return NextResponse.json(
      { error: decision.message, code: decision.code },
      { status: decision.status },
    )
  }

  let paymentLink: string | null = null
  try {
    const response = await dodo.subscriptions.changePlan(
      owned.subscription.subscription_id,
      buildChangePlanParams(decision),
    )
    paymentLink = response.payment_link ?? null
  } catch (err) {
    return errorResponse(describeDodoError(err, "change your plan"))
  }

  logger.info(
    `[billing] user ${owned.user.id} ${decision.kind} ${owned.planKey ?? "unknown"} -> ${decision.target} (${decision.effectiveAt})`,
  )
  const target = BILLING_PLANS[decision.target]
  const message = paymentLink
    ? "Complete the payment to finish switching plans."
    : decision.kind === "downgrade"
      ? `You will switch to the ${target.label.toLowerCase()} plan on your next renewal date.`
      : `You are now on the ${target.label.toLowerCase()} plan.`
  return respondAfterMutation(owned, message, ({ subscription }) => ({
    change: { target: decision.target, kind: decision.kind, effectiveAt: decision.effectiveAt },
    scheduledChange: summarizeScheduledChange(subscription.scheduled_change),
    paymentLink,
  }))
}

/** DELETE: cancel a scheduled (not yet applied) plan change. */
async function legacyDELETE() {
  // Loaded on call (the P10 route() handler next to it must stay importable under plain Node in the int tests).
  const { auth } = await import("@clerk/nextjs/server")
  const { userId } = await auth()
  if (!userId) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  const result = await getOwnedSubscription(userId)
  if (!result.ok) return errorResponse(result.error)
  const { owned } = result

  if (!owned.subscription.scheduled_change) {
    return NextResponse.json(
      { error: "No plan change is scheduled.", code: "no_scheduled_change" },
      { status: 409 },
    )
  }

  try {
    await dodo.subscriptions.cancelChangePlan(owned.subscription.subscription_id)
  } catch (err) {
    return errorResponse(describeDodoError(err, "cancel the scheduled plan change"))
  }

  return respondAfterMutation(
    owned,
    "Your scheduled plan change has been cancelled.",
    ({ subscription }) => ({
      scheduledChange: summarizeScheduledChange(subscription.scheduled_change),
    }),
  )
}

const p10POST = route({ ...accountEndpoints.subscriptionChangePlan, gate: accountV3Gate }, async (ctx) => {
  const viewer = ctx.viewer!
  const key = readIdempotencyKey(ctx.req.headers, { required: true })!
  const deps = await actionDeps(ctx.now)
  const [{ prisma }, { rawDb }] = await Promise.all([import("@/lib/prisma"), import("@/lib/games/snapshot.server")])
  const out = await withIdempotency<ChangePlanData>(
    rawDb(prisma),
    { userId: viewer.id, key, route: accountEndpoints.subscriptionChangePlan.id, hash: requestHash(ctx.body), now: ctx.now },
    async () => ({ status: 200, body: await changePlan(viewer, ctx.body.plan, deps) }),
  )
  return respondWith(out.body, out.replayed ? { headers: { [IDEMPOTENCY_REPLAYED_HEADER]: "true" } } : {})
})

const p10DELETE = route({ ...accountEndpoints.subscriptionChangePlanCancel, gate: accountV3Gate }, async (ctx) =>
  cancelPlanChange(ctx.viewer!, await actionDeps(ctx.now)),
)

export const POST = withAccountV3(p10POST, legacyPOST)
export const DELETE = withAccountV3(p10DELETE, legacyDELETE)

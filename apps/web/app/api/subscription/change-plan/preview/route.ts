// BIL-8 `POST /api/subscription/change-plan/preview` (phase-10 plan §7.1, §8.3). The billing provider has no exact
// proration preview (`capabilities.planChangePreview` false), so neither handler asks it for one. With `account-v3` on:
// route() answering `{preview: null, change, estimate}` — the local estimate (proration-estimate.ts) for an upgrade
// charged now, null for a downgrade or a trial switch (nothing today): the modal's `preview_unavailable` path. With it
// off: the legacy handler below, whose `PlanChangePreview` body is built from the same estimate and marked
// `estimate: true`. Read-only at the provider (one subscription read, for ownership and the period).
import { accountEndpoints } from "@repo/contracts/http/registry"
import { route } from "@/lib/api/route"
import { withAccountV3 } from "@/lib/billing/account-v3-route"
import { actionDeps, previewPlanChange, upgradeEstimate } from "@/lib/billing/membership-actions.server"
import { accountV3Gate } from "@/lib/services/profile"
import { isSubscriptionInTrial } from "@/lib/billing/trial-rules"
import { NextRequest, NextResponse } from "next/server"
import { z } from "zod"
import { BILLING_PLANS, PLAN_KEYS } from "@/lib/billing/plans"
import { getProductCatalog } from "@/lib/billing/products"
import {
  decidePlanChange,
  estimatedPlanChangePreview,
  isPlanChangeRejection,
} from "@/lib/billing/subscription-action-rules"
import {
  errorResponse,
  getOwnedSubscription,
} from "@/lib/billing/subscription-actions"

const previewBodySchema = z.object({
  plan: z.enum(PLAN_KEYS),
})

/**
 * POST: what a plan change would cost right now, without applying it. The
 * upgrade modal shows this before the member confirms.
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
  const parsed = previewBodySchema.safeParse(rawBody)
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

  const now = new Date()
  const estimate = upgradeEstimate(owned, decision, now)
  const target = BILLING_PLANS[decision.target]
  const preview = estimatedPlanChangePreview({
    change: decision,
    target: {
      productId: getProductCatalog()[decision.target] ?? null,
      planKey: decision.target,
      interval: target.interval,
      priceCents: target.priceCents,
    },
    estimateCents: estimate?.amountCents ?? null,
    periodEnd: owned.subscription.currentPeriodEnd,
    now,
  })
  return NextResponse.json({
    ...preview,
    change: { target: decision.target, kind: decision.kind, effectiveAt: decision.effectiveAt },
  })
}

const p10POST = route({ ...accountEndpoints.subscriptionChangePlanPreview, gate: accountV3Gate }, async (ctx) => {
  const out = await previewPlanChange(ctx.viewer!, ctx.body.plan, await actionDeps(ctx.now))
  return { preview: null, change: out.change, estimate: out.estimate }
})

export const POST = withAccountV3(p10POST, legacyPOST)

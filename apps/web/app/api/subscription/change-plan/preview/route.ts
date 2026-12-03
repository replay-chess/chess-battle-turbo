// BIL-8 `POST /api/subscription/change-plan/preview` (phase-10 plan §7.1, §8.3). With `account-v3` on: route() through
// the provider seam with a 4 s timeout (502 `{kind:"timeout"}` → the modal's `preview_unavailable` with the local
// estimate); a downgrade or a trial switch costs nothing today and makes no provider call; the answer is
// `{preview, change, estimate}`. Read-only at the provider. With it off: the legacy handler below, unchanged.
import { accountEndpoints } from "@repo/contracts/http/registry"
import { route } from "@/lib/api/route"
import { withAccountV3 } from "@/lib/billing/account-v3-route"
import { actionDeps, previewPlanChange } from "@/lib/billing/membership-actions.server"
import { accountV3Gate } from "@/lib/services/profile"
import { isSubscriptionInTrial } from "@/lib/billing/trial-rules"
import { NextRequest, NextResponse } from "next/server"
import { z } from "zod"
import { dodo } from "@/lib/dodo"
import { PLAN_KEYS, resolvePlanFromProductId } from "@/lib/billing/plans"
import { getProductCatalog } from "@/lib/billing/products"
import {
  decidePlanChange,
  isPlanChangeRejection,
  mapPlanChangePreview,
} from "@/lib/billing/subscription-action-rules"
import {
  buildChangePlanParams,
  describeDodoError,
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

  try {
    const raw = await dodo.subscriptions.previewChangePlan(
      owned.subscription.subscription_id,
      buildChangePlanParams(decision),
    )
    const catalog = getProductCatalog()
    const preview = mapPlanChangePreview(raw, (productId) => {
      const resolved = resolvePlanFromProductId(productId, catalog)
      return {
        planKey: resolved?.planKey ?? null,
        interval: resolved?.interval ?? null,
        priceCents: resolved?.priceCents ?? null,
      }
    })
    return NextResponse.json({
      ...preview,
      change: { target: decision.target, kind: decision.kind, effectiveAt: decision.effectiveAt },
    })
  } catch (err) {
    return errorResponse(describeDodoError(err, "preview the plan change"))
  }
}

const p10POST = route({ ...accountEndpoints.subscriptionChangePlanPreview, gate: accountV3Gate }, async (ctx) => {
  const out = await previewPlanChange(ctx.viewer!, ctx.body.plan, await actionDeps(ctx.now))
  return {
    preview: out.preview ? { ...out.preview, newPlan: { ...out.preview.newPlan, planKey: out.preview.newPlan.planKey } } : null,
    change: out.change,
    estimate: out.estimate,
  }
})

export const POST = withAccountV3(p10POST, legacyPOST)

// ME-10b `POST /api/me/push-subscriptions/{id}/test` (phase-10 plan §7.1, §7.3): a TEST notification to that one device
// through the worker's dispatcher (`test:<subRef>:<minute>`, NOTIFY_DISPATCH upserted at now, the worker kicked after
// the response). 202 `{ notificationId }`; a disabled device (5 failures) → 409 `conflict {reason:
// "subscription_disabled"}`; another member's or an unknown id → 404. Rate limit `push-test` 5 / hour (durable).
import { accountEndpoints } from "@repo/contracts/http/registry";
import { ApiError } from "@/lib/api/api-error";
import { route, type RouteSpec } from "@/lib/api/route";
import { accountV3Gate } from "@/lib/notify/dispatch-policy.server";
import { createTestNotification, existingTestRef } from "@/lib/notify/producers.server";
import { findSubscription } from "@/lib/notify/subscriptions.server";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

const spec: RouteSpec<typeof accountEndpoints.mePushTest> = {
  ...accountEndpoints.mePushTest,
  gate: accountV3Gate,
  owner: async (ctx) => (await findSubscription(prisma, ctx.viewer!.id, ctx.params.id)) !== null,
};

export const POST = route(spec, async (ctx) => {
  const viewer = ctx.viewer!;
  const sub = await findSubscription(prisma, viewer.id, ctx.params.id);
  if (!sub) throw new ApiError("not_found");
  if (sub.disabled) throw new ApiError("conflict", { details: { reason: "subscription_disabled" } });
  const out = await createTestNotification(prisma, { userId: viewer.id, subscriptionRef: sub.ref, now: ctx.now }, { flagOn: true, after: ctx.after });
  const ref = out.ref ?? (await existingTestRef(prisma, sub.ref, ctx.now));
  if (!ref) throw new ApiError("not_found");
  return { notificationId: ref };
});

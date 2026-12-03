// ME-10a `DELETE /api/me/push-subscriptions/{id}` (phase-10 plan §7.1; "Turn off on this device"): removes one of the
// viewer's devices (auth `owner`: another member's or an unknown id is 404). 204.
import { accountEndpoints } from "@repo/contracts/http/registry";
import { route, type RouteSpec } from "@/lib/api/route";
import { accountV3Gate } from "@/lib/notify/dispatch-policy.server";
import { deleteSubscription, findSubscription } from "@/lib/notify/subscriptions.server";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

const spec: RouteSpec<typeof accountEndpoints.mePushDelete> = {
  ...accountEndpoints.mePushDelete,
  gate: accountV3Gate,
  owner: async (ctx) => (await findSubscription(prisma, ctx.viewer!.id, ctx.params.id)) !== null,
};

export const DELETE = route(spec, async (ctx) => {
  await deleteSubscription(prisma, ctx.viewer!.id, ctx.params.id);
  return undefined;
});

// ME-9a `GET /api/me/push-subscriptions` and ME-9b `POST` (phase-10 plan §7.1, §7.3, §5.2 "Settings › Notifications"):
// the viewer's devices (no endpoint URLs: a 16-hex hash lets a device find its own row) and the upsert by endpoint
// (an endpoint moves to the caller; `oldEndpoint` from the service worker's `pushsubscriptionchange` is replaced).
// 404 while `account-v3` is off for the viewer. POST answers 201 `{ id, nextReminderAt }`. The endpoint must be a known
// push service (`pushEndpointAllowed`; in test builds and local `next dev` also the tests' reserved names and the
// loopback sink), else 400 `validation_failed`: the worker POSTs to it, so a free URL would be an SSRF (verify-1 F1).
import { pushEndpointAllowed } from "@repo/contracts/http/notifications.plain";
import { accountEndpoints } from "@repo/contracts/http/registry";
import { ApiError } from "@/lib/api/api-error";
import { appEnvName } from "@/lib/api/context";
import { route } from "@/lib/api/route";
import { accountV3Gate, loadNotifyUser } from "@/lib/notify/dispatch-policy.server";
import { captureNotifyServerEvent } from "@/lib/notify/telemetry.server";
import { listSubscriptions, nextReminderAt, upsertSubscription } from "@/lib/notify/subscriptions.server";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";

export const GET = route({ ...accountEndpoints.mePushList, gate: accountV3Gate }, async (ctx) => ({
  items: await listSubscriptions(prisma, ctx.viewer!.id),
}));

export const POST = route({ ...accountEndpoints.mePushCreate, gate: accountV3Gate }, async (ctx) => {
  const viewer = ctx.viewer!;
  const env = appEnvName();
  if (!pushEndpointAllowed(ctx.body.endpoint, { testHosts: env === "test" || env === "local" })) {
    throw new ApiError("validation_failed", { fields: { endpoint: "Not a push service endpoint" } });
  }
  const sub = await upsertSubscription(prisma, viewer.id, ctx.body, ctx.now);
  const user = await loadNotifyUser(prisma, viewer.id, ctx.now);
  const next = user ? nextReminderAt(user, ctx.now) : null;
  if (sub.created) ctx.after(() => captureNotifyServerEvent("push_subscribed", { platform: ctx.body.platform }, viewer.ref));
  return { id: sub.ref, nextReminderAt: next ? next.toISOString() : null };
});

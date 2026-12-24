// `POST` and `DELETE /api/me/push-devices` (docs/native R9; 10-play-tournaments-social.md §9.5): the native apps' push
// tokens. They live in push_subscriptions next to the browsers' rows, so the device list, the 20-device limit, "send a
// test" and `DELETE /api/me/push-subscriptions/{id}` work for them too.
//
// POST: one row per install (`deviceId`): a refreshed token replaces the old one, and the device belongs to whoever is
//   signed in on it now. 201 `{ id, nextReminderAt }`. 400 for an `appId` this deployment does not serve (its token could
//   never be delivered to); 503 `not_configured` while NATIVE_APP_IDS is unset.
// DELETE ?deviceId=: 204, whether or not there was a row; only the viewer's own.
// 404 while `account-v3` is off for the viewer, like the browser's push routes.
import type { PushDeviceBody } from "@repo/contracts/http/notifications";
import { accountEndpoints } from "@repo/contracts/http/registry";
import { ApiError } from "@/lib/api/api-error";
import { getRouteDeps } from "@/lib/api/context";
import { route } from "@/lib/api/route";
import { nativeAppIds } from "@/lib/native/config";
import { accountV3Gate, loadNotifyUser } from "@/lib/notify/dispatch-policy.server";
import { deleteDevice, nativePlatformOf, nextReminderAt, upsertDevice } from "@/lib/notify/subscriptions.server";
import { captureNotifyServerEvent } from "@/lib/notify/telemetry.server";
import { prisma } from "@/lib/prisma";

export const dynamic = "force-dynamic";
export const maxDuration = 10;

function assertAppId(body: PushDeviceBody): void {
  const known = nativeAppIds(getRouteDeps().env);
  if (known.size === 0) throw new ApiError("not_configured", { message: "Push notifications are not available right now." });
  if (!known.has(body.appId)) throw new ApiError("validation_failed", { fields: { appId: "Unknown app" } });
}

export const POST = route({ ...accountEndpoints.mePushDeviceCreate, gate: accountV3Gate }, async (ctx) => {
  const viewer = ctx.viewer!;
  assertAppId(ctx.body);
  const device = await upsertDevice(prisma, viewer.id, ctx.body, ctx.now);
  const user = await loadNotifyUser(prisma, viewer.id, ctx.now);
  const next = user ? nextReminderAt(user, ctx.now) : null;
  // A token refresh of a known install is not a new subscription.
  if (device.created && !device.replaced) {
    ctx.after(() => captureNotifyServerEvent("push_subscribed", { platform: nativePlatformOf(ctx.body.transport) }, viewer.ref));
  }
  return { id: device.ref, nextReminderAt: next ? next.toISOString() : null };
});

export const DELETE = route({ ...accountEndpoints.mePushDeviceDelete, gate: accountV3Gate }, async (ctx) => {
  await deleteDevice(prisma, ctx.viewer!.id, ctx.query.deviceId);
  return undefined;
});

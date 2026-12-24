// Push subscriptions on the web (phase-10 plan §7.1 ME-9a/b, ME-10a/b, §7.3 ME-9b): list (no endpoint URLs, only a
// 16-hex SHA-256 prefix so a device recognises its own row), upsert by endpoint (an endpoint moves to the caller; the
// `pushsubscriptionchange` `oldEndpoint` row of the caller is removed first), delete one, and the next local reminder
// time for the answer. At most 20 devices per member: the oldest beyond that are removed by the upsert.
// The native apps' installs (docs/native R9, `/api/me/push-devices`) are rows of the same table: upsertDevice() keeps one
// row per install, deleteDevice() removes it by the install's own id.
import { createHash } from "node:crypto";
import type { PushDeviceBody, PushSubscriptionBody, PushSubscriptionItem } from "@repo/contracts/http/notifications";
import { Prisma } from "@repo/db";
import { nextLocalTime, zoneOrUtc } from "@repo/domain/notify/zone";
import { newNotificationRef } from "./producers.server";
import type { RawQueryClient } from "./jobs.server";
import type { NotifyUser } from "./dispatch-policy.server";

export const MAX_DEVICES = 20;

export function endpointHash(endpoint: string): string {
  return createHash("sha256").update(endpoint, "utf8").digest("hex").slice(0, 16);
}

interface SubRow {
  ref: string;
  platform: string;
  createdAt: Date;
  lastSuccessAt: Date | null;
  disabledAt: Date | null;
  endpoint: string;
}

export async function listSubscriptions(db: RawQueryClient, userId: bigint): Promise<PushSubscriptionItem[]> {
  const rows = await db.$queryRaw<SubRow[]>(Prisma.sql`
    SELECT "referenceId" AS ref, platform, "createdAt", "lastSuccessAt", "disabledAt", endpoint
      FROM push_subscriptions WHERE "userId" = ${userId} ORDER BY "createdAt" DESC, id DESC LIMIT ${MAX_DEVICES}`);
  return rows.map((r) => ({
    id: r.ref,
    platform: r.platform as PushSubscriptionItem["platform"],
    createdAt: r.createdAt.toISOString(),
    lastSuccessAt: r.lastSuccessAt ? r.lastSuccessAt.toISOString() : null,
    disabled: r.disabledAt !== null,
    endpointHash: endpointHash(r.endpoint),
  }));
}

/**
 * The upsert (one transaction): the caller's `oldEndpoint` row goes, the endpoint is inserted or moved to the caller
 * with fresh keys (failures reset, re-enabled), and devices beyond the newest 20 are removed. Returns the row's ref.
 * `endpoint` may be the local push sink's http address only through the dev hook (the HTTP contract requires https).
 */
export function upsertSubscriptionSql(userId: bigint, body: Omit<PushSubscriptionBody, "endpoint"> & { endpoint: string }, ref: string, now: Date): Prisma.Sql {
  const at = Prisma.sql`(${now.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
  return Prisma.sql`WITH old AS (
    DELETE FROM push_subscriptions WHERE "userId" = ${userId} AND endpoint = ${body.oldEndpoint ?? null}::varchar(1024)
      AND endpoint <> ${body.endpoint}::varchar(1024)
    RETURNING id
  ), up AS (
    INSERT INTO push_subscriptions ("referenceId", "userId", endpoint, p256dh, auth, platform, "userAgent", failures, "createdAt")
    VALUES (${ref}, ${userId}, ${body.endpoint}, ${body.keys.p256dh}, ${body.keys.auth}, ${body.platform}, ${body.userAgent ?? null}, 0, ${at})
    ON CONFLICT (endpoint) DO UPDATE SET "userId" = EXCLUDED."userId", p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth,
      platform = EXCLUDED.platform, "userAgent" = EXCLUDED."userAgent", failures = 0, "disabledAt" = NULL
    RETURNING id, "referenceId" AS ref, (xmax = 0) AS created
  )
  SELECT up.ref, up.created, (SELECT count(*)::int FROM old) AS replaced FROM up`;
}

export function trimDevicesSql(userId: bigint): Prisma.Sql {
  return Prisma.sql`DELETE FROM push_subscriptions WHERE "userId" = ${userId} AND id NOT IN (
    SELECT id FROM push_subscriptions WHERE "userId" = ${userId} ORDER BY "createdAt" DESC, id DESC LIMIT ${MAX_DEVICES})`;
}

export async function upsertSubscription(
  db: RawQueryClient & { $executeRaw(query: Prisma.Sql): Promise<number> },
  userId: bigint,
  body: Omit<PushSubscriptionBody, "endpoint"> & { endpoint: string },
  now: Date,
): Promise<{ ref: string; created: boolean }> {
  const rows = await db.$queryRaw<{ ref: string; created: boolean }[]>(upsertSubscriptionSql(userId, body, newNotificationRef(now.getTime()), now));
  await db.$executeRaw(trimDevicesSql(userId));
  return { ref: rows[0]!.ref, created: rows[0]!.created === true };
}

// ── Native apps (docs/native R9) ─────────────────────────────────────────────────────────────────────────────────

/** The stored address of a native token: unique per app install, never a URL. */
export function deviceEndpoint(body: PushDeviceBody): string {
  return body.transport === "apns" ? `apns:${body.apnsEnv}:${body.token}` : `fcm:${body.token}`;
}

export function nativePlatformOf(transport: PushDeviceBody["transport"]): "ios_app" | "android_app" {
  return transport === "apns" ? "ios_app" : "android_app";
}

/**
 * The upsert of an install (one statement): the row this install had under an older token goes, whoever it belonged to
 * (a phone belongs to the account signed in on it), then the token is inserted, or moved to the caller, with the
 * failures reset and the device enabled.
 */
export function upsertDeviceSql(userId: bigint, body: PushDeviceBody, ref: string, now: Date): Prisma.Sql {
  const at = Prisma.sql`(${now.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;
  const endpoint = deviceEndpoint(body);
  return Prisma.sql`WITH old AS (
    DELETE FROM push_subscriptions WHERE "deviceId" = ${body.deviceId}::varchar(64) AND endpoint <> ${endpoint}::varchar(1024)
    RETURNING "userId"
  ), up AS (
    INSERT INTO push_subscriptions ("referenceId", "userId", endpoint, transport, "apnsEnv", "appId", "deviceId", "appVersion",
      platform, failures, "createdAt")
    VALUES (${ref}, ${userId}, ${endpoint}, ${body.transport}, ${body.transport === "apns" ? body.apnsEnv : null}, ${body.appId},
      ${body.deviceId}, ${body.appVersion}, ${nativePlatformOf(body.transport)}, 0, ${at})
    ON CONFLICT (endpoint) DO UPDATE SET "userId" = EXCLUDED."userId", "appId" = EXCLUDED."appId",
      "deviceId" = EXCLUDED."deviceId", "appVersion" = EXCLUDED."appVersion", failures = 0, "disabledAt" = NULL
    RETURNING id, "referenceId" AS ref, (xmax = 0) AS created
  )
  SELECT up.ref, up.created, EXISTS (SELECT 1 FROM old WHERE old."userId" = ${userId}) AS replaced FROM up`;
}

/** `created`: a new row; `replaced`: this install had another token of the same member before (a refresh). */
export async function upsertDevice(
  db: RawQueryClient & { $executeRaw(query: Prisma.Sql): Promise<number> },
  userId: bigint,
  body: PushDeviceBody,
  now: Date,
): Promise<{ ref: string; created: boolean; replaced: boolean }> {
  const rows = await db.$queryRaw<{ ref: string; created: boolean; replaced: boolean }[]>(
    upsertDeviceSql(userId, body, newNotificationRef(now.getTime()), now),
  );
  await db.$executeRaw(trimDevicesSql(userId));
  return { ref: rows[0]!.ref, created: rows[0]!.created === true, replaced: rows[0]!.replaced === true };
}

/** Removes the viewer's row of an install (sign-out). Another member's row of the same phone is left alone. */
export async function deleteDevice(db: { $executeRaw(query: Prisma.Sql): Promise<number> }, userId: bigint, deviceId: string): Promise<boolean> {
  return (await db.$executeRaw(Prisma.sql`DELETE FROM push_subscriptions WHERE "userId" = ${userId} AND "deviceId" = ${deviceId}`)) > 0;
}

export async function findSubscription(db: RawQueryClient, userId: bigint, ref: string): Promise<{ ref: string; disabled: boolean } | null> {
  const rows = await db.$queryRaw<{ ref: string; disabledAt: Date | null }[]>(Prisma.sql`
    SELECT "referenceId" AS ref, "disabledAt" FROM push_subscriptions WHERE "userId" = ${userId} AND "referenceId" = ${ref}`);
  return rows[0] ? { ref: rows[0].ref, disabled: rows[0].disabledAt !== null } : null;
}

export async function deleteSubscription(db: { $executeRaw(query: Prisma.Sql): Promise<number> }, userId: bigint, ref: string): Promise<boolean> {
  return (await db.$executeRaw(Prisma.sql`DELETE FROM push_subscriptions WHERE "userId" = ${userId} AND "referenceId" = ${ref}`)) > 0;
}

/** ME-9b `nextReminderAt`: the next local reminder time when the member's mistakes_due push is on, else null. */
export function nextReminderAt(user: Pick<NotifyUser, "notifications" | "timeZone">, now: Date): Date | null {
  if (!user.notifications.channels.mistakes_due.push) return null;
  return nextLocalTime(zoneOrUtc(user.timeZone), user.notifications.reminderTime, now);
}

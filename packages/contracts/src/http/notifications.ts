// HTTP contracts of notifications (phase-10 plan §7.1 ME-9a/b, ME-10a/b, ME-17a/b, ME-18; §7.2 notifications.ts;
// §8.11 dispatch rules). The zod-free names (kinds, channel keys, reminder times, quiet hours) live in
// ./notifications.plain.ts so the Notifications screen and the service worker import them without zod.
// Registry entries: registry/account.ts.
import { z } from "zod";
import { IsoDateTime, Ref } from "./common";
import { APNS_ENVS, NOTIFICATION_KINDS, PUSH_PLATFORMS, UNSUBSCRIBE_KINDS, WEB_PUSH_PLATFORMS } from "./notifications.plain";

export * from "./notifications.plain";

export const NotificationKind = z.enum(NOTIFICATION_KINDS);
export type NotificationKind = z.infer<typeof NotificationKind>;
export const PushPlatform = z.enum(PUSH_PLATFORMS);
export type PushPlatform = z.infer<typeof PushPlatform>;

const HttpsUrl = z
  .url()
  .max(1_024)
  .refine((u) => u.startsWith("https://"), "https only");

/** ME-9b `POST /api/me/push-subscriptions` (upsert by endpoint; `oldEndpoint` from `pushsubscriptionchange`). */
export const PushSubscriptionBody = z.strictObject({
  endpoint: HttpsUrl,
  keys: z.strictObject({ p256dh: z.string().min(1).max(120), auth: z.string().min(1).max(40) }),
  platform: z.enum(WEB_PUSH_PLATFORMS),
  userAgent: z.string().max(200).optional(),
  oldEndpoint: HttpsUrl.optional(),
});
export type PushSubscriptionBody = z.infer<typeof PushSubscriptionBody>;

/** ME-9b 201. `nextReminderAt` = the next local reminder time when `mistakes_due.push` is on. */
export const PushSubscriptionCreated = z.object({ id: Ref, nextReminderAt: IsoDateTime.nullable() });
export type PushSubscriptionCreated = z.infer<typeof PushSubscriptionCreated>;

export const PushSubscriptionItem = z.object({
  id: Ref,
  platform: PushPlatform,
  createdAt: IsoDateTime,
  lastSuccessAt: IsoDateTime.nullable(),
  disabled: z.boolean(),
  /** The endpoint's SHA-256 prefix (hex, 16): the client matches its own subscription without the list exposing URLs. */
  endpointHash: z.string().regex(/^[0-9a-f]{16}$/),
});
export type PushSubscriptionItem = z.infer<typeof PushSubscriptionItem>;

/** ME-9a. */
export const PushSubscriptionList = z.object({ items: z.array(PushSubscriptionItem).max(20) });
export type PushSubscriptionList = z.infer<typeof PushSubscriptionList>;

export const PushSubscriptionParams = z.object({ id: Ref });
export type PushSubscriptionParams = z.infer<typeof PushSubscriptionParams>;

// ── Native apps (docs/native R9): `POST` and `DELETE /api/me/push-devices` ─────────────────────────────────────────
const NativeAppId = z.string().min(3).max(120).regex(/^[A-Za-z0-9._-]+$/);
const NativeAppVersion = z.string().min(1).max(20).regex(/^[0-9A-Za-z.+() -]+$/);
/** The install's own id: a UUID the app makes on its first launch and keeps (Keychain / encrypted preferences). */
export const PushDeviceId = z.uuid().toLowerCase();

/**
 * `POST /api/me/push-devices`: this install's APNs or FCM token. One row per install: a new token of the same
 * `deviceId` replaces the old one, and the device moves to whoever is signed in on it. `appId` (bundle id or
 * applicationId) must be one the server knows. iOS debug builds send `apnsEnv: "sandbox"`, TestFlight and the App
 * Store `"production"`. 201 `PushSubscriptionCreated`; the row is listed, tested and deleted like a browser's.
 */
export const PushDeviceBody = z.discriminatedUnion("transport", [
  z.strictObject({
    transport: z.literal("apns"),
    /** The device token as lower-case hex. */
    token: z.string().regex(/^[0-9a-f]{64,200}$/),
    apnsEnv: z.enum(APNS_ENVS),
    appId: NativeAppId,
    deviceId: PushDeviceId,
    appVersion: NativeAppVersion,
  }),
  z.strictObject({
    transport: z.literal("fcm"),
    token: z.string().min(32).max(1_000).regex(/^[A-Za-z0-9_:-]+$/),
    appId: NativeAppId,
    deviceId: PushDeviceId,
    appVersion: NativeAppVersion,
  }),
]);
export type PushDeviceBody = z.infer<typeof PushDeviceBody>;

/** `DELETE /api/me/push-devices?deviceId=` (sign-out, or the person turned notifications off): 204, also when none. */
export const PushDeviceDeleteQuery = z.object({ deviceId: PushDeviceId });
export type PushDeviceDeleteQuery = z.infer<typeof PushDeviceDeleteQuery>;

/** ME-10b 202. */
export const PushTestData = z.object({ notificationId: Ref });
export type PushTestData = z.infer<typeof PushTestData>;

/** ME-17a/b `?t=` (the signed token, §7.3: `base64url(payload).base64url(hmac)`). */
export const UnsubscribeQuery = z.object({ t: z.string().min(10).max(400).regex(/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/) });
export type UnsubscribeQuery = z.infer<typeof UnsubscribeQuery>;

/** ME-17b answer: the channel that was switched off. */
export const UnsubscribeData = z.object({ kind: z.enum(UNSUBSCRIBE_KINDS), done: z.literal(true) });
export type UnsubscribeData = z.infer<typeof UnsubscribeData>;

/** ME-18 `POST /api/push/clicked` (a beacon; `text/plain` JSON accepted). */
export const PushClickedBody = z.strictObject({
  id: Ref,
  sig: z.string().min(16).max(128).regex(/^[A-Za-z0-9_-]+$/),
});
export type PushClickedBody = z.infer<typeof PushClickedBody>;

/** The Web Push payload the worker sends and `WEB/worker/push.ts` shows (§7.6). First name at most, never an email. */
export const PushPayload = z.object({
  v: z.literal(1),
  id: Ref,
  kind: NotificationKind,
  title: z.string().max(80),
  body: z.string().max(240),
  /** Same-origin path. */
  url: z.string().max(300).regex(/^\/(?!\/)/),
  /** HMAC of `id` with PUSH_CLICK_SECRET (ME-18). */
  sig: z.string().max(128),
  tag: z.string().max(64).optional(),
});
export type PushPayload = z.infer<typeof PushPayload>;

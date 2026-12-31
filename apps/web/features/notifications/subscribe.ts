// This browser's push subscription (phase-10 plan §5.2 "Settings › Notifications and the prompt", §7.1 ME-9/ME-10).
// Enable: Notification.requestPermission() → registration.pushManager.subscribe({ userVisibleOnly, applicationServerKey })
// → POST /api/me/push-subscriptions (upsert by endpoint). Turn off: unsubscribe() then DELETE …/{id}. Test: POST
// …/{id}/test. The pure parts (key decoding, the request body, the platform, the endpoint hash) are unit-tested in
// subscribe.test.ts. No zod and no web-push here: this module ships in the Notifications chunk only.
import type { PushSubscriptionCreated, PushSubscriptionItem, PushTestData } from "@repo/contracts/http/notifications";
import type { PushPlatformName } from "@repo/contracts/http/notifications.plain";
import { api } from "@/lib/api/client";
import { accountPaths } from "@/lib/api/endpoints-account";
import { markPushOffHere } from "./dismissals";
import { isIosUserAgent } from "./push-state";

/** How long Enable push waits for the service worker (P11 registers it at `load`, with a 4 s fallback). */
export const SW_READY_TIMEOUT_MS = 10_000;
/** The contract's limit on `userAgent`. */
export const USER_AGENT_MAX = 200;

/** base64url (VAPID public key) → bytes for `applicationServerKey`. */
export function urlBase64ToUint8Array(value: string): Uint8Array<ArrayBuffer> {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (value.length % 4)) % 4);
  const raw = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** The ME-9a `endpointHash`: the first 16 hex characters of SHA-256(endpoint) (lib/notify/subscriptions.server.ts). */
export async function endpointHashOf(endpoint: string, subtle: SubtleCrypto = globalThis.crypto.subtle): Promise<string> {
  const digest = await subtle.digest("SHA-256", new TextEncoder().encode(endpoint));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 16);
}

/** The subscription's platform (ME-9b `platform`): an installed iPhone/iPad app, Android, a desktop browser, or other. */
export function platformOf(ua: string, maxTouchPoints: number, standalone: boolean): PushPlatformName {
  if (isIosUserAgent(ua, maxTouchPoints)) return standalone ? "ios_pwa" : "web";
  if (/Android/i.test(ua)) return "android";
  if (/Windows|Macintosh|X11|Linux|CrOS/.test(ua)) return "desktop";
  return "web";
}

export type SubscriptionJson = { endpoint?: string; keys?: { p256dh?: string; auth?: string } };

export type PushSubscriptionRequest = {
  endpoint: string;
  keys: { p256dh: string; auth: string };
  platform: PushPlatformName;
  userAgent?: string;
  oldEndpoint?: string;
};

/** ME-9b's body from `PushSubscription.toJSON()`; null when the browser gave no endpoint or keys. */
export function subscriptionBody(json: SubscriptionJson, platform: PushPlatformName, userAgent: string, oldEndpoint?: string): PushSubscriptionRequest | null {
  const endpoint = json.endpoint;
  const p256dh = json.keys?.p256dh;
  const auth = json.keys?.auth;
  if (!endpoint || !p256dh || !auth) return null;
  const body: PushSubscriptionRequest = { endpoint, keys: { p256dh, auth }, platform };
  const ua = userAgent.slice(0, USER_AGENT_MAX);
  if (ua) body.userAgent = ua;
  if (oldEndpoint && oldEndpoint !== endpoint) body.oldEndpoint = oldEndpoint;
  return body;
}

// ── The "asking" moment (shared by the page banner and the prompt) ────────────────────────────────────────────────

let asking = false;
const askingListeners = new Set<() => void>();

export function isAsking(): boolean {
  return asking;
}

export function subscribeAsking(listener: () => void): () => void {
  askingListeners.add(listener);
  return () => {
    askingListeners.delete(listener);
  };
}

function setAsking(next: boolean): void {
  if (asking === next) return;
  asking = next;
  for (const l of askingListeners) l();
}

// ── Browser side ───────────────────────────────────────────────────────────────────────────────────────────────────

/** The page's service-worker registration, waiting up to `timeoutMs` for P11's registration; null without one. */
export async function currentRegistration(timeoutMs = SW_READY_TIMEOUT_MS): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return null;
  const now = await navigator.serviceWorker.getRegistration().catch(() => undefined);
  if (now) return now;
  if (timeoutMs <= 0) return null;
  return Promise.race([
    navigator.serviceWorker.ready.catch(() => null),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs)),
  ]);
}

/** This browser's subscription and its endpoint hash (null when there is none). */
export async function browserSubscription(timeoutMs = 0): Promise<{ sub: PushSubscription; hash: string } | null> {
  const reg = await currentRegistration(timeoutMs);
  if (!reg || !("pushManager" in reg)) return null;
  const sub = await reg.pushManager.getSubscription().catch(() => null);
  if (!sub) return null;
  return { sub, hash: await endpointHashOf(sub.endpoint) };
}

/** Asks for permission (the browser's own dialog); "default" = the member closed it without choosing. */
export async function requestPermission(): Promise<NotificationPermission> {
  if (typeof Notification === "undefined") return "denied";
  setAsking(true);
  try {
    return await Notification.requestPermission();
  } finally {
    setAsking(false);
  }
}

function standaloneNow(): boolean {
  try {
    return window.matchMedia("(display-mode: standalone)").matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
  } catch {
    return false;
  }
}

export type DeviceSubscription = { item: PushSubscriptionItem; nextReminderAt: string | null };

export class PushSetupError extends Error {
  constructor(readonly reason: "no_worker" | "not_configured" | "no_keys") {
    super(`push setup failed: ${reason}`);
    this.name = "PushSetupError";
  }
}

let inFlight: Promise<DeviceSubscription> | null = null;

/**
 * Subscribes this browser (permission must already be granted) and stores it (ME-9b). Returns the list item to put in
 * `qk.push.subscriptions()` and the next reminder time the server computed. Concurrent calls share one attempt: the
 * moment the member answers Allow, the prompt's subscribe and the silent re-subscribe (usePushState) both start, and
 * two subscribes + two ME-9b writes for one device would race.
 */
export function subscribeDevice(vapidPublicKey: string | null, now: Date = new Date()): Promise<DeviceSubscription> {
  if (inFlight) return inFlight;
  const attempt = subscribeOnce(vapidPublicKey, now).finally(() => {
    if (inFlight === attempt) inFlight = null;
  });
  inFlight = attempt;
  return attempt;
}

async function subscribeOnce(vapidPublicKey: string | null, now: Date): Promise<DeviceSubscription> {
  if (!vapidPublicKey) throw new PushSetupError("not_configured");
  const reg = await currentRegistration();
  if (!reg) throw new PushSetupError("no_worker");
  const existing = await reg.pushManager.getSubscription().catch(() => null);
  const sub =
    existing ??
    (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(vapidPublicKey) }));
  const platform = platformOf(navigator.userAgent, navigator.maxTouchPoints ?? 0, standaloneNow());
  const body = subscriptionBody(sub.toJSON() as SubscriptionJson, platform, navigator.userAgent);
  if (!body) throw new PushSetupError("no_keys");
  const { data } = await api(accountPaths.pushSubscriptions, { method: "POST", body });
  const created = data as PushSubscriptionCreated;
  markPushOffHere(localStore(), false);
  return {
    item: {
      id: created.id,
      platform,
      createdAt: now.toISOString(),
      lastSuccessAt: null,
      disabled: false,
      endpointHash: await endpointHashOf(body.endpoint),
    },
    nextReminderAt: created.nextReminderAt,
  };
}

/** "Turn off on this device": the browser forgets the subscription, then the server row goes (ME-10a). */
export async function unsubscribeDevice(id: string): Promise<void> {
  const current = await browserSubscription();
  if (current) await current.sub.unsubscribe().catch(() => false);
  await api(accountPaths.pushSubscription.replace("{id}", encodeURIComponent(id)), { method: "DELETE" });
  // The permission stays granted: remember the choice so the silent re-subscribe does not undo it (push-state.ts).
  markPushOffHere(localStore(), true);
}

function localStore(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** "Send a test" (ME-10b): 202 with the TEST notification's id. */
export async function sendTestPush(id: string): Promise<string> {
  const { data } = await api(accountPaths.pushSubscriptionTest.replace("{id}", encodeURIComponent(id)), { method: "POST" });
  return (data as PushTestData).notificationId;
}

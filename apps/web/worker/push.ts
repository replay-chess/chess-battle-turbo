// Web Push in the service worker (phase-10 plan §7.6; P11's worker/index.ts imports this module for its side effect,
// interface check §0.26). Three listeners, installed only inside a service worker (sw-types.ts `serviceWorkerScope`):
//
//   push                    shows the notification of the worker's payload (`PushPayload` v1: id, kind, title, body,
//                           same-origin url, sig, tag). A payload that cannot be read still shows a notification (a
//                           `userVisibleOnly` push must), pointing at the app's home.
//   notificationclick       closes it, posts the click beacon `{ id, sig }` to /api/push/clicked (ME-18; no cookies),
//                           then focuses a window of this origin and navigates it to the url, or opens one.
//   pushsubscriptionchange  the browser rotated the subscription: subscribe again with the same VAPID key (when the
//                           browser did not hand over the new one) and POST /api/me/push-subscriptions with the session
//                           cookie, `oldEndpoint` = the rotated one (the server replaces that row).
//
// The cores take a scope-shaped object so push.test.ts drives them with a fake ServiceWorkerGlobalScope. No zod here:
// the worker bundle stays small; the payload is checked by hand against the contract's rules.
import { serviceWorkerScope } from "./sw-types";

export const PUSH_ICON = "/icons/icon-192x192.png";
export const PUSH_BADGE = "/icons/icon-72x72.png";
export const FALLBACK_TITLE = "ReplayChess";
export const FALLBACK_BODY = "You have a new notification.";

export type PushData = { id: string; kind: string; title: string; body: string; url: string; sig: string; tag: string | null };

export interface NotificationLike {
  data: unknown;
  close(): void;
}

export interface PushWindowClient {
  url: string;
  focus(): Promise<unknown>;
  navigate(url: string): Promise<unknown>;
}

export interface PushSubscriptionLike {
  endpoint: string;
  options?: { applicationServerKey?: ArrayBuffer | null };
  toJSON(): { endpoint?: string; keys?: Record<string, string> };
}

export interface PushScopeLike {
  location: { origin: string };
  navigator?: { userAgent: string };
  registration: {
    showNotification(title: string, options: NotificationOptions & { renotify?: boolean }): Promise<void>;
    pushManager: { subscribe(options: { userVisibleOnly: boolean; applicationServerKey?: ArrayBuffer | null }): Promise<PushSubscriptionLike> };
  };
  clients: {
    matchAll(options: { type: "window"; includeUncontrolled: boolean }): Promise<PushWindowClient[]>;
    openWindow(url: string): Promise<unknown>;
  };
  fetch(input: string, init?: RequestInit): Promise<Response>;
  addEventListener(type: "push", fn: (e: { data: { json(): unknown } | null; waitUntil(p: Promise<unknown>): void }) => void): void;
  addEventListener(type: "notificationclick", fn: (e: { notification: NotificationLike; waitUntil(p: Promise<unknown>): void }) => void): void;
  addEventListener(
    type: "pushsubscriptionchange",
    fn: (e: { oldSubscription?: PushSubscriptionLike | null; newSubscription?: PushSubscriptionLike | null; waitUntil(p: Promise<unknown>): void }) => void,
  ): void;
}

const REF = /^[A-Za-z0-9_-]{1,64}$/;
const SIG = /^[A-Za-z0-9_-]{16,128}$/;

/** A same-origin path (the contract: `/` then not a second `/`), else null. */
export function safePath(url: unknown): string | null {
  return typeof url === "string" && url.length <= 300 && /^\/(?!\/)/.test(url) && !/[\\\s]/.test(url) ? url : null;
}

/** The worker's payload, or null when it is not a v1 PushPayload. */
export function parsePushData(data: { json(): unknown } | null): PushData | null {
  if (!data) return null;
  let raw: unknown;
  try {
    raw = data.json();
  } catch {
    return null;
  }
  if (!raw || typeof raw !== "object") return null;
  const d = raw as Record<string, unknown>;
  const url = safePath(d.url);
  if (d.v !== 1 || typeof d.id !== "string" || !REF.test(d.id) || typeof d.kind !== "string" || !url) return null;
  if (typeof d.title !== "string" || typeof d.body !== "string" || typeof d.sig !== "string") return null;
  return {
    id: d.id,
    kind: d.kind,
    title: d.title.slice(0, 80),
    body: d.body.slice(0, 240),
    url,
    sig: d.sig,
    tag: typeof d.tag === "string" && d.tag ? d.tag.slice(0, 64) : null,
  };
}

/** `showNotification`'s title and options for a payload (or the fallback for an unreadable one). */
export function notificationFor(d: PushData | null): { title: string; options: NotificationOptions & { renotify?: boolean } } {
  if (!d) return { title: FALLBACK_TITLE, options: { body: FALLBACK_BODY, icon: PUSH_ICON, badge: PUSH_BADGE, data: { url: "/" } } };
  const tag = d.tag ?? d.kind;
  return {
    title: d.title || FALLBACK_TITLE,
    options: {
      body: d.body,
      tag,
      // A second test to the same device must show again; other kinds replace their earlier notification quietly.
      renotify: d.kind === "TEST",
      icon: PUSH_ICON,
      badge: PUSH_BADGE,
      data: { url: d.url, id: d.id, sig: d.sig, kind: d.kind },
    },
  };
}

export async function handlePush(scope: Pick<PushScopeLike, "registration">, data: { json(): unknown } | null): Promise<void> {
  const { title, options } = notificationFor(parsePushData(data));
  await scope.registration.showNotification(title, options);
}

/** The click: beacon (only for a signed notification), then the app window at the url. Returns the url opened. */
export async function handleClick(scope: Pick<PushScopeLike, "location" | "clients" | "fetch">, notification: NotificationLike): Promise<string> {
  notification.close();
  const data = (notification.data ?? {}) as { url?: unknown; id?: unknown; sig?: unknown };
  const url = safePath(data.url) ?? "/";
  if (typeof data.id === "string" && REF.test(data.id) && typeof data.sig === "string" && SIG.test(data.sig)) {
    void scope
      .fetch("/api/push/clicked", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: data.id, sig: data.sig }),
        keepalive: true,
        credentials: "omit",
      })
      .catch(() => undefined);
  }
  const target = new URL(url, scope.location.origin).href;
  const windows = await scope.clients.matchAll({ type: "window", includeUncontrolled: true });
  const same = windows.find((c) => {
    try {
      return new URL(c.url).origin === scope.location.origin;
    } catch {
      return false;
    }
  });
  if (same) {
    await same.focus();
    await same.navigate(target);
  } else {
    await scope.clients.openWindow(target);
  }
  return target;
}

/** The platform a service worker can tell from its user agent (the page's own `ios_pwa`/`desktop` choice is finer). */
export function workerPlatform(ua: string): "ios_pwa" | "android" | "desktop" | "web" {
  if (/iPhone|iPad|iPod/.test(ua)) return "ios_pwa";
  if (/Android/i.test(ua)) return "android";
  if (/Windows|Macintosh|X11|Linux|CrOS/.test(ua)) return "desktop";
  return "web";
}

/** The rotation: the new subscription (handed over or made with the old one's key) stored with `oldEndpoint`. */
export async function handleSubscriptionChange(
  scope: Pick<PushScopeLike, "registration" | "fetch" | "navigator">,
  event: { oldSubscription?: PushSubscriptionLike | null; newSubscription?: PushSubscriptionLike | null },
): Promise<boolean> {
  const old = event.oldSubscription ?? null;
  const next =
    event.newSubscription ??
    (await scope.registration.pushManager
      .subscribe({ userVisibleOnly: true, applicationServerKey: old?.options?.applicationServerKey ?? null })
      .catch(() => null));
  if (!next) return false;
  const json = next.toJSON();
  const endpoint = json.endpoint ?? next.endpoint;
  const p256dh = json.keys?.p256dh;
  const auth = json.keys?.auth;
  if (!endpoint || !p256dh || !auth) return false;
  const ua = scope.navigator?.userAgent ?? "";
  const body: Record<string, unknown> = { endpoint, keys: { p256dh, auth }, platform: workerPlatform(ua) };
  if (ua) body.userAgent = ua.slice(0, 200);
  if (old?.endpoint && old.endpoint !== endpoint) body.oldEndpoint = old.endpoint;
  const res = await scope
    .fetch("/api/me/push-subscriptions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      credentials: "include",
    })
    .catch(() => null);
  return Boolean(res && res.ok);
}

/** Installs the three listeners on a scope (exported for the test; the module calls it inside a worker). */
export function registerPushHandlers(scope: PushScopeLike): void {
  scope.addEventListener("push", (e) => e.waitUntil(handlePush(scope, e.data)));
  scope.addEventListener("notificationclick", (e) => e.waitUntil(handleClick(scope, e.notification)));
  scope.addEventListener("pushsubscriptionchange", (e) => e.waitUntil(handleSubscriptionChange(scope, e)));
}

const scope = serviceWorkerScope();
if (scope) registerPushHandlers(scope as unknown as PushScopeLike);

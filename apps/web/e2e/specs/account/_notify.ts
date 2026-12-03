// Shared helpers of the Notifications specs (phase-10 plan §12.5 notifications, notif-prompt, reminders).
//
// The browser's push service is the only outside party here, so it is the only fake: an init script replaces
// `PushManager.prototype.subscribe/getSubscription` with a subscription whose endpoint and keys the spec chooses
// (kept in sessionStorage so it survives reloads; `unsubscribe()` forgets it). Everything behind it is the product:
// the page POSTs it to ME-9b, the worker sends to it. Two kinds of endpoint:
//   - an https endpoint on `push.invalid` (RFC 6761: never resolves) with a real P-256 key, for the UI's own
//     subscribe → ME-9b path (the contract accepts https only);
//   - the local push sink (`POST /api/dev/push-sink/new`, DEV-3): the product's upsert stores the sink's http loopback
//     endpoint for the member, and the page is told that this browser holds it, so "Send a test" goes through ME-10b,
//     the worker's web-push (VAPID + aes128gcm) and lands in the sink, which decrypts it.
import { createECDH, randomBytes } from "node:crypto";
import type { APIRequestContext, BrowserContext, Page } from "@playwright/test";
import { expect } from "@playwright/test";
import { withE2eDb } from "../../fixtures/db";
import { TOKEN_HEADER } from "../../fixtures/time";

export type FakeSub = { endpoint: string; p256dh: string; auth: string };

/** A browser-like subscription with a real P-256 key on a host that never resolves. */
export function invalidHostSubscription(): FakeSub {
  const ecdh = createECDH("prime256v1");
  ecdh.generateKeys();
  return {
    endpoint: `https://push.invalid/wp3b/${randomBytes(12).toString("base64url")}`,
    p256dh: ecdh.getPublicKey().toString("base64url"),
    auth: randomBytes(16).toString("base64url"),
  };
}

/**
 * The member answers Allow in the browser's permission dialog: the page sees `Notification.permission` "default" until
 * it calls `Notification.requestPermission()`, which resolves "granted" and keeps it for the tab (reloads included).
 * The context-level grant is real (the service worker may show notifications). The page-level mirror is needed because
 * Playwright's headless Chromium (the headless shell) records a grant (`navigator.permissions` answers "granted") but
 * keeps `Notification.permission` at "denied" (probed by INTEGRATE-3, Playwright 1.58); and a page that already sees
 * "granted" before asking subscribes silently (plan §5.2 "Silent re-subscribe"), so the ask flow needs "default" first.
 */
export async function grantNotifications(context: BrowserContext, origin: string | undefined): Promise<void> {
  await context.grantPermissions(["notifications"], origin ? { origin } : undefined);
  await context.addInitScript(() => {
    if (typeof Notification === "undefined") return;
    const KEY = "e2e:notification-permission";
    Object.defineProperty(Notification, "permission", {
      configurable: true,
      get: () => (sessionStorage.getItem(KEY) === "granted" ? "granted" : "default"),
    });
    Notification.requestPermission = async () => {
      sessionStorage.setItem(KEY, "granted");
      return "granted";
    };
  });
}

/**
 * Empties the member's ME-9b and ME-10b windows (`push` 10 an hour, `push-test`; per user, durable): a pool user leased
 * again within the hour
 * (a re-run, the next spec on the same slot) would otherwise start at the limit and get 429.
 */
export async function resetPushWindow(email: string): Promise<void> {
  await withE2eDb(async (db) => {
    const rows = await db.$queryRaw<{ clerk: string | null }[]>`SELECT "googleId" AS clerk FROM users WHERE lower(email) = lower(${email})`;
    const clerk = rows[0]?.clerk;
    if (!clerk) return;
    const keys = [`rl:push:c:${clerk}`, `rl:push-test:c:${clerk}`];
    await db.$executeRaw`DELETE FROM rate_limit_windows WHERE key = ANY(${keys})`;
    await db.$executeRaw`DELETE FROM rate_limit_buckets WHERE key = ANY(${keys})`;
  });
}

/** Installs the fake push service. `next` is what `subscribe()` will hand out; nothing is subscribed at first. */
export async function installFakePushService(context: BrowserContext, next: FakeSub): Promise<void> {
  await context.addInitScript((sub: FakeSub) => {
    const KEY = "wp3b:push-sub";
    const NEXT = "wp3b:push-next";
    if (!sessionStorage.getItem(NEXT)) sessionStorage.setItem(NEXT, JSON.stringify(sub));
    const make = (s: FakeSub) => ({
      endpoint: s.endpoint,
      expirationTime: null,
      options: { userVisibleOnly: true, applicationServerKey: null },
      getKey: () => null,
      toJSON: () => ({ endpoint: s.endpoint, expirationTime: null, keys: { p256dh: s.p256dh, auth: s.auth } }),
      unsubscribe: async () => {
        sessionStorage.removeItem(KEY);
        return true;
      },
    });
    const w = window as unknown as { PushManager?: { prototype: Record<string, unknown> }; __wp3bSubscribeCalls?: number };
    if (!w.PushManager) return;
    w.__wp3bSubscribeCalls = 0;
    w.PushManager.prototype.getSubscription = async function () {
      const raw = sessionStorage.getItem(KEY);
      return raw ? make(JSON.parse(raw) as FakeSub) : null;
    };
    w.PushManager.prototype.subscribe = async function () {
      w.__wp3bSubscribeCalls = (w.__wp3bSubscribeCalls ?? 0) + 1;
      const s = sessionStorage.getItem(NEXT)!;
      sessionStorage.setItem(KEY, s);
      return make(JSON.parse(s) as FakeSub);
    };
  }, next);
}

/** Tells the fake push service that this browser now holds `sub` (after a reload the page sees it). */
export async function holdSubscription(page: Page, sub: FakeSub): Promise<void> {
  await page.evaluate((s) => {
    sessionStorage.setItem("wp3b:push-sub", JSON.stringify(s));
    sessionStorage.setItem("wp3b:push-next", JSON.stringify(s));
  }, sub);
}

function token(): string {
  const t = process.env.E2E_TEST_TOKEN;
  if (!t) throw new Error("E2E_TEST_TOKEN is not set (the push sink and notification hooks need it)");
  return t;
}

/** DEV-3: a sink subscription for the signed-in member (stored through the product's upsert). */
export async function createPushSink(request: APIRequestContext): Promise<{ token: string; id: string }> {
  const res = await request.post("/api/dev/push-sink/new", { headers: { [TOKEN_HEADER]: token() } });
  expect(res.status(), await res.text()).toBe(201);
  return ((await res.json()) as { data: { token: string; id: string } }).data;
}

/** What the sink received (decrypted payloads). */
export async function sinkMessages(request: APIRequestContext, sinkToken: string): Promise<{ payload: unknown }[]> {
  const res = await request.get(`/api/dev/push-sink/${sinkToken}`, { headers: { [TOKEN_HEADER]: token() } });
  expect(res.status()).toBe(200);
  return ((await res.json()) as { data: { items: { payload: unknown }[] } }).data.items;
}

export type NotificationRow = { id: string; kind: string; title: string; body: string; pushStatus: string; emailStatus: string };

/** DEV-4: the member's notification rows of one kind, newest first. */
export async function notificationRows(request: APIRequestContext, kind: string): Promise<NotificationRow[]> {
  const res = await request.get(`/api/dev/notifications?kind=${kind}`, { headers: { [TOKEN_HEADER]: token() } });
  expect(res.status()).toBe(200);
  return ((await res.json()) as { data: { items: NotificationRow[] } }).data.items;
}

/** Opens Settings › Notifications and waits until the push banner left its first-frame `pending` state. */
export async function openNotifications(page: Page, path = "/settings/notifications"): Promise<void> {
  await page.goto(path, { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("settings-section-notifications")).toBeVisible({ timeout: 60_000 });
  await expect(page.locator("html")).toHaveAttribute("data-prefs-ready", "", { timeout: 30_000 });
  await expect(page.getByTestId("push-banner")).not.toHaveAttribute("data-state", "pending", { timeout: 20_000 });
}

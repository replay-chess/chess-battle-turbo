// Settings › Notifications (phase-10 plan §4.10, §5.2, §12.5 `notifications.spec.ts`): every banner state from a real
// browser — permission granted (Enable push → prompt → ME-9b row → enabled; "Send a test" → ME-10b → the worker's
// web-push → the local push sink), denied (Check again), iOS Safari outside the Home Screen app (`ios_install`, Show
// me how → P11's iOS steps), a browser without push (`unsupported`); channel switches and quiet hours write the synced
// preferences; "Tournament starting" follows P12's `tournaments-v3` and "New tournaments" stays hidden; the Install app row
// follows P11's eligibility; the service worker shows a delivered push (Chromium's DevTools push delivery).
// Data: pool user leased to `p10-notify` (Asia/Kolkata, default channels, no device, no notification); rows read
// through the product's hooks (DEV-3/DEV-4) and the e2e DB fixture. The browser's push service is the only fake
// (_notify.ts).
import { devices, mergeTests, type Page } from "@playwright/test";
import { expect, signIn, test as authTest } from "../../fixtures/auth";
import { withE2eDb } from "../../fixtures/db";
import { test as leaseTest } from "../../fixtures/lease";
import { test as telemetryTest } from "../../fixtures/telemetry";
import { createPushSink, grantNotifications, holdSubscription, resetPushWindow, installFakePushService, invalidHostSubscription, notificationRows, openNotifications, sinkMessages } from "./_notify";
import { P10 } from "./_settings";

const test = mergeTests(authTest, leaseTest, telemetryTest);

async function deviceRows(email: string): Promise<{ endpoint: string; platform: string }[]> {
  return withE2eDb((db) =>
    db.$queryRaw<{ endpoint: string; platform: string }[]>`
      SELECT p.endpoint, p.platform::text AS platform FROM push_subscriptions p JOIN users u ON u.id = p."userId" WHERE u.email = ${email}`,
  );
}

async function storedNotifications(email: string): Promise<Record<string, unknown>> {
  return withE2eDb(async (db) => {
    const rows = await db.$queryRaw<{ n: Record<string, unknown> | null }[]>`
      SELECT s.prefs->'notifications' AS n FROM user_settings s JOIN users u ON u.id = s."userId" WHERE u.email = ${email}`;
    return rows[0]?.n ?? {};
  });
}

const settled = (page: Page) => expect(page.getByTestId("settings-save-pill")).toHaveAttribute("data-state", "saved", { timeout: 15_000 });

test.describe("settings notifications", { tag: [P10, "@smoke"] }, () => {
  test.describe.configure({ mode: "serial" });

  test.describe("Chromium", () => {
    test.skip(({ browserName }) => browserName !== "chromium", "Chromium permission flows; WebKit iPhone below");

    test(
      "granted: Enable push → enabled (ME-9b row) → Send a test reaches the push sink; channels, quiet hours, Turn off",
      { tag: ["@state:V4SettingsNotifications.push_off", "@state:V4SettingsNotifications.enabled", "@state:V3NotifPrompt.ask"] },
      async ({ page, context, leasePersona, telemetry, baseURL }) => {
        test.setTimeout(240_000);
        const me = await leasePersona("p10-notify");
        await resetPushWindow(me.email);
        const fake = invalidHostSubscription();
        await grantNotifications(context, baseURL);
        await installFakePushService(context, fake);
        await signIn(page, me.email, "", { landing: "/settings/notifications" });
        await openNotifications(page);

        await expect(page.getByTestId("push-banner")).toHaveAttribute("data-state", "push_off");
        await expect(page.getByTestId("channel-mistakes_due-push")).toHaveAttribute("aria-disabled", "true");
        await expect(page.getByTestId("reminder-zone")).toContainText("In Asia/Kolkata");
        // P12 (D12-19): "Tournament starting" follows the viewer's server-evaluated `tournaments-v3`; "New tournaments" is
        // never shown (tournament-rows.ts).
        const tournamentsOn = await page.evaluate(async () => {
          const body = (await (await fetch("/api/me")).json()) as { data?: { flags?: Record<string, boolean> } };
          return body.data?.flags?.["tournaments-v3"] === true;
        });
        await expect(page.getByTestId("channel-row-tournament_new")).toHaveCount(0);
        await expect(page.getByTestId("channel-row-tournament_start")).toHaveCount(tournamentsOn ? 1 : 0);

        await page.getByTestId("push-enable").click();
        await expect(page).toHaveURL(/[?&]modal=notif-prompt/);
        const prompt = page.getByTestId("notif-prompt-body");
        await expect(prompt).toHaveAttribute("data-state", "ask");
        await expect(page.getByRole("dialog", { name: "Get a Nudge When Mistakes Are Due" })).toBeVisible();
        const created = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/me/push-subscriptions" && r.request().method() === "POST");
        await page.getByTestId("prompt-turn-on").click();
        expect((await created).status()).toBe(201);
        await expect(page.getByText(/Reminders are on\. Next one (today|tomorrow) at 19:00\./)).toBeVisible();
        await expect(page).not.toHaveURL(/modal=notif-prompt/);
        await expect(page.getByTestId("push-banner")).toHaveAttribute("data-state", "enabled");
        await telemetry.expect("notif_prompt_shown", { entry: "settings" }, { source: "client" });
        await telemetry.expect("push_permission_result", { result: "granted" }, { source: "client", count: 1 });
        // The platform is read from the browser's user agent (a phone project runs an Android Chrome UA).
        const platform = /Android/.test(await page.evaluate(() => navigator.userAgent)) ? "android" : "desktop";
        expect(await deviceRows(me.email)).toEqual([{ endpoint: fake.endpoint, platform }]);

        // Channels and quiet hours: synced preference leaves (one PATCH per flush).
        await expect(page.getByTestId("channel-mistakes_due-push")).toHaveAttribute("aria-checked", "true");
        await page.getByTestId("channel-challenge-push").click();
        await page.getByTestId("channel-product_news-email").click();
        await page.getByTestId("quiet-hours").click();
        await settled(page);
        await expect
          .poll(async () => storedNotifications(me.email), { timeout: 15_000 })
          .toMatchObject({ channels: { challenge: { push: false }, product_news: { email: true } }, quietHours: { enabled: false } });
        await telemetry.expect("notification_channel_changed", { kind: "challenge", channel: "push", on: false }, { source: "client", count: 1 });

        // "Send a test" to a device whose push service is the local sink.
        const sink = await createPushSink(page.request);
        await holdSubscription(page, { endpoint: `${new URL(page.url()).origin}/api/dev/push-sink/${sink.token}`, p256dh: "unused", auth: "unused" });
        await openNotifications(page);
        await expect(page.getByTestId("push-banner")).toHaveAttribute("data-state", "enabled");
        const test202 = page.waitForResponse((r) => /\/api\/me\/push-subscriptions\/[^/]+\/test$/.test(new URL(r.url()).pathname));
        await page.getByTestId("push-send-test").click();
        expect((await test202).status()).toBe(202);
        await expect(page.getByText("Test sent. It should arrive in a few seconds.")).toBeVisible();
        await expect.poll(async () => (await notificationRows(page.request, "TEST"))[0]?.pushStatus, { timeout: 60_000 }).toBe("SENT");
        const received = await sinkMessages(page.request, sink.token);
        expect(received.length).toBeGreaterThanOrEqual(1);
        expect(received[0]!.payload).toMatchObject({ v: 1, kind: "TEST", url: expect.stringMatching(/^\//) });

        // Turn off on this device: the browser forgets it and the sink row goes.
        await page.getByTestId("push-turn-off").click();
        await expect(page.getByTestId("push-banner")).toHaveAttribute("data-state", "push_off");
        await expect.poll(async () => (await deviceRows(me.email)).map((r) => r.endpoint)).toEqual([fake.endpoint]);
      },
    );

    test("denied: the blocked banner, Check again, push switches disabled; the prompt opens on its steps", { tag: ["@state:V4SettingsNotifications.denied", "@state:V3NotifPrompt.denied"] }, async ({ page, context, leasePersona }) => {
      test.setTimeout(180_000);
      const me = await leasePersona("p10-notify");
      await context.addInitScript(() => {
        Object.defineProperty(Notification, "permission", { configurable: true, get: () => "denied" });
        Notification.requestPermission = async () => "denied";
      });
      await signIn(page, me.email, "", { landing: "/settings/notifications" });
      await openNotifications(page);
      await expect(page.getByTestId("push-banner")).toHaveAttribute("data-state", "denied");
      await expect(page.getByTestId("push-banner")).toContainText("Your browser blocked notifications for ReplayChess.");
      const pushSwitch = page.getByTestId("channel-review_ready-push");
      await expect(pushSwitch).toHaveAttribute("aria-disabled", "true");
      await expect(pushSwitch).toHaveAttribute("aria-describedby", "push-banner-text");
      await page.getByTestId("push-check-again").click();
      await expect(page.getByTestId("push-banner")).toHaveAttribute("data-state", "denied");

      await openNotifications(page, "/settings/notifications?modal=notif-prompt");
      await expect(page.getByTestId("notif-prompt-body")).toHaveAttribute("data-state", "denied");
      await expect(page.getByRole("dialog", { name: "Notifications Are Blocked" })).toBeVisible();
      await page.getByTestId("prompt-recheck").click();
      await expect(page.getByTestId("prompt-still-blocked")).toBeVisible();
      await page.getByTestId("prompt-done").click();
      await expect(page).not.toHaveURL(/modal=notif-prompt/);
    });

    test("unsupported: a browser without PushManager; the Install app row follows P11's eligibility", async ({ page, context, leasePersona }) => {
      test.setTimeout(180_000);
      const me = await leasePersona("p10-notify");
      await context.addInitScript(() => {
        delete (window as unknown as { PushManager?: unknown }).PushManager;
      });
      await signIn(page, me.email, "", { landing: "/settings/notifications" });
      await openNotifications(page);
      await expect(page.getByTestId("push-banner")).toHaveAttribute("data-state", "unsupported");
      await expect(page.getByTestId("push-banner")).toContainText("This browser can't receive push. Email still works.");
      // Email switches still work without push.
      await expect(page.getByTestId("channel-weekly_progress-email")).toHaveAttribute("aria-checked", "true");

      await expect(page.getByTestId("install-app-row")).toHaveCount(0);
      await page.evaluate(() => {
        const e = new Event("beforeinstallprompt", { cancelable: true }) as Event & { prompt: () => Promise<void>; userChoice: Promise<unknown> };
        e.prompt = async () => undefined;
        e.userChoice = new Promise(() => undefined);
        window.dispatchEvent(e);
      });
      await expect(page.getByTestId("install-app-row")).toBeVisible();
      await page.getByTestId("install-app").click();
      await expect(page.getByRole("dialog", { name: "Install ReplayChess" })).toBeVisible();
    });

    test("the service worker shows a delivered push with its click data @prod-build", async ({ page, context, leasePersona, baseURL }) => {
      test.setTimeout(180_000);
      const me = await leasePersona("p10-notify");
      await grantNotifications(context, baseURL);
      await signIn(page, me.email, "", { landing: "/settings/notifications" });
      await openNotifications(page);
      const scope = await page.evaluate(async () => (await navigator.serviceWorker.ready).scope);
      const cdp = await context.newCDPSession(page);
      const registrations: { registrationId: string; scopeURL: string }[] = [];
      cdp.on("ServiceWorker.workerRegistrationUpdated", (e: { registrations: { registrationId: string; scopeURL: string }[] }) => registrations.push(...e.registrations));
      await cdp.send("ServiceWorker.enable");
      await expect.poll(() => registrations.find((r) => r.scopeURL === scope)?.registrationId ?? null).not.toBeNull();
      const registrationId = registrations.find((r) => r.scopeURL === scope)!.registrationId;
      // The notification surface is the browser's (an outside party). Playwright's headless Chromium (the headless shell,
      // locally and in CI) has none: the worker's Notification.permission stays "denied" whatever the context grants
      // and showNotification rejects (probed by INTEGRATE-3). There the display call is recorded inside the product's
      // own service worker instead; a browser that can show notifications is read back with getNotifications().
      const sw = context.serviceWorkers().find((w) => w.url().startsWith(new URL(scope).origin)) ?? (await context.waitForEvent("serviceworker"));
      const canShow = await sw.evaluate(() => (self as unknown as { Notification?: { permission: string } }).Notification?.permission === "granted");
      if (!canShow) {
        await sw.evaluate(() => {
          const shown: { title: string; body?: string; tag?: string; data?: unknown }[] = [];
          (self as unknown as { __e2eShown: typeof shown }).__e2eShown = shown;
          ServiceWorkerRegistration.prototype.showNotification = async function (title: string, options?: NotificationOptions) {
            shown.push({ title, body: options?.body, tag: options?.tag, data: options?.data as unknown });
          };
        });
      }
      const payload = { v: 1, id: "ntf_e2eWp3b01", kind: "MISTAKES_DUE", title: "ReplayChess", body: "3 mistakes are due. About 2 minutes.", url: "/train", sig: "e2eSignatureNotChecked01", tag: "mistakes" };
      await cdp.send("ServiceWorker.deliverPushMessage", { origin: new URL(scope).origin, registrationId, data: JSON.stringify(payload) });
      await expect
        .poll(
          () =>
            canShow
              ? page.evaluate(async () => {
                  const reg = await navigator.serviceWorker.ready;
                  return (await reg.getNotifications()).map((n) => ({ title: n.title, body: n.body, tag: n.tag, data: n.data as unknown }));
                })
              : sw.evaluate(() => (self as unknown as { __e2eShown: unknown[] }).__e2eShown),
          { timeout: 15_000 },
        )
        .toEqual([{ title: "ReplayChess", body: payload.body, tag: "mistakes", data: { url: "/train", id: payload.id, sig: payload.sig, kind: "MISTAKES_DUE" } }]);
    });
  });

  test.describe("iPhone Safari (not installed)", () => {
    const { defaultBrowserType: _browser, ...iphone } = devices["iPhone 15"];
    void _browser;
    test.use(iphone);

    test("ios_install: install first; Show me how opens P11's iOS steps", { tag: ["@state:V4SettingsNotifications.ios_install"] }, async ({ page, leasePersona }) => {
      test.setTimeout(180_000);
      const me = await leasePersona("p10-notify");
      await signIn(page, me.email, "", { landing: "/settings/notifications" });
      await openNotifications(page);
      await expect(page.getByTestId("push-banner")).toHaveAttribute("data-state", "ios_install");
      await expect(page.getByTestId("push-banner")).toContainText("On iPhone, install ReplayChess first.");
      await expect(page.getByTestId("channel-mistakes_due-push")).toHaveAttribute("aria-disabled", "true");
      await page.getByTestId("push-show-how").click();
      await expect(page.getByRole("dialog", { name: "Add ReplayChess to Your Home Screen" })).toBeVisible();
    });
  });
});

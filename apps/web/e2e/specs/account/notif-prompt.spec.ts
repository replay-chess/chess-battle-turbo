// The notification pre-permission prompt (phase-10 plan §4.11, §12.5 `notif-prompt.spec.ts`): from Settings ›
// Notifications, ask → Turn on → waiting (the browser's own dialog held open by the spec; the page banner says
// `asking`) → granted: the dialog closes, the toast names the next reminder time, the prompt's toggles are stored in
// the same flush as the subscription. "Not now" closes it and sets the 30-day dismissal in rc:dismissed:v1; Back
// closes it too (URL-addressable `?modal=notif-prompt`).
// Data: pool user leased to `p10-notify` (Asia/Kolkata, reminder 19:00, no device); the push service is the only fake.
import { mergeTests } from "@playwright/test";
import { expect, signIn, test as authTest } from "../../fixtures/auth";
import { withE2eDb } from "../../fixtures/db";
import { test as leaseTest } from "../../fixtures/lease";
import { grantNotifications, installFakePushService, invalidHostSubscription, openNotifications, resetPushWindow } from "./_notify";
import { P10 } from "./_settings";

const test = mergeTests(authTest, leaseTest);

test.describe("notification prompt", { tag: [P10, "@state:V3NotifPrompt.ask", "@state:V3NotifPrompt.waiting", "@state:V3NotifPrompt.granted"] }, () => {
  test.describe.configure({ mode: "serial" });
  test.skip(({ browserName }) => browserName !== "chromium", "permission flows need Chromium's permission control");

  test("ask → waiting → granted toast with the next reminder; the toggles are stored", async ({ page, context, leasePersona, baseURL }) => {
    test.setTimeout(240_000);
    const me = await leasePersona("p10-notify");
    await resetPushWindow(me.email);
    await grantNotifications(context, baseURL);
    await installFakePushService(context, invalidHostSubscription());
    // The browser's permission dialog stays open until the spec answers it.
    await context.addInitScript(() => {
      const real = Notification.requestPermission.bind(Notification);
      const w = window as unknown as { __wp3bAnswer?: () => void };
      Notification.requestPermission = () =>
        new Promise((resolve) => {
          w.__wp3bAnswer = () => void real().then(resolve);
        });
    });
    await signIn(page, me.email, "", { landing: "/settings/notifications" });
    await openNotifications(page);
    await page.getByTestId("push-enable").click();
    const body = page.getByTestId("notif-prompt-body");
    await expect(body).toHaveAttribute("data-state", "ask");
    await expect(body).toContainText("One reminder a day at most, plus the things you pick.");
    await expect(page.getByTestId("prompt-daily")).toHaveAttribute("aria-checked", "true");
    await expect(page.getByTestId("prompt-challenge")).toHaveAttribute("aria-checked", "true");
    // P12 (D12-19; verify-1 tests-quality finding 5): the "Tournament starts" toggle follows the viewer's server-evaluated
    // `tournaments-v3` (tournament-rows.ts); when shown it starts from the stored channel and its change is stored below.
    const tournamentsOn = await page.evaluate(async () => {
      const res = (await (await fetch("/api/me")).json()) as { data?: { flags?: Record<string, boolean> } };
      return res.data?.flags?.["tournaments-v3"] === true;
    });
    await expect(page.getByTestId("prompt-tournament")).toHaveCount(tournamentsOn ? 1 : 0);
    if (tournamentsOn) {
      // It starts from the member's stored channel (on by default) and its value is stored: turned off here.
      await expect(page.getByTestId("prompt-tournament")).toHaveAttribute("aria-checked", "true");
      await page.getByTestId("prompt-tournament").click();
      await expect(page.getByTestId("prompt-tournament")).toHaveAttribute("aria-checked", "false");
    }
    await page.getByTestId("prompt-challenge").click();

    await page.getByTestId("prompt-turn-on").click();
    await expect(body).toHaveAttribute("data-state", "waiting");
    await expect(page.getByTestId("prompt-turn-on")).toHaveAttribute("aria-busy", "true");
    await expect(body).toContainText("Choose Allow in the box your browser just opened, near the address bar.");
    await expect(page.getByTestId("push-banner")).toHaveAttribute("data-state", "asking");

    await page.evaluate(() => (window as unknown as { __wp3bAnswer: () => void }).__wp3bAnswer());
    await expect(page.getByText(/Reminders are on\. Next one (today|tomorrow) at 19:00\./)).toBeVisible();
    await expect(page.getByTestId("notif-prompt")).toHaveCount(0);
    await expect(page.getByTestId("push-banner")).toHaveAttribute("data-state", "enabled");
    await expect(page.getByTestId("channel-challenge-push")).toHaveAttribute("aria-checked", "false");
    await expect(page.getByTestId("settings-save-pill")).toHaveAttribute("data-state", "saved", { timeout: 15_000 });
    const stored = await withE2eDb(async (db) => {
      const rows = await db.$queryRaw<{ c: { push: boolean } | null; t: { push: boolean } | null }[]>`
        SELECT s.prefs->'notifications'->'channels'->'challenge' AS c, s.prefs->'notifications'->'channels'->'tournament_start' AS t
          FROM user_settings s JOIN users u ON u.id = s."userId" WHERE u.email = ${me.email}`;
      return rows[0] ?? null;
    });
    expect(stored?.c).toMatchObject({ push: false });
    if (tournamentsOn) expect(stored?.t).toMatchObject({ push: false });
  });

  test("Not now closes it and snoozes the prompt for 30 days; Back closes it", { tag: ["@state:V3NotifPrompt.ask"] }, async ({ page, context, leasePersona, baseURL }) => {
    test.setTimeout(180_000);
    const me = await leasePersona("p10-notify");
    // P12 (verify-2 tests-quality 6): the stored "Tournament starts" push is OFF before the prompt opens, so the toggle
    // must start off; a toggle that always starts on (the mirror of the bug FIX-1 found) fails here.
    const stored = await withE2eDb((db) =>
      db.$executeRawUnsafe(
        `UPDATE user_settings s SET prefs = jsonb_set(
            jsonb_set(jsonb_set(COALESCE(s.prefs, '{}'::jsonb), '{notifications}', COALESCE(s.prefs->'notifications', '{}'::jsonb)),
                      '{notifications,channels}', COALESCE(s.prefs->'notifications'->'channels', '{}'::jsonb)),
            '{notifications,channels,tournament_start}',
            COALESCE(s.prefs->'notifications'->'channels'->'tournament_start', '{}'::jsonb) || '{"push": false}'::jsonb)
          FROM users u WHERE u.id = s."userId" AND lower(u.email) = lower($1)`,
        me.email,
      ),
    );
    expect(stored, "the persona has its settings row").toBe(1);
    // The member has not answered the browser yet (permission "default"; never asked in this test).
    await grantNotifications(context, baseURL);
    await signIn(page, me.email, "", { landing: "/settings/notifications" });
    await openNotifications(page);
    await page.getByTestId("push-enable").click();
    await expect(page.getByTestId("notif-prompt-body")).toHaveAttribute("data-state", "ask");
    const tournamentsOn = await page.evaluate(async () => {
      const res = (await (await fetch("/api/me")).json()) as { data?: { flags?: Record<string, boolean> } };
      return res.data?.flags?.["tournaments-v3"] === true;
    });
    if (tournamentsOn) await expect(page.getByTestId("prompt-tournament")).toHaveAttribute("aria-checked", "false");
    await page.goBack();
    await expect(page.getByTestId("notif-prompt")).toHaveCount(0);
    await expect(page).toHaveURL(/\/settings\/notifications$/);

    await page.getByTestId("push-enable").click();
    const before = Date.now();
    await page.getByTestId("prompt-not-now").click();
    await expect(page.getByTestId("notif-prompt")).toHaveCount(0);
    await expect(page).not.toHaveURL(/modal=notif-prompt/);
    const until = await page.evaluate(() => (JSON.parse(localStorage.getItem("rc:dismissed:v1") ?? "{}") as { notifPromptSnoozeUntil?: number }).notifPromptSnoozeUntil);
    expect(until).toBeGreaterThanOrEqual(before + 30 * 24 * 3600 * 1000 - 5_000);
    expect(until).toBeLessThanOrEqual(Date.now() + 30 * 24 * 3600 * 1000);
  });
});

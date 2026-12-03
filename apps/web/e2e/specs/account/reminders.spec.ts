// The daily training reminder from Settings (phase-10 plan §1 owner step 9, §7.11 `?debugReminder=1`, §8.11, §12.5
// `reminders.spec.ts`): on this non-production app `?debugReminder=1` adds a "+20 min" time; choosing it saves the
// preference (ME-3b), the one prefs writer recomputes `user_settings."reminderUtcMinute"` and, because the next run is
// within 26 h, upserts that minute's NOTIFY_REMINDERS row (`rem:<UTC date>:<minute>`) at the next instant of it and
// kicks the worker (lib/prefs/reminder-run.server.ts). Without the parameter the option is absent. What the run sends
// (due cards → MISTAKES_DUE → push, quiet-hours deferral) is proven by the worker's int tests on real extracted cards
// (handback-P10-WP3A §3): p10-notify holds no games, so it has no due card to remind about.
// Data: pool user leased to `p10-notify` (Asia/Kolkata); rows read through the e2e DB fixture.
import { mergeTests } from "@playwright/test";
import { expect, signIn, test as authTest } from "../../fixtures/auth";
import { withE2eDb } from "../../fixtures/db";
import { test as leaseTest } from "../../fixtures/lease";
import { openNotifications } from "./_notify";
import { P10 } from "./_settings";

const test = mergeTests(authTest, leaseTest);

test.describe("daily reminder", { tag: [P10] }, () => {
  test.describe.configure({ mode: "serial" });

  test("?debugReminder=1 → +20 min → stored minute and the reminder run 20 minutes ahead", async ({ page, leasePersona }) => {
    test.setTimeout(180_000);
    const me = await leasePersona("p10-notify");
    await signIn(page, me.email, "", { landing: "/settings/notifications" });

    await openNotifications(page);
    await expect(page.getByTestId("reminder-time").locator("option")).toHaveText(["08:00", "13:00", "19:00", "21:30"]);

    await openNotifications(page, "/settings/notifications?debugReminder=1");
    const debug = page.getByTestId("reminder-time").locator("option", { hasText: "+20 min" });
    await expect(debug).toHaveCount(1);
    const value = (await debug.getAttribute("value"))!;
    expect(value).toMatch(/^\d\d:\d\d$/);

    const saved = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/me/preferences" && r.request().method() === "PATCH");
    const chosenAt = Date.now();
    await page.getByTestId("reminder-time").selectOption(value);
    expect((await saved).status()).toBe(200);
    await expect(page.getByTestId("settings-save-pill")).toHaveAttribute("data-state", "saved", { timeout: 15_000 });

    // The local time is 20 minutes ahead (rounded up to the minute): its UTC minute of day is that instant's.
    const target = new Date(Math.ceil((chosenAt + 20 * 60_000) / 60_000) * 60_000);
    const expectedMinute = target.getUTCHours() * 60 + target.getUTCMinutes();
    const row = await withE2eDb(async (db) => {
      const rows = await db.$queryRaw<{ m: number | null; t: string | null }[]>`
        SELECT s."reminderUtcMinute" AS m, s.prefs->'notifications'->>'reminderTime' AS t
          FROM user_settings s JOIN users u ON u.id = s."userId" WHERE u.email = ${me.email}`;
      return rows[0] ?? null;
    });
    expect(row?.t).toBe(value);
    // The option was computed when the page rendered; allow the minute it may have rolled over since.
    expect([expectedMinute, (expectedMinute + 1439) % 1440]).toContain(row?.m);

    const runs = await withE2eDb((db) =>
      db.$queryRaw<{ dedupeKey: string; runAt: Date }[]>`
        SELECT "dedupeKey", "runAt" FROM jobs WHERE kind = 'NOTIFY_REMINDERS' AND "dedupeKey" LIKE ${`rem:%:${row!.m}`} ORDER BY "runAt" DESC LIMIT 1`,
    );
    expect(runs).toHaveLength(1);
    const ahead = runs[0]!.runAt.getTime() - chosenAt;
    expect(ahead).toBeGreaterThan(17 * 60_000);
    expect(ahead).toBeLessThan(22 * 60_000);
  });
});

// Settings › Training (phase-10 plan §4.18, D15, §12.5 settings-training): positions per day 15 → P5's
// `PATCH /api/train/prefs` (W8) → the Train hub's footnote says "Daily cap: 15 reviews."; options above the daily size
// are disabled; a time-zone change (after the member saved notification preferences through ME-3b) recomputes the
// stored reminder minute (read back from user_settings); the weakness scope → TR-12 202 → a second change → the wait.
// Data: pool user leased to `p10-training` (P5's training-profile defaults); rows read through the e2e DB fixture.
import { mergeTests } from "@playwright/test";
import { expect, signIn, test as authTest } from "../../fixtures/auth";
import { withE2eDb } from "../../fixtures/db";
import { test as leaseTest } from "../../fixtures/lease";
import { P10, openSettings } from "./_settings";

const test = mergeTests(authTest, leaseTest);

test.describe("settings training", { tag: [P10, "@state:V4Settings.default"] }, () => {
  test("daily bank → W8 and the Train hub; zone change → reminder minute; scope → TR-12 then the wait", async ({ page, leasePersona }) => {
    test.setTimeout(240_000);
    const me = await leasePersona("p10-training");
    await signIn(page, me.email, "", { landing: "/settings/training" });
    await openSettings(page, "/settings/training");
    await expect(page.getByTestId("settings-section-training")).toBeVisible();

    // The section hydrates after the prefs root; a change before that reaches no handler and nothing is sent (the
    // round-1 red: the PATCH never came and the unbounded wait ran out the test).
    await expect(page.getByTestId("training-cap")).toHaveAttribute("data-hydrated", "", { timeout: 60_000 });
    const patch = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/train/prefs" && r.request().method() === "PATCH", { timeout: 30_000 });
    await page.getByTestId("training-cap").fill("15");
    const res = await patch;
    expect(res.status()).toBe(200);
    expect(((await res.json()) as { data: { bankDailyCap: number } }).data.bankDailyCap).toBe(15);
    await expect(page.getByTestId("settings-save-pill")).toHaveAttribute("data-state", "saved");
    await expect(page.getByTestId("settings-summary-training")).toContainText(/a day/);

    await page.getByTestId("training-cap").fill("5");
    await expect(page.getByTestId("training-new").getByRole("radio", { name: "10" })).toBeDisabled();
    await expect(page.getByTestId("settings-save-pill")).toHaveAttribute("data-state", "saved", { timeout: 10_000 });
    await page.getByTestId("training-cap").fill("15");
    await expect(page.getByTestId("settings-save-pill")).toHaveAttribute("data-state", "saved", { timeout: 10_000 });

    await page.goto("/train", { waitUntil: "domcontentloaded" });
    if ((page.viewportSize()?.width ?? 1440) <= 600) {
      // The phone hub has no footnote row (P5 V3iPhoneTrainHub): the plan the hub renders carries it.
      await expect(page.getByTestId("train-hub")).toBeVisible({ timeout: 60_000 });
      const today = (await (await page.request.get("/api/train/today")).json()) as { data: { plan: { footnote: string } } };
      expect(today.data.plan.footnote).toMatch(/Daily cap: 15 reviews\.$/);
    } else {
      await expect(page.getByText("Daily cap: 15 reviews.")).toBeVisible({ timeout: 60_000 });
    }

    // Notification preferences saved (the derived reminder minute exists), then the zone moves.
    const saved = await page.request.patch("/api/me/preferences", {
      data: { patch: { notifications: { reminderTime: "19:00", channels: { mistakes_due: { push: true } } } }, baseVersion: 0 },
    });
    expect(saved.status()).toBe(200);
    await openSettings(page, "/settings/training");
    const zone = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/train/prefs" && r.request().method() === "PATCH");
    await page.getByTestId("training-zone").selectOption("Asia/Kolkata");
    expect((await zone).status()).toBe(200);
    const minute = await withE2eDb(async (db) => {
      const rows = await db.$queryRaw<{ rem: number }[]>`
        SELECT s."reminderUtcMinute" AS rem FROM user_settings s JOIN users u ON u.id = s."userId" WHERE u.email = ${me.email}`;
      return rows[0]?.rem ?? null;
    });
    expect(minute, "19:00 at +05:30").toBe(810);

    // TR-12 (verify-1 tests-quality 6): the e2e servers turn `weakness` on, so the scope group must render; it is
    // asserted, never skipped when it is missing.
    const scope = page.getByTestId("training-scope-update");
    await expect(page.getByTestId("training-scope-classes")).toBeVisible();
    await page.getByTestId("training-scope-months").getByRole("radio", { name: "3 months" }).click();
    const first = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/train/weakness/recompute");
    await scope.click();
    expect((await first).status()).toBe(202);
    await expect(page.getByTestId("training-scope-updating")).toBeVisible();
    await page.getByTestId("training-scope-months").getByRole("radio", { name: "12 months" }).click();
    const second = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/train/weakness/recompute");
    await scope.click();
    expect((await second).status()).toBe(429);
    await expect(page.getByTestId("training-scope-limited")).toContainText(/You can change this again in \d+ minutes?\./);
  });
});

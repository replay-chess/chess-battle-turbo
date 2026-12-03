// Settings shell (phase-10 plan §4.5, §12.5 settings-shell, §13 WP2.1, D14): every section reachable from the list;
// row summaries follow the stored preferences; the phone drill-in (list → Board → ‹ Back); iPad opens on Board; a
// non-member (R) sees only the Account group and the member sections send them to Settings › Account.
// Data: pool user leased to `p10-profile` (users row, games, prefs written by the persona writer) and letter R.
import { mergeTests } from "@playwright/test";
import { expect, signIn, test as authTest } from "../../fixtures/auth";
import { test as leaseTest } from "../../fixtures/lease";
import { P10, openSettings } from "./_settings";

const test = mergeTests(authTest, leaseTest);

// Leases a persona other spec files lease too (fixtures/users.test.ts: serial mode in all of them).
test.describe.configure({ mode: "serial" });

test.describe("settings shell", { tag: [P10, "@state:V4Settings.default"] }, () => {
  test("list → every member section, summaries from the stored prefs, drill-in on phones", async ({ page, leasePersona }, testInfo) => {
    test.setTimeout(180_000);
    const me = await leasePersona("p10-profile");
    await signIn(page, me.email, "", { landing: "/settings" });
    await openSettings(page);
    const list = page.getByRole("navigation", { name: "Settings sections" });
    await expect(list).toBeVisible();
    for (const key of ["board", "pieces", "sounds", "appearance", "notifications", "account", "connected", "membership"]) {
      await expect(page.getByTestId(`settings-link-${key}`)).toBeVisible();
    }
    await expect(page.getByTestId("settings-summary-board")).toHaveText("Graphite · coordinates inside");
    await expect(page.getByTestId("settings-summary-sounds")).toHaveText(/^Volume \d+%$|^Muted$/);
    await expect(page.getByTestId("settings-summary-appearance")).toHaveText(/Match system|Light|Dark/);

    const phone = testInfo.project.name.includes("iphone") || testInfo.project.name.includes("android") || (page.viewportSize()?.width ?? 1440) <= 600;
    if (!phone) {
      // Desktop: the "All settings" cards; tablet: Board by default.
      await expect(page.getByTestId("settings-overview").or(page.getByTestId("settings-section-board")).first()).toBeVisible();
    } else {
      await expect(page.getByTestId("settings-section-all")).toBeHidden();
    }
    await page.getByTestId("settings-link-board").click();
    await page.waitForURL("**/settings/board");
    await expect(page.getByTestId("settings-section-board")).toBeVisible();
    await expect(page.getByTestId("settings-link-board")).toHaveAttribute("aria-current", "page");
    for (const [key, testId] of [
      ["pieces", "settings-section-pieces"],
      ["sounds", "settings-section-sounds"],
      ["appearance", "settings-section-appearance"],
    ] as const) {
      if (phone) {
        await page.getByTestId("settings-back").click();
        await page.waitForURL(/\/settings$/);
      }
      await page.getByTestId(`settings-link-${key}`).click();
      await page.waitForURL(`**/settings/${key}`);
      await expect(page.getByTestId(testId)).toBeVisible();
    }
    if (phone) {
      await expect(page.getByTestId("settings-list")).toBeHidden();
      await page.getByRole("link", { name: "Back to settings" }).click();
      await page.waitForURL(/\/settings$/);
      await expect(page.getByTestId("settings-list")).toBeVisible();
    }
    // One viewport: the document never scrolls.
    expect(await page.evaluate(() => document.scrollingElement!.scrollHeight <= window.innerHeight + 1)).toBe(true);
  });

  test("non-member (R): only the Account group; member sections → Settings › Account", { tag: "@state:V4Settings.non_member" }, async ({ nonMemberPage: page }) => {
    test.setTimeout(120_000);
    await page.goto("/settings", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("settings-shell")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("settings-link-account")).toBeVisible();
    await expect(page.getByTestId("settings-link-connected")).toBeVisible();
    await expect(page.getByTestId("settings-link-membership")).toBeVisible();
    for (const key of ["board", "pieces", "sounds", "training", "appearance", "notifications"]) {
      await expect(page.getByTestId(`settings-link-${key}`)).toHaveCount(0);
    }
    for (const path of ["/settings/board", "/settings/training"]) {
      await page.goto(path, { waitUntil: "commit" });
      await page.waitForURL("**/settings/account", { timeout: 60_000 });
    }
  });
});

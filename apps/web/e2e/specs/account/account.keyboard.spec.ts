// Keyboard only (phase-10 plan §12.5 account.keyboard, §4.13 A11y, §4.5): from /settings the section list reaches
// Account with Tab + Enter; on Account the Delete account button opens the modal with Enter, the focus starts in the
// confirm field, Tab and Shift+Tab stay inside the dialog (focus trap), typing the exact name enables Delete, Esc
// closes the modal (nothing is deleted) and the focus returns to the Delete account button; the username field opens
// and cancels with the keyboard; Back (‹) returns to the list on a phone-width viewport.
// Data: a pool user leased to `p10-username` (member), rc-p10-dev-pg. Nothing is submitted.
//
// QA additions (plan §12.5 "cancel flow steps (heading receives focus on step change), Games bulk mode (Space, ⌘/Ctrl+A)"):
// on the own profile's Games tab (`p10-profile`: 12 real games) Select turns the rows into checkboxes, Space toggles the
// focused row, Ctrl+A selects every visible row and `/` focuses the search; in Settings › Membership (`p10-paid-monthly`)
// the cancel dialog's step heading takes the focus on each step change (offer → reason) and Esc closes it unchanged.
import { mergeTests } from "@playwright/test";
import { expect, signIn, test as authTest } from "../../fixtures/auth";
import { test as leaseTest } from "../../fixtures/lease";
import { P10, openAccount, personaHandle, userRow } from "./_account";
import { openProfile, userRowByEmail } from "./_profile";
import { openSettings } from "./_settings";

const test = mergeTests(authTest, leaseTest);

test.describe.configure({ mode: "serial" });

test.describe("account keyboard", { tag: [P10] }, () => {
  test("drill-in, the delete modal's focus rules, the username field", async ({ page, leasePersona }) => {
    test.setTimeout(240_000);
    const me = await leasePersona("p10-username");
    const username = personaHandle("p10u", me.pool);
    await signIn(page, me.email, "", { landing: "/home" });

    // Settings list → Account with the keyboard.
    await openSettings(page, "/settings");
    const link = page.locator('nav[aria-label="Settings sections"] a[href="/settings/account"]');
    await link.focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/settings\/account$/);
    await expect(page.getByTestId("account-section")).toBeVisible({ timeout: 60_000 });

    // The delete modal: Enter opens it, the focus starts in the field and stays in the dialog.
    await openAccount(page);
    await page.getByTestId("account-delete-open").focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByTestId("delete-account-dialog");
    await expect(dialog).toBeVisible();
    const input = dialog.getByTestId("delete-account-input");
    await expect(input).toBeFocused();
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press(i % 3 === 2 ? "Shift+Tab" : "Tab");
      expect(await dialog.evaluate((el) => el.contains(document.activeElement)), "the focus stays inside the dialog").toBe(true);
    }
    await input.focus();
    await page.keyboard.type(username);
    await expect(dialog.getByTestId("delete-account-submit")).toBeEnabled();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId("account-delete-open")).toBeFocused();
    expect(await userRow(me.email), "Esc deletes nothing").not.toBeNull();

    // The username field: Enter opens it with the focus in the input; Shift+Tab reaches Cancel (the row's button
    // comes first in the reading order), Enter closes it.
    await page.getByTestId("account-username-change").focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("account-username-input")).toBeFocused();
    await page.keyboard.press("Shift+Tab");
    await expect(page.getByTestId("account-username-cancel")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("account-username-input")).toHaveCount(0);

    // Phone width: the detail's Back (‹) returns to the section list.
    await page.setViewportSize({ width: 390, height: 844 });
    await openAccount(page);
    await page.getByTestId("settings-back").focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/settings$/);
  });

  test("profile Games bulk mode: Space toggles a row, Ctrl+A selects all; regression: games-tab-slash-search (/ focuses the tab's search)", async ({ page, leasePersona }) => {
    test.setTimeout(240_000);
    const me = await leasePersona("p10-profile");
    const row = await userRowByEmail(me.email);
    await signIn(page, me.email, "", { landing: "/settings" });
    await openProfile(page, row!.username!, "?tab=games");
    const rows = page.getByTestId("profile-game-row");
    await expect(rows.first()).toBeVisible({ timeout: 60_000 });
    await page.getByTestId("profile-games-select").focus();
    await page.keyboard.press("Enter");
    const boxes = page.getByTestId("profile-bulk-row");
    await expect(boxes.first()).toBeVisible();
    await boxes.first().focus();
    await page.keyboard.press("Space");
    await expect(boxes.first()).toHaveAttribute("aria-checked", "true");
    await expect(page.getByTestId("profile-bulk-count")).toContainText("1");
    await page.keyboard.press("Space");
    await expect(boxes.first()).toHaveAttribute("aria-checked", "false");
    await page.keyboard.press("Control+A");
    const shown = await boxes.count();
    expect(shown).toBeGreaterThan(1);
    await expect(page.locator('[data-testid="profile-bulk-row"][aria-checked="true"]')).toHaveCount(shown);
    await expect(page.getByTestId("profile-bulk-count")).toContainText(String(shown));
    await page.keyboard.press("/");
    await expect(page.getByTestId("profile-games-search")).toBeFocused();
  });

  test("cancel flow: the step heading takes the focus on each step; Esc closes it unchanged", async ({ page, leasePersona }) => {
    test.setTimeout(180_000);
    const me = await leasePersona("p10-paid-monthly");
    await signIn(page, me.email, "", { landing: "/settings" });
    await openSettings(page, "/settings/membership");
    await expect(page.getByTestId("mb-plan")).toHaveAttribute("data-state", "active", { timeout: 60_000 });
    await page.getByTestId("mb-action-cancel").focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByTestId("mb-cancel-dialog");
    await expect(dialog).toBeVisible();
    await expect(page.getByTestId("mb-cancel-step")).toBeFocused();
    await page.getByTestId("mb-cancel-continue").focus();
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/step=reason/);
    await expect(dialog.locator("h3.mb-step")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
    await expect(page.getByTestId("mb-plan")).toHaveAttribute("data-state", "active");
  });
});

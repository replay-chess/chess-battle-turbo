// The in-game Board settings sheet (phase-10 plan §4.19, D19, §12.5 board-settings-sheet): in a real bot game,
// ⋯ › Board settings opens `?modal=board-settings` over the game (the board stays mounted: desktop/iPad L a non-modal
// panel and a move can still be played; phones a modal bottom sheet); a theme change applies to the live board in the
// same frame; Back closes the sheet and keeps the game; "Always promote to a queen" set in the sheet is a synced leaf
// (read back in Settings). How the game honours premove/auto-queen is board-prefs.spec.ts.
// Data: pool user leased to `p10-profile`; the game is created by POST /api/games (hub CTA).
import { mergeTests } from "@playwright/test";
import { expect, signIn, test as authTest } from "../../fixtures/auth";
import { test as leaseTest } from "../../fixtures/lease";
import { clickBotStart } from "../../fixtures/play-start";
import { P10, htmlAttr } from "./_settings";

const test = mergeTests(authTest, leaseTest);

// Leases a persona other spec files lease too (fixtures/users.test.ts: serial mode in all of them).
test.describe.configure({ mode: "serial" });

test.describe("board settings sheet", { tag: [P10, "@state:V4SettingsBoard.default"] }, () => {
  test("⋯ › Board settings over a live bot game; theme on the live board; Back closes it; auto-queen synced", async ({ page, leasePersona }) => {
    test.setTimeout(300_000);
    const me = await leasePersona("p10-profile");
    await signIn(page, me.email, "", { landing: "/play" });
    await clickBotStart(page);
    await page.waitForURL(/\/game\//, { timeout: 120_000 });
    const board = page.getByTestId("game-board-container");
    await expect(board).toBeVisible({ timeout: 60_000 });
    const gameUrl = page.url();

    const menu = page.getByTestId("game-menu-button").or(page.getByTestId("game-menu-button-bar")).first();
    await menu.click();
    await page.getByTestId("board-settings-menu-item").click();
    await expect(page).toHaveURL(/modal=board-settings/);
    const sheet = page.getByTestId("board-settings-sheet");
    await expect(sheet).toBeVisible();
    await expect(board).toBeAttached();
    const surface = await sheet.getAttribute("data-surface");
    if (surface === "panel") await expect(sheet).toHaveAttribute("aria-modal", "false");
    await expect(sheet.getByTestId("board-orientation")).toHaveCount(0);

    await sheet.getByTestId("board-theme-contrast").click();
    expect(await htmlAttr(page, "data-board-theme")).toBe("contrast");
    await sheet.getByTestId("board-auto-queen").click();
    await expect(sheet.getByTestId("board-settings-footer")).toHaveText("More settings are in Settings after your game.");

    await page.goBack();
    await expect(sheet).toBeHidden();
    expect(page.url().split("?")[0]).toBe(gameUrl.split("?")[0]);
    await expect(board).toBeVisible();
    expect(await htmlAttr(page, "data-board-theme")).toBe("contrast");

    // The synced leaf reached the server (ME-3b) and reads back in Settings.
    await page.goto("/settings/board", { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("board-auto-queen")).toHaveAttribute("aria-checked", "true", { timeout: 30_000 });
  });
});

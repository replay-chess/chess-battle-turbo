// 2026-12-03 staging pass (bc28075a, old m5 / m6), a bot game on the real route:
// - Hint pressed while viewing an earlier move gave no feedback (the `viewing` zone replaces the coach zone and the
//   board shows no marks): it now returns to the live position and shows the hint there.
// - After the ⋯ menu was used with the pointer, the first ↓ reopened the menu (Radix's menu-button key on the
//   focused trigger) instead of jumping to the latest move (plan 4.6.1: ↑/↓ first/latest everywhere outside a widget).
import { expect, test, type Seat } from "../../fixtures/games";
import { clickBotStart } from "../../fixtures/play-start";
import { p2 } from "./tags";

test.describe("bot game keys and hint while viewing", { tag: p2("@local-only") }, () => {
  /** A bot game on the real route, one full move played, the member to move again. Seat K: bot-game.spec.ts counts
   *  `bot_game_started` per user for E (desktop) and G (phone), so this spec must not start bot games as either. */
  async function startAndPlay(seat: (l: "K") => Promise<Seat>): Promise<Seat> {
    const me = await seat("K");
    const page = me.page;
    await clickBotStart(page);
    await page.waitForURL(/\/game\//, { timeout: 120_000 });
    await me.waitPhase("bot", 120_000);
    const color = (await me.color())!;
    const board = page.locator('[data-testid="game-board-container"]');
    await expect(board).toHaveAttribute("data-current-turn", color, { timeout: 60_000 });
    const p0 = await me.ply();
    await me.board.playValidMove(color);
    await me.waitPly(p0 + 2, 60_000);
    await expect(board).toHaveAttribute("data-current-turn", color, { timeout: 60_000 });
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    return me;
  }

  test("Hint pressed while viewing an earlier move returns to live and shows the hint", async ({ seat }) => {
    test.setTimeout(300_000);
    const me = await startAndPlay(seat);
    const page = me.page;
    const viewing = page.getByTestId("zone-viewing");
    const hintLine = page.locator('[data-testid="game-status"], [data-testid="zone-coach"]');
    await page.keyboard.press("ArrowLeft");
    await expect(viewing).toBeVisible();
    await page.locator('[data-testid="hint-button"]:visible, [data-testid="hint-button-bar"]:visible').first().click();
    await expect(viewing).toBeHidden();
    await expect(hintLine.filter({ hasText: /Hint 1 of 2/ }).first()).toBeVisible({ timeout: 90_000 });
    await me.board.resign();
    await expect(page.getByTestId("game-result")).toBeVisible({ timeout: 30_000 });
  });

  test("after a pointer-opened ⋯ menu closes, ↓ on its button jumps to the latest move; Enter still opens it", async ({ seat }) => {
    test.setTimeout(300_000);
    const me = await startAndPlay(seat);
    const page = me.page;
    const viewing = page.getByTestId("zone-viewing");
    const menuButton = page.locator('[data-testid="game-menu-button"]:visible, [data-testid="game-menu-button-bar"]:visible').first();
    await menuButton.click();
    await expect(page.getByRole("menu")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toBeHidden();
    await expect(menuButton).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(viewing).toBeVisible();
    await page.keyboard.press("ArrowDown");
    await expect(viewing).toBeHidden();
    await expect(page.getByRole("menu")).toHaveCount(0);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("menu")).toBeVisible();
    await page.keyboard.press("Escape");
    await me.board.resign();
    await expect(page.getByTestId("game-result")).toBeVisible({ timeout: 30_000 });
  });
});

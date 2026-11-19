// No coach during a live game (phase-07 plan §12.5 `coach-live-game-guard.spec.ts`, §2.2, D11; P2 fair-play rule). @p7
//
// A pool member's live BOT game (created through POST /api/games, as the game page does): the game page renders no
// coach entry (no "Ask the coach", no coach card in the bot zone, no coach top-bar icon), and
// `/review/<live ref>/coach` opens in `not_ready` (the game is not finished, so nothing is analysed) with the composer disabled and no chips.
// A live LEGEND_BOT game cannot be created on this base: POST /api/games answers 400 `mode_not_available` until P8's
// flag (CT/http/games.ts), so the LEGEND_BOT half of the plan's row joins this spec when P8 merges (hand-back
// "cross-phase integration").
import { createBotGame } from "../review/_lib/games";
import { coachDevice, expect, gotoOk, test } from "../../fixtures/coach";

test.describe.configure({ mode: "serial" });

const COACH_ENTRY = '[data-testid*="coach"]:not([data-testid="coach-root"]), a[href*="/coach"]';

test.describe("coach live-game guard on desktop-1440", () => {
  test.use(coachDevice("desktop-1440"));

  test("a live BOT game shows no coach entry; /review/<live>/coach is not_ready @p7", async ({ page, coach }) => {
    test.setTimeout(240_000);
    await coach.lease("coach-fresh");
    const bot = await createBotGame(page);
    await gotoOk(page, `/game/${bot}`);
    await expect(page.locator('[data-testid="game-board-container"]')).toBeVisible({ timeout: 120_000 });
    await page.waitForTimeout(1_500);
    await expect(page.locator(COACH_ENTRY).filter({ visible: true })).toHaveCount(0);

    await gotoOk(page, `/review/${bot}/coach`);
    await expect(page.getByTestId("coach-root")).toHaveAttribute("data-phase", "not_ready", { timeout: 60_000 });
    await expect(page.getByTestId("coach-not-ready")).toBeVisible();
    await expect(page.getByTestId("coach-input").filter({ visible: true }).first()).toBeDisabled();
    await expect(page.locator('[data-testid^="coach-chip-"]:visible')).toHaveCount(0);
  });
});

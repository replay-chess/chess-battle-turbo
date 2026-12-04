// regression: coach-waits-for-skipped-review (2026-12-04 staging pass, tablet 1024×591). The coach page of a game too
// short to review (a legend game resigned after one move) showed a blank board and "The coach can answer once the
// review is ready" for ever: the review never comes (P3 SKIPPED, under ANALYSIS_MIN_PLIES). The coach page now opens
// the review, which shows the board and "This game is too short to review." A live game still opens the coach in
// `not_ready` (coach-live-game-guard.spec.ts).
import { completeBotGame, createBotGame } from "../review/_lib/games";
import { coachDevice, expect, test } from "../../fixtures/coach";

test.describe("coach page of a game too short to review", () => {
  test.use(coachDevice("desktop-1440"));

  test("a two-ply resigned bot game: /review/<ref>/coach opens the review's too-short state, no dead wait @p7", async ({ page, coach }) => {
    test.setTimeout(240_000);
    await coach.lease("coach-fresh");
    const ref = await createBotGame(page);
    await completeBotGame(page, ref, ["e2e4", "e7e5"]);

    await page.goto(`/review/${ref}/coach`, { timeout: 120_000 });
    await page.waitForURL(new RegExp(`/review/${ref}$`), { timeout: 60_000 });
    await expect(page.getByText("This game is too short to review.").first()).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("coach-not-ready")).toHaveCount(0);
  });
});

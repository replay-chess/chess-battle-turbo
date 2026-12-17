// One board size on the REAL pages at 1024 widths (fix-r6; staging pass 6065f6db A4 / m5 and coach run 8 "Part 3"):
// the lesson board was 449 / 536 / 581 px against the game board's 494 / 581 / 590 at 1024 × 600 / 723 / 768, and the
// review board 554 against 581 at 1024 × 723. The demo-route spec (e2e/devices/layout/staging-r5.spec.ts) passed: the
// demo shell has no sub-navigation strip, the real (app) shell shows one in rail mode (1024 wide), above the page.
// Member A's seeded CLEAN game (an engine game, finished and analysed) gives the game and review pages; the lesson is
// the published Opera Game lesson. Read-only: the lesson writes nothing until Play or a move.
import type { Page } from "@playwright/test";
import { expect, openReview, test } from "./_lib/review";

const SIZES = [
  { width: 1024, height: 600 },
  { width: 1024, height: 723 },
  { width: 1024, height: 768 },
] as const;

async function boardWidth(page: Page): Promise<number> {
  const board = page.locator("[data-rc-board-slot]").filter({ visible: true }).first();
  await expect(board).toBeVisible({ timeout: 120_000 });
  // Let the stage settle (container queries, fonts).
  await page.waitForTimeout(600);
  return Math.round((await board.boundingBox())!.width);
}

test.describe("board size on the real game, lesson and review pages", { tag: ["@p8", "@p3"] }, () => {
  test("1024 × 600 / 723 / 768: the lesson board is the game board's size (±2 px); the review's stays in its designed range", async ({ member, page, seeded }) => {
    test.setTimeout(300_000);
    await member("A");
    const widths: Record<string, Record<string, number>> = {};
    for (const size of SIZES) {
      await page.setViewportSize(size);
      const w: Record<string, number> = {};
      await page.goto(`/game/${seeded.CLEAN}`);
      w.game = await boardWidth(page);
      await page.goto("/learn/lessons/morphy-opera-game");
      await expect(page.getByTestId("lesson-board")).toBeVisible({ timeout: 120_000 });
      w.lesson = await boardWidth(page);
      await openReview(page, seeded.CLEAN);
      w.review = await boardWidth(page);
      widths[`${size.width}x${size.height}`] = w;
    }
    console.log(`board widths ${JSON.stringify(widths)}`);
    for (const [size, w] of Object.entries(widths)) {
      expect(Math.abs(w.lesson! - w.game!), `${size} lesson vs game ${JSON.stringify(w)}`).toBeLessThanOrEqual(2);
      // The review is a different layout by design (features/review/review.css): a fixed 330 px analysis panel at
      // ≤ 1100 px wide (the game's panel gives way to 300 px) plus the 22 px eval bar left of the board, so at 1024 its
      // board is limited by the width (556 px, the 330 px panel's counts table is tuned to that width) where the game's is limited by the height; at ≤ 620 px tall its bars
      // are 34 px (the game's 40), so there it is a little larger. Pinned so a stray row above it shows: never more
      // than the panel and eval bar take (≤ 40 px: 36 at 1024 × 768) below the game's board, never more than 10 px above it.
      expect(w.review! - w.game!, `${size} review vs game ${JSON.stringify(w)}`).toBeGreaterThanOrEqual(-40);
      expect(w.review! - w.game!, `${size} review vs game ${JSON.stringify(w)}`).toBeLessThanOrEqual(10);
    }
  });
});

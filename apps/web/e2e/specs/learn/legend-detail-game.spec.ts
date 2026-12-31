// Legend-detail games (phase-08 plan §12.3 `legend-detail-game.spec.ts`, S4): from Paul Morphy's page the Opera Game
// (move 10) starts a practice game entered from the legend (`entry=legend`): the study phase, the nav on Learn ›
// Legends, the phone Back to Morphy, and on the result card "Back to Morphy" instead of All/Next (Morphy has one
// playable position until the owner adds the Anderssen and Paulsen scores, so there is no Next). A living legend's
// page (Kasparov) offers "Play This Position", never "Play as Kasparov" (D8-18).
import { expect, mergeTests, type Page, type TestInfo } from "@playwright/test";
import { refreshSessionClaims, signIn, test as authTest } from "../../fixtures/auth";
import { test as telemetryTest } from "../../fixtures/telemetry";
import { ChessBoardHelper } from "../../fixtures/chess-board";
import { leasePersona } from "../../fixtures/lease";
import { poolEmail, poolSlot } from "../../fixtures/users";

const test = mergeTests(authTest, telemetryTest);
test.describe.configure({ mode: "serial" });

async function lease(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await signIn(page, poolEmail(poolSlot(testInfo.parallelIndex, 0)), "");
  await leasePersona(name, testInfo);
  await refreshSessionClaims(page);
}

test(
  "Morphy → Opera Game, move 10 → Learn › Legends → Back to Morphy",
  { tag: ["@p8", "@local-only", "@state:V3LegendGameOpera.study", "@state:V3LegendGameOpera.over_resign_loss"] },
  async ({ page }, testInfo) => {
    test.setTimeout(240_000);
    await lease(page, testInfo, "learn-fresh");
    const helper = new ChessBoardHelper(page);
    await page.goto("/legends/paul-morphy");
    const play = page.getByTestId("legend-positions").getByTestId("legend-row-play").first();
    await expect(play).toHaveAttribute("href", "/play/legend/opera-game?entry=legend", { timeout: 30_000 });
    await play.click();
    await page.waitForURL(/\/game\/[^/?]+$/, { timeout: 60_000 });
    await helper.waitForBoard();
    await expect(page.getByTestId("legend-study-card")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("legend-game-header")).toContainText("Morphy vs Brunswick & Isouard · Paris Opera 1858");
    // Learn › Legends is the current nav item for a game entered from a legend page (S4; ShellCurrentOverride).
    // (The sidebar's Learn sub-item and the phone/tablet SubNav row both carry it; one of them is on screen.)
    await expect(page.getByTestId("nav-item-learn")).toHaveAttribute("aria-current", "page");
    await expect(page.getByTestId("nav-item-play")).not.toHaveAttribute("aria-current", "page");
    await expect(page.locator('nav a[aria-current="page"]:visible').filter({ hasText: "Legends" })).toHaveCount(1);
    await page.getByTestId("study-ready").click();
    await helper.waitForTurn("w", 30_000);
    await helper.makeMove("c3", "b5"); // 10.Nxb5, Morphy's move
    await helper.waitForTurn("w", 60_000);
    await helper.resign();
    await expect(helper.gameResult()).toContainText("Defeat", { timeout: 15_000 });
    await expect(page.getByTestId("legend-teaser-head")).toHaveText("You found 10.Nxb5, the move Morphy played.", { timeout: 60_000 });
    // fix-r14b item 10: the reveal survives a reload of the finished game (the snapshot carries it once the game ended).
    await page.reload();
    await expect(helper.gameResult()).toContainText("Defeat", { timeout: 30_000 });
    await expect(page.getByTestId("legend-teaser-head")).toHaveText("You found 10.Nxb5, the move Morphy played.", { timeout: 60_000 });
    const back = page.getByTestId("legend-back");
    await expect(back).toHaveText("Back to Morphy");
    await expect(back).toHaveAttribute("href", "/legends/paul-morphy");
    await expect(page.getByTestId("legend-next")).toHaveCount(0);
    await back.click();
    await page.waitForURL(/\/legends\/paul-morphy$/);
  },
);

test("a living legend's page says Play This Position", { tag: ["@p8", "@local-only"] }, async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  await lease(page, testInfo, "learn-fresh");
  await page.goto("/legends/garry-kasparov");
  const cta = page.getByTestId("legend-positions").getByTestId("legend-row-play").first();
  await expect(cta).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(/Play as Kasparov/)).toHaveCount(0);
  await expect(page.getByTestId("legend-hero").getByText("Play This Position")).toBeVisible();
});

// fix-r14b item 10 (staging ba5b27d0): resigned before the first move, the card says "You didn't play a move. Morphy
// played 10.Nxb5 here."; after a reload it said only "Too short to review" (the page had no reveal). It keeps the line.
test("resigned before the first move: the legend's move line survives a reload", { tag: ["@p8", "@local-only"] }, async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  await lease(page, testInfo, "learn-fresh");
  const helper = new ChessBoardHelper(page);
  await page.goto("/play/legend/opera-game?entry=legend");
  await page.waitForURL(/\/game\/[^/?]+$/, { timeout: 60_000 });
  await helper.waitForBoard();
  const ready = page.getByTestId("study-ready");
  if (await ready.isVisible().catch(() => false)) await ready.click();
  await helper.waitForTurn("w", 60_000);
  await helper.resign();
  await expect(helper.gameResult()).toContainText("Defeat", { timeout: 15_000 });
  const line = "You didn't play a move. Morphy played 10.Nxb5 here.";
  await expect(page.getByTestId("legend-teaser-head")).toHaveText(line, { timeout: 60_000 });
  await page.reload();
  await expect(helper.gameResult()).toContainText("Defeat", { timeout: 30_000 });
  await expect(page.getByTestId("legend-teaser-head")).toHaveText(line, { timeout: 60_000 });
  await expect(page.getByTestId("legend-teaser-body")).toContainText("Too short to review");
});

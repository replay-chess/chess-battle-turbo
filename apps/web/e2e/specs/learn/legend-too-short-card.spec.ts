// A legend practice game resigned before the member's first move is too short to review from the moment it ends
// (fix-r3, staging 2026-12-04 minor 3): the result card never shows "Waiting for the engine · Analysing 0%" with a
// spinner (it did for 10–20 s: the card compared the game's ABSOLUTE ply, 93 for Topalov–Shirov at move 47, with the
// six-ply analysis threshold), and the teaser says it is too short. Persona `learn-fresh` on the real stack.
import { expect, type Page, type TestInfo } from "@playwright/test";
import { refreshSessionClaims, signIn, test } from "../../fixtures/auth";
import { ChessBoardHelper } from "../../fixtures/chess-board";
import { leasePersona } from "../../fixtures/lease";
import { poolEmail, poolSlot } from "../../fixtures/users";

const SLUG = "topalov-shirov-1998";

// Every spec that leases `learn-fresh` is serial in its own file (fixtures/lease.ts, users.test.ts).
test.describe.configure({ mode: "serial" });

async function lease(page: Page, testInfo: TestInfo): Promise<void> {
  await signIn(page, poolEmail(poolSlot(testInfo.parallelIndex, 0)), "");
  await leasePersona("learn-fresh", testInfo);
  await refreshSessionClaims(page);
}

test("a legend game resigned before any move: too short at once, never 'Analysing'", { tag: ["@p8", "@local-only"] }, async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  await lease(page, testInfo);
  const helper = new ChessBoardHelper(page);
  await page.goto(`/play/legend/${SLUG}?entry=catalogue`);
  await page.waitForURL(/\/game\/[^/?]+$/, { timeout: 120_000, waitUntil: "commit" });
  await helper.waitForBoard();
  await expect(page.getByTestId("study-ready")).toBeVisible({ timeout: 30_000 });
  // Every text the card shows from the end on, recorded in the page (a spinner state that lasts 300 ms counts too).
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { __cardTexts: string[] }).__cardTexts = seen;
    new MutationObserver(() => {
      const card = document.querySelector('[data-testid="game-result"]');
      if (card) seen.push(card.textContent ?? "");
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  await page.getByTestId("study-ready").click();
  await helper.resign();
  await expect(page.getByTestId("game-result")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("legend-teaser-body")).toContainText("Too short to review", { timeout: 30_000 });
  // The card settles (PLAY-4 answered, the review status known): give a late "Analysing" its chance to show.
  await page.waitForTimeout(6_000);
  const texts = await page.evaluate(() => (window as unknown as { __cardTexts: string[] }).__cardTexts);
  expect(texts.length, "the card was observed").toBeGreaterThan(0);
  expect(texts.filter((t) => /Analysing|Waiting for the engine/.test(t)), "an Analysing state on a too-short game").toEqual([]);
  await expect(page.getByTestId("game-result")).not.toContainText(/Analysing|Waiting for the engine/);
});

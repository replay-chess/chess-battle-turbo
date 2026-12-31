// "Ask the Coach" (`A`) opens the coach on the position the review shows (staging m1; phase-07 plan §4.5, D11). @p7
//
// The review's `?ply=k` is the move on its board (the board shows the position AFTER move k); the coach's `?ply=p` is
// the position BEFORE ply p. On staging, `A` at 41…Nxe3 opened the coach after 41.Kxh3 (one ply early). Now `A` on an
// ordinary move opens `ply=k+1` and the coach board has the review board's pieces; Back to review returns to `?ply=k`.
// A move worth explaining (inaccuracy or worse) opens its explain card instead, at the move's own ply, like "Ask
// About This Move": the branch is read from the URL, so the spec holds for either judgement of the chosen move.
import type { Page } from "@playwright/test";
import { openReview, retryUntil } from "../review/_lib/review";
import { coachDevice, expect, test, visibleTestId } from "../../fixtures/coach";

test.describe.configure({ mode: "serial" });

/** Square → piece code of a board's pieces (`[data-square]` cells, `img[data-piece]`). */
async function placement(page: Page, root: string): Promise<Record<string, string>> {
  return page.locator(root).first().evaluate((el) => {
    const out: Record<string, string> = {};
    for (const img of el.querySelectorAll<HTMLElement>("[data-square] img[data-piece]")) {
      const sq = img.closest("[data-square]")?.getAttribute("data-square");
      if (sq) out[sq] = img.getAttribute("data-piece") ?? "";
    }
    return out;
  });
}

const blur = (page: Page) => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

test.describe("coach from the review's move on desktop-1440", () => {
  test.use(coachDevice("desktop-1440"));

  test("A at review ply k opens the coach on that position (ply k+1), and Back returns to ply k @p7", async ({ page, coach }) => {
    test.setTimeout(240_000);
    const user = await coach.lease("coach-fresh");
    const K = 20;
    await openReview(page, user.ref, `?ply=${K}`);
    const reviewBoard = page.locator('[data-testid="review-board"]').filter({ visible: true }).first();
    await expect(reviewBoard).toHaveAttribute("data-ply", String(K), { timeout: 30_000 });
    // The pieces settle after the board's move animation.
    await expect.poll(async () => Object.keys(await placement(page, '[data-testid="review-board"]')).length, { timeout: 10_000 }).toBeGreaterThan(0);
    const shown = await placement(page, '[data-testid="review-board"]');

    await retryUntil(
      async () => {
        await blur(page);
        await page.keyboard.press("a");
      },
      () => page.waitForURL(new RegExp(`/review/${user.ref}/coach\\?`), { timeout: 3_000 }),
      60_000,
    );
    const url = new URL(page.url());
    const ply = Number(url.searchParams.get("ply"));
    const explain = url.searchParams.get("explain") === "1";
    await expect(page.getByTestId("coach-root")).not.toHaveAttribute("data-phase", /loading/, { timeout: 60_000 });

    if (explain) {
      // An inaccuracy or worse: its explain card, at the move's own ply (the position it was played from).
      expect(ply, "explain: the move's own ply").toBe(K);
      await expect(page.getByTestId("coach-explain-card").filter({ visible: true }).first()).toBeVisible();
      return;
    }
    expect(ply, "the coach opens on the review's position: ply k+1").toBe(K + 1);
    await expect.poll(async () => placement(page, '[data-testid="coach-board"]'), { timeout: 15_000 }).toEqual(shown);

    // Back to review: the same position again (`?ply=k`).
    await visibleTestId(page, "coach-back").click();
    await page.waitForURL(new RegExp(`/review/${user.ref}\\?(?:.*&)?ply=${K}(?:&|$)`), { timeout: 60_000 });
    await expect(page.locator('[data-testid="review-board"]').filter({ visible: true }).first()).toHaveAttribute("data-ply", String(K), { timeout: 30_000 });
  });
});

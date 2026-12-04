// The review ⋯ menu → Share Position opens its dialog on the FIRST tap (staging 2026-12-04, m10: the first tap did
// nothing, the second opened it). The dialog is a lazy chunk: on a fresh page the menu closed and handed focus back
// to ⋯ while the chunk was still loading, and the modal dialog that mounted next was dismissed by that focus move.
// Each case runs on a fresh page (the chunk not loaded yet), by mouse and by touch, and the dialog must stay open.
import { clickUntil, expect, openReview, test } from "./_lib/review";

for (const input of ["mouse", "touch"] as const) {
  test.describe(`Share Position from the review menu (${input})`, () => {
    test.use({ hasTouch: input === "touch" });

    test(`one ${input === "touch" ? "tap" : "click"} opens the dialog and it stays open @p9`, async ({ page, member, seeded }) => {
      test.setTimeout(180_000);
      await member("A");
      await openReview(page, seeded.archive(9));
      await expect(page.getByTestId("review-screen")).toHaveAttribute("data-status", "done", { timeout: 90_000 });
      const menu = page.locator('[data-testid="review-menu"], [data-testid="review-menu-bar"]').filter({ visible: true }).first();
      await clickUntil(menu, () => expect(page.getByTestId("menu-share-position")).toBeVisible({ timeout: 2_000 }));
      const item = page.getByTestId("menu-share-position");
      if (input === "touch") await item.tap();
      else await item.click();
      const dialog = page.getByTestId("share-position-dialog");
      await expect(dialog, "the dialog opens on the first try").toBeVisible({ timeout: 10_000 });
      // and it is not dismissed by the menu's focus return a moment later
      await page.waitForTimeout(1_500);
      await expect(dialog).toBeVisible();
      await expect(page.getByTestId("share-dialog-note")).toBeVisible();
    });
  });
}

// The lesson player after the browser's Back (fix-r9 item 3: checked with the puzzle and bank runners). Play a few plies
// of the Opera lesson, pause, open another page from the sidebar, press Back: the player is on the ply it was paused
// on (the router's cached render must not put it back at its first-load position). Real time, no paused clock.
import { expect, LessonPage, lease, START_PLY, test } from "./_lib/lesson";

test("Opera lesson: paused at a later ply, another page, Back: the same ply", { tag: ["@p8", "@local-only"] }, async ({ page }, testInfo) => {
  test.setTimeout(240_000);
  await lease(page, testInfo, "learn-fresh");
  const lesson = new LessonPage(page);
  await lesson.open();
  expect(await lesson.ply()).toBe(START_PLY);
  await lesson.primary().click(); // Play Lesson: one ply per 2 s
  await expect.poll(() => lesson.ply(), { timeout: 30_000 }).toBeGreaterThanOrEqual(START_PLY + 2);
  await lesson.primary().click(); // Pause
  await expect(lesson.player).not.toHaveAttribute("data-playing", "");
  const paused = await lesson.ply();
  const url = page.url();
  await page.locator('a[href^="/train"]').filter({ visible: true }).first().click();
  await page.waitForURL(/\/train/, { timeout: 60_000 });
  await page.goBack();
  await expect(page).toHaveURL(url, { timeout: 30_000 });
  await lesson.player.waitFor({ state: "visible", timeout: 60_000 });
  await expect.poll(() => lesson.ply(), { timeout: 10_000, message: "Back keeps the paused ply" }).toBe(paused);
});

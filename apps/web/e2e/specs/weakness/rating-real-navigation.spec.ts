// The weakness profile's puzzle rating after a grade, with REAL navigations (fix-r8 A4; staging 59201199 item 2:
// "via a link click the page first painted 1711 at 457 ms and 1727 at 789 ms"; "after history.back() it showed 1727 for
// over 10 s, until a reload showed 1743"; and Back from /train/weakness to the puzzle session changed the URL but kept
// rendering the Weakness profile). rating-after-grade.spec.ts drives router.push; this file clicks links and presses the
// browser's Back, as the member does.
//   1. weak-member opens the profile, clicks the week plan's puzzles row (the runner), solves and grades the first
//      puzzle Good, then clicks the shell's Weakness Profile link: no frame of the row shows the old rating.
//   2. From the profile, the browser's Back returns to the runner: the runner renders (never the profile under the
//      runner's URL). Forward (the profile again) and Back again keep the two in step.
//   3. Graded again in the runner, Back to the profile: the row ends on the answered rating within a second and keeps it.
import type { Page } from "@playwright/test";
import { currentItem, DEVICES, expect, grade, itemOf, itemsById, openWeakness, sessionPayload, solveItem, test, tr5, waitForSession } from "./_lib/weakness";

test.use({ ...DEVICES["desktop-1440"], timezoneId: "UTC" });

/** Records every text the element `testId` shows from now on (survives client navigations, not a full load). */
async function watchText(page: Page, testId: string): Promise<void> {
  await page.evaluate((id) => {
    const w = window as unknown as { __seen?: { t: number; text: string }[]; __watch?: MutationObserver };
    w.__watch?.disconnect();
    w.__seen = [];
    const read = () => {
      // The row's label ("Pin puzzles at 1904"), not its sub line (which would run into the number).
      const el = document.querySelector(`[data-testid="${id}"] .font-medium`);
      // Only what is painted: a hidden number (data-outbox-sensitive while a grade is on its way) is not on screen.
      const text = el ? (getComputedStyle(el).visibility === "hidden" ? "(hidden)" : (el.textContent?.trim() ?? null)) : null;
      if (text && w.__seen!.at(-1)?.text !== text) w.__seen!.push({ t: performance.now(), text });
    };
    w.__watch = new MutationObserver(read);
    w.__watch.observe(document, { subtree: true, childList: true, characterData: true });
  }, testId);
}
const seenTexts = (page: Page) => page.evaluate(() => (window as unknown as { __seen?: { t: number; text: string }[] }).__seen ?? []);
const ratingOf = async (res: import("@playwright/test").Response) => {
  const body = (await res.json()) as { data: { results: { rating?: { value: number } | null }[] } };
  return Math.round(body.data.results.find((r) => r.rating)?.rating?.value ?? NaN);
};
const isAttempt = (r: import("@playwright/test").Response) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/train/attempts";

test("weakness profile ↔ puzzle runner with link clicks and the browser's Back: the rating is the graded one and Back shows the runner", { tag: ["@p6", "@local-only"] }, async ({ page, weak }) => {
  test.setTimeout(600_000);
  await weak("weak-member");
  const before = await tr5(page.request);
  expect(before.status).toBe("ready");
  await openWeakness(page, "ready");
  const row = page.getByTestId("weakness-plan-puzzles");
  const label = row.locator(".font-medium");
  const at = (n: number) => new RegExp(`at ${n}$`);
  await expect(label).toHaveText(at(before.rating!));

  // 1. The plan's link to the runner, a graded puzzle, the shell's link back to the profile.
  await row.click();
  const ref = await waitForSession(page);
  const runnerUrl = page.url();
  const items = itemsById(await sessionPayload(page.request, ref));
  let answered = page.waitForResponse(isAttempt, { timeout: 60_000 });
  await solveItem(page, itemOf(items, await currentItem(page)));
  await grade(page, "good");
  const first = await ratingOf(await answered);
  expect(first).not.toBe(before.rating);
  await watchText(page, "weakness-plan-puzzles");
  await page.locator('a[href^="/train/weakness"]').filter({ visible: true }).first().click();
  await expect(page).toHaveURL(/\/train\/weakness(\?|$)/, { timeout: 60_000 });
  await expect(row).toBeVisible({ timeout: 60_000 });
  await page.waitForTimeout(1_000);
  const seen1 = await seenTexts(page);
  expect(seen1.length).toBeGreaterThan(0);
  expect(seen1.map((s) => s.text), `link click: the grade answered ${first}, it was ${before.rating}`).not.toContainEqual(expect.stringMatching(at(before.rating!)));
  await expect(label).toHaveText(at(first));

  // 2. Back to the runner: the runner renders under its own URL.
  await page.goBack();
  await expect(page).toHaveURL(runnerUrl, { timeout: 30_000 });
  await expect(page.getByTestId("weakness")).toHaveCount(0, { timeout: 5_000 });
  await waitForSession(page);

  // 3. The runner loaded in full (a reload, a bookmark, a new tab: the resume URL is written before Next's router took
  //    the history over), then the shell's link to the profile and Back: the runner again, never the profile.
  await page.reload();
  await waitForSession(page);
  const state = await page.evaluate(() => JSON.stringify(Object.keys((history.state as object | null) ?? {})));
  await page.locator('a[href^="/train/weakness"]').filter({ visible: true }).first().click();
  await expect(page).toHaveURL(/\/train\/weakness(\?|$)/, { timeout: 60_000 });
  await expect(row).toBeVisible({ timeout: 60_000 });
  await page.goBack();
  await expect(page).toHaveURL(runnerUrl, { timeout: 30_000 });
  await expect(page.getByTestId("weakness"), `Back to a fully loaded runner (its history state keys: ${state})`).toHaveCount(0, { timeout: 5_000 });
  await waitForSession(page);

  // 4. Graded there, the browser's Forward to the profile: the row ends on the answered rating and keeps it.
  const items2 = itemsById(await sessionPayload(page.request, ref));
  answered = page.waitForResponse(isAttempt, { timeout: 60_000 });
  await solveItem(page, itemOf(items2, await currentItem(page)));
  await grade(page, "good");
  const res = await answered;
  const second = await ratingOf(res);
  expect(second, `the second grade answered a rating: ${await res.text()}`).not.toBeNaN();
  await watchText(page, "weakness-plan-puzzles");
  const backAt = await page.evaluate(() => performance.now());
  await page.goForward();
  await expect(page).toHaveURL(/\/train\/weakness(\?|$)/, { timeout: 60_000 });
  await expect(row).toBeVisible({ timeout: 60_000 });
  await page.waitForTimeout(1_500);
  const seen3 = await seenTexts(page);
  expect(seen3.at(-1)?.text ?? "", JSON.stringify(seen3)).toMatch(at(second));
  const stale = seen3.filter((s) => !at(second).test(s.text));
  expect(stale.every((s) => s.t - backAt < 300), `an older rating only in the first frames: ${JSON.stringify(seen3)}`).toBe(true);
});

test("a link click to the profile while the grade is still on its way never paints the old puzzle rating", { tag: ["@p6", "@local-only"] }, async ({ page, weak }) => {
  test.setTimeout(600_000);
  await weak("weak-member");
  const before = await tr5(page.request);
  await openWeakness(page, "ready");
  const row = page.getByTestId("weakness-plan-puzzles");
  const label = row.locator(".font-medium");
  const at = (n: number) => new RegExp(`at ${n}$`);
  await expect(label).toHaveText(at(before.rating!));
  await row.click();
  const ref = await waitForSession(page);
  const items = itemsById(await sessionPayload(page.request, ref));
  // dev's Neon: the attempt reaches the server a while after the click (staging: the profile painted the old rating
  // for ~330 ms after a link click made at once).
  await page.route("**/api/train/attempts", async (route) => {
    await new Promise((r) => setTimeout(r, 1_500));
    await route.continue().catch(() => undefined);
  });
  const answered = page.waitForResponse(isAttempt, { timeout: 60_000 });
  await solveItem(page, itemOf(items, await currentItem(page)));
  await grade(page, "good");
  await watchText(page, "weakness-plan-puzzles");
  await page.locator('a[href^="/train/weakness"]').filter({ visible: true }).first().click();
  await expect(page).toHaveURL(/\/train\/weakness(\?|$)/, { timeout: 60_000 });
  const rating = await ratingOf(await answered);
  expect(rating).not.toBe(before.rating);
  await expect(label).toHaveText(at(rating), { timeout: 5_000 });
  await page.waitForTimeout(500);
  const seen = await seenTexts(page);
  expect(seen.map((x) => x.text), `painted after the click; the grade answered ${rating}, it was ${before.rating}`).not.toContainEqual(expect.stringMatching(at(before.rating!)));
});

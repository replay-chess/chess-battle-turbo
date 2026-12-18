// The puzzle runner after the browser's Back (fix-r9 item 3; staging c2ef30cd: on /train/puzzles?theme=kingsideAttack&n=3
// a failed puzzle (wrong move, Solution, Again), then the sidebar's Weakness Profile, then Back: the runner showed the
// session as first loaded, "Rating 1743 · Streak 5" and puzzle 1 unanswered, though the server had 1728 / streak 0,
// for 10 s+; 5 of 5 cycles). Back must show where the session really is: the next puzzle, the answered rating, the
// streak. Forward to the profile and Back again: the same. The bank drill gets the same check.
// Data: the leased `weak-member` persona (its puzzle rating, the CC0 puzzle shards) and `bank-member` (4 due cards).
import type { Page } from "@playwright/test";
import { currentItem, DEVICES, expect, grade, itemOf, itemsById, sessionPayload, showSolution, test, waitForSession, wrongMove, playUci, solveItem } from "../weakness/_lib/weakness";

test.use({ ...DEVICES["desktop-1440"], timezoneId: "UTC" });

const isAttempt = (r: import("@playwright/test").Response) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/train/attempts";
const ratingText = (page: Page) => page.getByTestId("trainer-rating").first().innerText();

async function viaSidebarAndBack(page: Page, runnerUrl: string): Promise<void> {
  await page.locator('a[href^="/train/weakness"]').filter({ visible: true }).first().click();
  await expect(page).toHaveURL(/\/train\/weakness(\?|$)/, { timeout: 60_000 });
  await page.goBack();
  await expect(page).toHaveURL(runnerUrl, { timeout: 30_000 });
}

test("puzzles: a failed puzzle graded Again, the sidebar's profile, Back: the runner is where the session is", { tag: ["@p5", "@local-only"] }, async ({ page, weak }) => {
  test.setTimeout(300_000);
  await weak("weak-member");
  await page.goto("/train/puzzles?theme=kingsideAttack&n=3");
  const ref = await waitForSession(page);
  const runnerUrl = page.url();
  const items = itemsById(await sessionPayload(page.request, ref));
  const first = await currentItem(page);
  const before = await ratingText(page);

  // Fail it: a wrong move, the solution, Again.
  const answered = page.waitForResponse(isAttempt, { timeout: 60_000 });
  await playUci(page, wrongMove(itemOf(items, first)));
  await showSolution(page);
  await grade(page, "again");
  await answered;
  const second = await currentItem(page);
  expect(second, "the runner moved on").not.toBe(first);
  await expect.poll(() => ratingText(page), { timeout: 30_000 }).not.toBe(before);
  const after = await ratingText(page);

  for (let cycle = 0; cycle < 3; cycle++) {
    await viaSidebarAndBack(page, runnerUrl);
    await expect(page.getByTestId("trainer-board")).toHaveAttribute("data-item", second, { timeout: 30_000 });
    expect(await ratingText(page), `cycle ${cycle + 1}: the rating the grade answered`).toBe(after);
  }
  // Solving the current puzzle after Back still counts once (one attempt for it).
  const solved = page.waitForResponse(isAttempt, { timeout: 60_000 });
  await solveItem(page, itemOf(items, second));
  await grade(page, "good");
  const body = (await (await solved).json()) as { data: { results: { itemId?: string; status: string }[] } };
  expect(body.data.results.every((r) => r.status !== "conflict"), JSON.stringify(body.data.results)).toBe(true);
});

test("bank drill: Back after leaving mid-session shows the card it was on", { tag: ["@p5", "@local-only"] }, async ({ page, persona }) => {
  test.setTimeout(300_000);
  await persona("bank-member");
  await page.goto("/train/bank/session", { waitUntil: "domcontentloaded", timeout: 180_000 });
  const ref = await waitForSession(page);
  const runnerUrl = page.url();
  const items = itemsById(await sessionPayload(page.request, ref));
  const first = await currentItem(page);
  const answered = page.waitForResponse(isAttempt, { timeout: 60_000 });
  await solveItem(page, itemOf(items, first));
  await grade(page, "good");
  await answered;
  const second = await currentItem(page);
  expect(second).not.toBe(first);
  await viaSidebarAndBack(page, runnerUrl);
  await expect(page.getByTestId("trainer-board")).toHaveAttribute("data-item", second, { timeout: 30_000 });
});

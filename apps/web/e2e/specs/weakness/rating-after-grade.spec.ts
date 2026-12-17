// Fix round 7 (staging run 9, item 4 of fix round 6 "partly"): after grading a puzzle (1695 → 1711), a CLIENT
// navigation to /train/weakness showed "Kingside attack puzzles at 1695" for 5 s and more, until a hard reload; and a
// FULL load of /train/bank started about 0.4 s after a grade click painted the old "8 today · 95 due" for about 1 s.
//
//   1. weak-member opens the profile (its query is in the client cache), follows the week plan's puzzles link, solves
//      and grades the first puzzle Good, then goes back to the profile three ways:
//      - a client link (router.push, as a <Link> does) after the answer: the FIRST paint of the plan's puzzles row
//        (sampled by a MutationObserver from before the navigation) carries the answered rating, never the old one;
//      - a client link while the grade is still in flight (the POST held 1.5 s, as on dev's Neon): once the answer is
//        in, the row reads the new rating at once (it read the old one until a hard reload: the runner's outbox
//        listener went with the runner, so nobody applied the answer);
//      - Back after the answer: the router's cached render may show its first frame, then the new rating, at once.
//   2. bank-member (4 due) grades a Mistake Bank card and a full load of /train/bank starts 0.4 s after the grade click:
//      no frame paints the counts from before the grade.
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
      const el = document.querySelector(`[data-testid="${id}"]`);
      const text = el?.textContent?.trim() ?? null;
      if (text && w.__seen!.at(-1)?.text !== text) w.__seen!.push({ t: performance.now(), text });
    };
    w.__watch = new MutationObserver(read);
    w.__watch.observe(document, { subtree: true, childList: true, characterData: true });
  }, testId);
}

const seenTexts = (page: Page) => page.evaluate(() => (window as unknown as { __seen?: { t: number; text: string }[] }).__seen ?? []);

test.describe("training reads after a grade", { tag: ["@p6", "@local-only"] }, () => {
  for (const mode of ["link after the answer", "link while the grade is in flight", "back after the answer"] as const) {
    test(`puzzle grade, then a client navigation to the profile (${mode}): the first paint has the new puzzle rating`, async ({ page, weak }) => {
      test.setTimeout(600_000);
      await weak("weak-member");
      const before = await tr5(page.request);
      expect(before.status).toBe("ready");
      const plan = (before.weekPlan as { kind: string; label: string; href: string }[]).find((r) => r.kind === "puzzles");
      expect(plan, "the profile's week plan has a puzzles row").toBeTruthy();
      await openWeakness(page, "ready");
      const row = page.getByTestId("weakness-plan-puzzles");
      await expect(row).toContainText(`at ${before.rating}`);

      // Client navigation to the runner through the plan's own link.
      await row.click();
      const ref = await waitForSession(page);
      const items = itemsById(await sessionPayload(page.request, ref));
      const item = itemOf(items, await currentItem(page));
      if (mode === "link while the grade is in flight") {
        // A slower database (dev's Neon): the attempt reaches the server 1.5 s after the click.
        await page.route("**/api/train/attempts", async (route) => {
          await new Promise((r) => setTimeout(r, 1_500));
          await route.continue();
        });
      }
      const applied = page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/train/attempts", { timeout: 60_000 });
      await solveItem(page, item);
      await grade(page, "good");
      await watchText(page, "weakness-plan-puzzles");
      let backAt = 0;
      if (mode === "link while the grade is in flight") {
        await page.evaluate(() => (window as unknown as { next: { router: { push(href: string): void } } }).next.router.push("/train/weakness"));
      }
      const body = (await (await applied).json()) as { data: { results: { status: string; rating?: { value: number } | null }[] } };
      const rating = Math.round(body.data.results.find((r) => r.rating)?.rating?.value ?? NaN);
      expect(rating, "the grade answered a new rating").not.toBeNaN();
      expect(rating).not.toBe(before.rating);
      if (mode === "link after the answer") {
        await page.evaluate(() => (window as unknown as { next: { router: { push(href: string): void } } }).next.router.push("/train/weakness"));
      } else if (mode === "back after the answer") {
        backAt = await page.evaluate(() => performance.now());
        await page.goBack();
      }
      await expect(page).toHaveURL(/\/train\/weakness$/, { timeout: 60_000 });
      await expect(row).toBeVisible({ timeout: 60_000 });
      if (mode === "link while the grade is in flight") {
        // The page may show the profile before the grade landed; once the answer is in, the new rating follows at once.
        await expect(row).toContainText(`at ${rating}`, { timeout: 3_000 });
        return;
      }
      await page.waitForTimeout(1_000);
      const seen = await seenTexts(page);
      expect(seen.length, "the plan's puzzles row painted").toBeGreaterThan(0);
      if (mode === "back after the answer") {
        // Back replays the router's cached render of the profile: its first frame may still be the cached one (measured
        // ~25 ms here), but the rating the grade answered follows at once and stays (it read the old one until a reload).
        const old = seen.filter((x) => x.text.includes(`at ${before.rating}`));
        expect(seen.at(-1)!.text, JSON.stringify(seen)).toContain(`at ${rating}`);
        expect(old.every((x) => x.t - backAt < 300), `the old rating only in the first frames after Back: ${JSON.stringify(seen)}`).toBe(true);
        expect(seen.filter((x) => x.t > (old.at(-1)?.t ?? 0)).every((x) => x.text.includes(`at ${rating}`))).toBe(true);
        return;
      }
      expect(
        seen.map((s) => s.text),
        `first paint after the client navigation: ${seen[0]!.text}; the grade answered ${rating}, it was ${before.rating}`,
      ).not.toContainEqual(expect.stringContaining(`at ${before.rating}`));
      expect(seen[0]!.text).toContain(`at ${rating}`);
    });
  }

  test("a full load of the bank 0.4 s after a grade click never paints the counts from before the grade", async ({ page, persona }) => {
    test.setTimeout(600_000);
    await persona("bank-member"); // 41 cards, 4 due
    await page.goto("/train/bank", { waitUntil: "domcontentloaded", timeout: 180_000 });
    const due = page.getByTestId("bank-tag-due");
    const total = page.getByTestId("bank-tag-total");
    await expect(due).toBeVisible({ timeout: 120_000 });
    const oldCounts = `${(await due.textContent())!.trim()} | ${(await total.textContent())!.trim()}`;

    // Review the first due card and grade it.
    await page.goto("/train/bank/session", { waitUntil: "domcontentloaded", timeout: 180_000 });
    const ref = await waitForSession(page);
    const items = itemsById(await sessionPayload(page.request, ref));
    const item = itemOf(items, await currentItem(page));
    await solveItem(page, item);
    await page.addInitScript(() => {
      const seen: string[] = [];
      (window as unknown as { __counts: string[] }).__counts = seen;
      const read = () => {
        const d = document.querySelector('[data-testid="bank-tag-due"]');
        const t = document.querySelector('[data-testid="bank-tag-total"]');
        // Only what is painted: a hidden header (visibility) is not a value on screen.
        if (!d || !t || getComputedStyle(d).visibility === "hidden") return;
        const v = `${d.textContent?.trim()} | ${t.textContent?.trim()}`;
        if (seen.at(-1) !== v) seen.push(v);
      };
      new MutationObserver(read).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
      const frame = () => {
        read();
        if (performance.now() < 6_000) requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    });
    // dev's Neon: an attempts POST takes a while; here every one reaches the server 1.5 s late, so the full load below
    // overtakes the grade (as on dev, where the page read the bank before the grade had landed).
    await page.route("**/api/train/attempts", async (route) => {
      await new Promise((r) => setTimeout(r, 1_500));
      await route.continue().catch(() => undefined);
    });
    const clicked = Date.now();
    await grade(page, "good");
    // The grade is on the device (the outbox's hint is written once IndexedDB committed it); the load starts 0.4 s after
    // the click, or as soon as the grade is stored on a slower machine.
    await page.waitForFunction(() => Object.keys(localStorage).some((k) => /^rc\.outbox\.[^.]+$/.test(k) && Number(localStorage.getItem(k)) > 0), undefined, { timeout: 10_000 });
    await page.waitForTimeout(Math.max(0, 400 - (Date.now() - clicked)));
    await page.goto("/train/bank", { waitUntil: "domcontentloaded", timeout: 180_000 });
    await expect(due).toBeVisible({ timeout: 120_000 });
    await page.waitForTimeout(4_000);
    const painted = await page.evaluate(() => (window as unknown as { __counts?: string[] }).__counts ?? []);
    expect(painted.length, "the counts painted").toBeGreaterThan(0);
    expect(painted, `the counts before the grade were ${oldCounts}; painted after the full load: ${painted.join(" → ")}`).not.toContain(oldCounts);
  });
});

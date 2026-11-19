// The coach switched off on its own (phase-07 plan §12.6, §14.3: the rollback proof). @p7 @coach-off
//
// Runs only in the `coach-off` project (playwright.config.ts): its own web server with only the P7 flags off, every
// other phase's flags as in the main run. With `coach` off the coach does not exist for the viewer: every coach page and
// CO route answers 404, and none of the entry points P7 adds to earlier phases' screens renders: "Ask about this
// move" on a key moment, the review top-bar coach icon, the complete page's Ask row, the compare Ask, the palette's
// Ask row. The same project re-runs the P1 shell/palette suite, the P3 review specs and the P2 game-over spec
// (review-live) unchanged, so the template lines still render. Data: member A and the P3 review seed (Postgres).
//
//   cd apps/web && set -a && source .env.test && set +a && npx playwright test --project=coach-off
import type { Page } from "@playwright/test";
import { expect, gotoOk, openReview, test } from "../review/_lib/review";

const ctl = (page: Page, id: string) => page.locator(`[data-testid="${id}"]:visible, [data-testid="bar-${id}"]:visible`).first();

test.describe("coach off, every other flag on @p7 @coach-off", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("coach pages and routes answer 404; no coach entry point on review, complete, compare or the palette @p7 @coach-off", async ({
    page,
    member,
    seeded,
    resetProgress,
    telemetry,
  }) => {
    test.setTimeout(300_000);
    await member("A");
    for (const url of ["/coach", "/coach?q=hello", `/review/${seeded.GAME}/coach`, `/review/${seeded.GAME}/coach?ply=3&explain=1`]) {
      const res = await page.request.get(url, { maxRedirects: 0, timeout: 120_000 });
      expect(res.status(), url).toBe(404);
      expect(await res.text(), `${url} renders no coach`).not.toContain('data-testid="coach-root"');
    }
    expect((await page.request.get(`/api/coach/context?scope=game&gameRef=${seeded.GAME}`)).status(), "CO-1").toBe(404);
    expect((await page.request.get("/api/coach/suggestions?scope=general")).status(), "CO-8").toBe(404);
    const ask = await page.request.post("/api/coach/messages", {
      data: { clientId: "3b9d2f61-8c0e-4f7a-9d51-6a2b7c8e9f01", scope: "game", gameRef: seeded.GAME, ply: 3, kind: "typed", question: "Why?" },
    });
    expect(ask.status(), "CO-3").toBe(404);
    expect((await page.request.post("/api/coach/messages", { data: {} })).status(), "CO-3, malformed body: the gate runs first").toBe(404);

    // A key moment after the reveal: the review itself works, with no "Ask about this move" and no top-bar coach icon.
    await resetProgress(seeded.GAME);
    await openReview(page, seeded.GAME, "?m=1");
    await ctl(page, "reveal-answer").click({ timeout: 60_000 });
    await expect(page.getByTestId("moment-answer").or(page.getByTestId("moment-panel")).first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("moment-ask-coach")).toHaveCount(0);
    await expect(page.getByTestId("review-topbar-coach")).toHaveCount(0);
    await expect(page.locator('a[href*="/coach"]')).toHaveCount(0);

    // The complete page: its template summary renders, with no Ask row.
    await gotoOk(page, `/review/${seeded.GAME}/complete`);
    await expect(page.locator("main").first()).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("complete-ask-coach")).toHaveCount(0);
    await expect(page.locator('a[href*="/coach"]')).toHaveCount(0);

    // Compare with the legend: no Ask in the compare bar.
    await gotoOk(page, `/review/${seeded.LEGEND}/legend`);
    await expect(page.locator("main").first()).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('[data-testid="compare-ask"], [data-testid="compare-bar-ask"]')).toHaveCount(0);

    // The palette stays a search: a question finds no Ask row.
    await gotoOk(page, "/home");
    const input = page.getByTestId("command-palette-input");
    await expect(async () => {
      if (!(await input.isVisible())) await page.keyboard.press("ControlOrMeta+K");
      await expect(input).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 30_000, intervals: [500, 1_000, 2_000] });
    telemetry.forbid("Why did I lose my last game?");
    await input.fill("Why did I lose my last game?");
    await expect(page.getByTestId("command-palette-input")).toHaveValue("Why did I lose my last game?");
    await expect(page.getByTestId("palette-ask-row")).toHaveCount(0);
    await page.keyboard.press("Tab");
    await expect(page.getByTestId("palette-ask-row")).toHaveCount(0);
  });
});

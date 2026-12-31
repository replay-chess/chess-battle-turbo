// The coach on a game whose analysis failed (phase-07 plan §4.2.7 "Analysis failed"; verify-2 PC-8). @p7
//
// `coach-fresh` plays a bot game (POST /api/games, the moves through the API) whose analysis the worker fails at ply 12
// (the one-shot `fail_at_ply:12` kick fault, as P3's review-failed-retry does): the coach shows the failed note and
// "Retry analysis" with the composer disabled; the button shows its loading state while POST /api/review/<ref>/retry
// runs, and the analysis then resumes, so the screen leaves the failed state. Kick faults need the APP_ENV=test worker.
import { completeBotGame, createBotGame, kickWorker } from "../review/_lib/games";
import { coachDevice, expect, openCoach, test, visibleTestId } from "../../fixtures/coach";

test.describe("coach, analysis failed", { tag: ["@worker-faults", "@local-only"] }, () => {
  test.use(coachDevice("desktop-1440"));

  test("the failed note and Retry analysis, which shows progress and restarts the analysis @p7", async ({ page, coach }) => {
    test.setTimeout(240_000);
    await coach.lease("coach-fresh");
    const ref = await createBotGame(page);
    await kickWorker({ watch: ref, fault: "fail_at_ply:12" });
    await completeBotGame(page, ref);

    await expect(async () => {
      await openCoach(page, `/review/${ref}/coach`);
      await expect(visibleTestId(page, "coach-analysis-failed")).toBeVisible({ timeout: 5_000 });
    }).toPass({ timeout: 120_000, intervals: [2_000, 5_000] });
    await expect(visibleTestId(page, "coach-analysis-failed")).toContainText("The review couldn't finish, so the coach has nothing to check against yet.");
    await expect(visibleTestId(page, "coach-input")).toBeDisabled();

    const retry = visibleTestId(page, "coach-retry-analysis");
    let release: () => void = () => undefined;
    const held = new Promise<void>((r) => (release = r));
    // Hold the retry response until the loading state has been seen, then let it through.
    await page.route(`**/api/review/${ref}/retry`, async (route) => {
      await held;
      await route.continue();
    });
    const posted = page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === `/api/review/${ref}/retry`);
    await retry.click();
    await expect(retry).toHaveAttribute("aria-busy", "true");
    release();
    expect((await posted).status(), "the retry request").toBeLessThan(300);
    await page.unroute(`**/api/review/${ref}/retry`);
    await expect(visibleTestId(page, "coach-analysis-failed")).toBeHidden({ timeout: 120_000 });
  });
});

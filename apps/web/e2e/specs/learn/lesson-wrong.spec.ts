// A wrong guess and "Show me" (phase-08 plan §12.3 `lesson-wrong.spec.ts`, S7 `wrong`, `answered`): persona
// `learn-fresh`, the Opera Game with Playwright's clock. At 13.Rxd7 the member plays Rd2: "Not Morphy's move: Rd2."
// with the checkpoint's hint and red rings on d1 and d2; unlimited retries; Show Me plays Rxd7 and the checkpoint
// counts as shown (the stars drop to 2). 16.Qb8+ shown too (1 star, the floor); 17.Rd8# found → 1 star and the
// sentence names both shown moves. Data: LRN-2 rows on rc-p8-dev-pg.
import { expect, HINT_25, installPausedClock, LessonPage, lease, test, viewerRef } from "./_lib/lesson";

test.describe.configure({ mode: "serial" });

test(
  "a wrong move shows Not Morphy's move and red rings; Show Me counts as shown in the stars",
  { tag: ["@p8", "@local-only", "@state:V3LessonGuess.wrong", "@state:V3LessonPlayer.answered"] },
  async ({ page, telemetry }, testInfo) => {
    test.setTimeout(360_000);
    await lease(page, testInfo, "learn-fresh");
    for (const san of ["Rxd7", "Qb8+", "Rd8#"]) telemetry.forbid(san);
    await installPausedClock(page);
    const lesson = new LessonPage(page);
    await lesson.open();
    await lesson.pressPrimary();
    await lesson.playUntilGuess();

    await test.step("Rd2 is not Morphy's move: the hint text and red rings on d1 and d2", async () => {
      await lesson.move("d1", "d2");
      await expect(lesson.player).toHaveAttribute("data-phase", "wrong");
      await expect(lesson.text()).toHaveText(`Not Morphy's move: Rd2. ${HINT_25}`);
      await expect(page.locator('[data-square="d1"] [data-mark="ring"]')).toHaveCount(1);
      await expect(page.locator('[data-square="d2"] [data-mark="ring"]')).toHaveCount(1);
      // Unlimited retries: another wrong move.
      await lesson.move("d1", "d3");
      await expect(lesson.text()).toHaveText(`Not Morphy's move: Rd3. ${HINT_25}`);
      await expect(page.getByTestId("lesson-stars-line")).toHaveText("3 of 3 stars so far");
      // regression: lesson-movelist-spoiler (staging pass 8-9-11 M5): the move list stops at the ply on the board, so
      // the answer and the later challenges are not on the page while the member guesses.
      const moves = page.getByTestId("lesson-moves");
      await expect(moves.locator('[aria-current="step"]')).toHaveText("12…Rd8");
      for (const answer of ["13.Rxd7", "16.Qb8+", "17.Rd8#"]) await expect(moves).not.toContainText(answer);
      expect(await page.content()).not.toContain(">13.Rxd7<");
    });

    await test.step("Show Me plays 13.Rxd7: shown costs a star", async () => {
      await lesson.fresh();
      await page.getByTestId("lesson-show").click();
      await expect(lesson.player).toHaveAttribute("data-phase", "answered");
      await expect(page.locator('[data-badge="best"][data-square-badge="d7"]')).toBeVisible();
      await expect(page.getByTestId("lesson-stars-line")).toHaveText("2 of 3 stars so far");
    });

    await test.step("16.Qb8+ shown, 17.Rd8# found → 1 star and the sentence", async () => {
      await lesson.playUntilGuess();
      await lesson.fresh();
      await page.getByTestId("lesson-show").click();
      await expect(page.getByTestId("lesson-stars-line")).toHaveText("1 of 3 stars so far");
      await lesson.playUntilGuess();
      await lesson.move("d1", "d8");
      await expect(page.getByTestId("lesson-done-line")).toHaveText("Lesson finished · 1 of 3 stars");
      await lesson.finish();
      await expect(page.getByTestId("lesson-complete-stars")).toHaveAttribute("aria-label", "1 of 3 stars");
      await expect(page.getByTestId("lesson-complete-sentence")).toHaveText(
        "You found 1 of Morphy's 3 moves on the first try; the coach showed you 13.Rxd7 and 16.Qb8+.",
      );
      // This member's event only: lesson-resume and owner-script show the same move on other workers, and the server
      // sink is shared by the run (CI run 53001453692 counted 2).
      await telemetry.expect(
        "learn_lesson_checkpoint",
        { slug: "morphy-opera-game", ply: 25, result: "shown" },
        { count: 1, source: "server", distinctId: await viewerRef(page) },
      );
    });
  },
);

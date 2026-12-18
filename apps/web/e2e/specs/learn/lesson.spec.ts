// The legend lesson, end to end (phase-08 plan §12.3 `lesson.spec.ts`, S7, S8; owner test "Opera lesson"). Persona
// `learn-fresh` (no lesson progress), the Opera Game with Playwright's clock:
//   leave at ply 22 → reopen → the player resumes at challenge 1's prompt (ply 24; fix-r3 resumePlyOf; ply 22 reached the server);
//   Play → the lesson stops before 13.Rxd7 → d1d7 → the `best` badge → Hint at 16.Qb8+ (a ring on b3) → b3b8 →
//   d1d8 → Finish → 2 stars + the design sentence; the legend page island reads "Lessons with Morphy · 1 of 1";
//   Replay for 3 Stars → 3 stars; a 1-star replay → "Best: 3 stars" kept.
// Telemetry: `learn_lesson_completed {stars: 2}` exactly once (server sink), `learn_lesson_complete_viewed` (client);
// no event carries a move. Data: rows written by LRN-2 itself on rc-p8-dev-pg; the lesson built and published by J7.
import { CORRECT_25, expect, installPausedClock, INTRO_FIRST, legendIslandPill, LESSON, LessonPage, lease, OPERA_SOURCE, PROMPT_25, START_PLY, test, viewerRef } from "./_lib/lesson";

test.describe.configure({ mode: "serial" });

test(
  "Opera lesson: resume at 22, guess, hint, finish with 2 stars; Best kept after a 1-star replay",
  {
    tag: [
      "@p8",
      "@smoke",
      "@local-only",
      "@state:V3LessonPlayer.narrating",
      "@state:V3LessonGuess.guess",
      // The run narrates, then stops for 13.Rxd7: both phases on the player and on its guess board (one screen).
      "@state:V3LessonPlayer.guess",
      "@state:V3LessonGuess.narrating",
      "@state:V3LessonComplete.default",
    ],
  },
  async ({ page, browser, telemetry }, testInfo) => {
    test.setTimeout(360_000);
    await lease(page, testInfo, "learn-fresh");
    const ref = await viewerRef(page);
    for (const san of ["Rxd7", "Qb8+", "Rd8#", "d1d7", "b3b8", "d1d8"]) telemetry.forbid(san);
    await installPausedClock(page);
    const lesson = new LessonPage(page);
    const posts = lesson.recordProgressPosts();

    await test.step("a page view is not a start; Play Lesson autoplays one ply per 2 s", async () => {
      await lesson.open();
      await expect(lesson.player).toHaveAttribute("data-phase", "watch");
      expect(await lesson.ply()).toBe(START_PLY);
      await expect(lesson.text()).toContainText(INTRO_FIRST);
      await expect(lesson.primary()).toHaveText("Play Lesson");
      await expect(page.getByTestId("lesson-challenge")).toHaveAttribute("aria-label", "Challenge 1 of 3");
      await expect(page.getByRole("grid", { name: "Lesson board. Start position" })).toBeVisible();
      expect(posts).toHaveLength(0);
      await lesson.primary().click();
      await lesson.playUntilPly(22);
      await expect(lesson.text()).toContainText(OPERA_SOURCE.narration["22"]!);
      await expect(page.getByRole("grid", { name: "Lesson board. After 11…Nbd7" })).toBeVisible();
    });

    await test.step("leave at ply 22: the idle flush saves ply 22; reopening resumes at the current challenge's prompt", async () => {
      await lesson.primary().click(); // Pause
      await expect(lesson.player).not.toHaveAttribute("data-playing", "");
      const saved = page.waitForResponse((r) => r.url().includes("/api/learn/lessons/morphy-opera-game/progress") && r.status() === 200);
      await lesson.fresh();
      await page.clock.runFor(30_000);
      const res = await saved;
      // The saved resume point is the paused ply (22), never a queued autoplay ply.
      const sent = res.request().postDataJSON() as { events?: { type: string; ply?: number }[] };
      expect((sent.events ?? []).filter((e) => e.type === "position").map((e) => e.ply).at(-1)).toBe(22);
      await lesson.open();
      // fix-r3 (staging 2026-12-04, resumePlyOf): a resume starts at the prompt of the challenge being worked toward:
      // the first checkpoint after ply 22 is 13.Rxd7 (ply 25), so the player opens at ply 24 waiting for the guess,
      // under "Challenge 1 / 3" (fix-r8: this step expected the raw saved ply, which predates fix-r3).
      expect(await lesson.ply()).toBe(24);
      await expect(lesson.player).toHaveAttribute("data-phase", "guess");
      await expect(lesson.text()).toHaveText(PROMPT_25);
    });

    await test.step("guess 13.Rxd7 first try: the best badge", async () => {
      await lesson.playUntilGuess();
      expect(await lesson.ply()).toBe(24);
      await expect(lesson.text()).toHaveText(PROMPT_25);
      await expect(page.getByTestId("lesson-guess-cta")).toHaveText("Play Morphy's Move on the Board");
      await lesson.move("d1", "d7");
      await expect(page.locator('[data-badge="best"][data-square-badge="d7"]')).toBeVisible();
      await expect(lesson.text()).toContainText(CORRECT_25);
    });

    await test.step("16.Qb8+ after a hint (a ring on b3), then 17.Rd8#", async () => {
      await lesson.playUntilGuess();
      expect(await lesson.ply()).toBe(30);
      await lesson.fresh();
      await page.getByTestId("lesson-hint").click();
      await expect(page.getByTestId("lesson-hint")).toBeDisabled();
      await expect(page.locator('[data-square="b3"] [data-mark="ring"], [data-mark="ring"]').first()).toBeVisible();
      await lesson.move("b3", "b8");
      await expect(page.locator('[data-badge="brilliant"][data-square-badge="b8"]')).toBeVisible();
      await expect(page.getByTestId("lesson-stars-line")).toHaveText("2 of 3 stars so far");
      await lesson.playUntilGuess();
      await lesson.move("d1", "d8");
      await expect(lesson.player).toHaveAttribute("data-phase", "done");
      await expect(page.getByTestId("lesson-done-line")).toHaveText("Lesson finished · 2 of 3 stars");
      await expect(lesson.text()).toHaveText(OPERA_SOURCE.outro);
    });

    await test.step("Finish → 2 stars and the design sentence; the milestone", async () => {
      await lesson.finish();
      await expect(page.getByTestId("lesson-complete-stars")).toHaveAttribute("aria-label", "2 of 3 stars");
      await expect(page.getByTestId("lesson-complete-sentence")).toHaveText("You found 2 of Morphy's 3 moves on the first try and used one hint on 16.Qb8+.");
      await expect(page.getByTestId("lesson-complete-milestone")).toHaveText("Milestone · first legend lesson finished");
      await expect(page.getByTestId("lesson-complete-last")).toHaveText("You finished every Morphy lesson.");
      await expect(page.getByTestId("lesson-complete-play-it-out")).toHaveAttribute("href", "/play/legend/opera-game?entry=lesson");
      await expect(page.getByTestId("lesson-complete-board")).toHaveAttribute("aria-label", "Final position: Rd8 is checkmate.");
      expect(posts.every((s) => s === 200)).toBe(true);
      await telemetry.expect("learn_lesson_completed", { slug: "morphy-opera-game", stars: 2 }, { count: 1, source: "server", distinctId: ref });
      await telemetry.expect("learn_lesson_started", { slug: "morphy-opera-game", from: "legend" }, { source: "server", distinctId: ref });
      await telemetry.expect("learn_lesson_complete_viewed", { slug: "morphy-opera-game", stars: 2, milestone: true }, { source: "client" });
    });

    await test.step("the legend page island reads 1 of 1", async () => {
      expect(await legendIslandPill(page, browser)).toBe(" · 1 of 1");
    });

    await test.step("Replay for 3 Stars → 3 stars; then a 1-star run keeps Best: 3 stars", async () => {
      await page.goto(`${LESSON}/complete?run=none&from=legend`);
      await page.getByTestId("lesson-complete-replay").click();
      await lesson.player.waitFor();
      await lesson.primary().click();
      await lesson.playUntilGuess();
      await lesson.move("d1", "d7");
      await lesson.playUntilGuess();
      await lesson.move("b3", "b8");
      await lesson.playUntilGuess();
      await lesson.move("d1", "d8");
      await lesson.finish();
      await expect(page.getByTestId("lesson-complete-stars")).toHaveAttribute("aria-label", "3 of 3 stars");
      await expect(page.getByTestId("lesson-complete-replay")).toHaveCount(0);
      await expect(page.getByTestId("lesson-complete-milestone")).toHaveCount(0);

      await lesson.open();
      await lesson.primary().click();
      for (let i = 0; i < 3; i++) {
        await lesson.playUntilGuess();
        await lesson.fresh();
        await page.getByTestId("lesson-show").click();
      }
      await expect(lesson.player).toHaveAttribute("data-phase", "done");
      await lesson.finish();
      await expect(page.getByTestId("lesson-complete-stars")).toHaveAttribute("aria-label", "1 of 3 stars");
      await expect(page.getByTestId("lesson-complete-best")).toHaveText("Best: 3 stars");
      await expect(page.getByTestId("lesson-complete-sentence")).toHaveText(
        "You found 0 of Morphy's 3 moves on the first try; the coach showed you 13.Rxd7, 16.Qb8+ and 17.Rd8#.",
      );
      await telemetry.expect("learn_lesson_completed", { slug: "morphy-opera-game" }, { count: 3, source: "server", distinctId: ref });
    });
  },
);

test(
  "an offline completion is saved on the device and syncs exactly once when the connection returns",
  { tag: ["@p8", "@local-only", "@state:V3LessonPlayer.saving_offline"] },
  async ({ page, context, telemetry }, testInfo) => {
    test.setTimeout(300_000);
    await lease(page, testInfo, "learn-fresh");
    const ref = await viewerRef(page);
    await installPausedClock(page);
    const lesson = new LessonPage(page);
    const completes: number[] = [];
    page.on("response", (res) => {
      const body = res.request().postData() ?? "";
      if (res.request().method() === "POST" && res.url().includes("/api/learn/lessons/morphy-opera-game/progress") && body.includes('"type":"complete"')) {
        completes.push(res.status());
      }
    });
    await lesson.open();
    await lesson.primary().click();
    await lesson.playUntilGuess();
    await lesson.move("d1", "d7");
    await lesson.playUntilGuess();
    await lesson.move("b3", "b8");
    await lesson.playUntilGuess();

    await context.setOffline(true);
    await lesson.board.makeMove("d1", "d8");
    await expect(lesson.player).toHaveAttribute("data-phase", "done");
    await page.getByTestId("lesson-finish").click();
    for (let i = 0; i < 20; i++) await page.clock.runFor(250);
    await expect(page.getByTestId("lesson-saving-offline")).toContainText("Lesson finished · saved on this device.");
    expect(completes).toHaveLength(0);

    await lesson.fresh().catch(() => undefined);
    await context.setOffline(false);
    await lesson.fresh();
    const done = /\/learn\/lessons\/morphy-opera-game\/complete\?run=/;
    for (let i = 0; i < 80 && !done.test(page.url()); i++) {
      await page.clock.runFor(250);
      await page.waitForTimeout(250);
    }
    await page.waitForURL(done, { timeout: 30_000 });
    await expect(page.getByTestId("lesson-complete-stars")).toHaveAttribute("aria-label", "3 of 3 stars");
    expect(completes).toEqual([200]);
    await telemetry.expect("learn_lesson_completed", { slug: "morphy-opera-game", stars: 3 }, { count: 1, source: "server", distinctId: ref });
  },
);

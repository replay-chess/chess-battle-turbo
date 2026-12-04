// Resume (phase-08 plan §12.3 `lesson-resume.spec.ts`, S7 `watch_paused` "resume at lastPly"): persona
// `learn-lesson-progress` holds the Opera Game IN_PROGRESS at ply 22 (no checkpoint answered; written by the P8 persona
// writer from the J7-built lesson). fix-r3: the player opens at the start of the current challenge, challenge 1's
// prompt at ply 24, in `guess` (no attempt counted: `start {resume: true}`); the legend page's member island and LRN-1 read "0 of 1" for Morphy. The plan's Morphy–Anderssen lesson is not
// authored yet (owner content), so the Opera Game is the resumed lesson. Data: rc-p8-dev-pg.
import { expect, installPausedClock, legendIslandPill, LessonPage, lease, test } from "./_lib/lesson";

test.describe.configure({ mode: "serial" });

test(
  "an in-progress lesson resumes at its current challenge; the legend island and LRN-1 read 0 of 1",
  { tag: ["@p8", "@local-only", "@state:V3LessonPlayer.resume", "@state:V3LegendDetail.lesson_in_progress"] },
  async ({ page, browser, telemetry }, testInfo) => {
    test.setTimeout(240_000);
    await lease(page, testInfo, "learn-lesson-progress");
    await installPausedClock(page);
    const lesson = new LessonPage(page);
    await lesson.open("?from=legend");
    // fix-r3: the resume point is the start of the current challenge (its prompt): the saved ply 22 lies before
    // challenge 1 (ply 25), so the player opens at ply 24 in `guess`, and the header names challenge 1.
    expect(await lesson.ply()).toBe(24);
    await expect(lesson.player).toHaveAttribute("data-phase", "guess");
    await expect(page.locator('[data-testid="lesson-challenge"]:visible').first()).toHaveAttribute("aria-label", "Challenge 1 of 3");

    const api = await page.request.get("/api/learn/progress?legend=paul-morphy");
    expect(api.status()).toBe(200);
    const summary = ((await api.json()) as { data: { legends: { done: number; total: number; nextSlug: string | null; lessons: { status: string }[] }[] } }).data;
    expect(summary.legends[0]).toMatchObject({ done: 0, total: 1, nextSlug: "morphy-opera-game", lessons: [{ status: "in_progress" }] });

    // The challenge is answered from there; the run's start says resume (no attempt counted).
    await lesson.move("d1", "d7");
    await telemetry.expect("learn_lesson_started", { slug: "morphy-opera-game", resume: true, attempt_no: 1 }, { count: 1, source: "server" });

    expect(await legendIslandPill(page, browser)).toBe(" · 0 of 1");
  },
);

// regression: lesson-replay-restarts (2026-12-04 staging pass, Learn minor 5): a member who had finished the Opera lesson
// left a replay mid-challenge and came back to the intro ("Play Lesson" at the start). The plan's resume rule (S7,
// acceptance 10) holds for a replay too: `complete` clears the row's lastPly, a replay's position events set it again.
test(
  "a replay of a completed lesson, left mid-way, resumes at its last ply @p8",
  { tag: ["@p8", "@local-only", "@state:V3LessonPlayer.resume"] },
  async ({ page }, testInfo) => {
    // A whole run and most of a replay, one autoplay step at a time under the paused clock (each step refreshes the
    // session and waits for the worker's registration, which the paused clock holds back: ~9 s a step).
    test.setTimeout(900_000);
    await lease(page, testInfo, "learn-fresh");
    await installPausedClock(page);
    const lesson = new LessonPage(page);

    // Finish the lesson once (the coach shows every move: the quickest complete run).
    await lesson.open();
    await lesson.primary().click();
    for (let i = 0; i < 3; i++) {
      await lesson.playUntilGuess();
      await lesson.fresh();
      await page.getByTestId("lesson-show").click();
    }
    await expect(lesson.player).toHaveAttribute("data-phase", "done");
    await lesson.finish();

    // A completed lesson with no replay in progress opens at the start.
    await lesson.open();
    expect(await lesson.ply()).toBe(18);
    await expect(lesson.primary()).toHaveText("Play Lesson");

    // Replay: answer challenge 1, play on to challenge 2, leave (the answer's flush and the idle flush save lastPly).
    await lesson.primary().click();
    await lesson.playUntilGuess();
    await lesson.move("d1", "d7");
    await lesson.playUntilGuess();
    const left = await lesson.ply();
    expect(left).toBeGreaterThan(24);
    const saved = page.waitForResponse((r) => r.url().includes("/api/learn/lessons/morphy-opera-game/progress") && r.status() === 200);
    await lesson.fresh();
    await page.clock.runFor(30_000);
    await saved;

    await lesson.open();
    expect(await lesson.ply(), "the replay resumes where it was left, not at the intro").toBe(left);
    // A resume at a checkpoint opens in `guess` (S7); fix-r3: the header names that challenge (it read "Challenge 1 / 3").
    await expect(lesson.player).toHaveAttribute("data-phase", "guess");
    await expect(page.locator('[data-testid="lesson-challenge"]:visible').first()).toHaveAttribute("aria-label", "Challenge 2 of 3");
  },
);

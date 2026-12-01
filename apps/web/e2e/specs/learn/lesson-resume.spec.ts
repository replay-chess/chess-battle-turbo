// Resume (phase-08 plan §12.3 `lesson-resume.spec.ts`, S7 `watch_paused` "resume at lastPly"): persona
// `learn-lesson-progress` holds the Opera Game IN_PROGRESS at ply 22 (no checkpoint answered; written by the P8 persona
// writer from the J7-built lesson). The player opens at ply 22 with "Resume" (no attempt counted: `start {resume:
// true}`); the legend page's member island and LRN-1 read "0 of 1" for Morphy. The plan's Morphy–Anderssen lesson is not
// authored yet (owner content), so the Opera Game is the resumed lesson. Data: rc-p8-dev-pg.
import { expect, installPausedClock, legendIslandPill, LessonPage, lease, test } from "./_lib/lesson";

test.describe.configure({ mode: "serial" });

test(
  "an in-progress lesson resumes at its last ply; the legend island and LRN-1 read 0 of 1",
  { tag: ["@p8", "@local-only", "@state:V3LessonPlayer.resume", "@state:V3LegendDetail.lesson_in_progress"] },
  async ({ page, browser, telemetry }, testInfo) => {
    test.setTimeout(240_000);
    await lease(page, testInfo, "learn-lesson-progress");
    await installPausedClock(page);
    const lesson = new LessonPage(page);
    await lesson.open("?from=legend");
    expect(await lesson.ply()).toBe(22);
    await expect(lesson.player).toHaveAttribute("data-phase", "watch");
    await expect(lesson.primary()).toHaveText("Resume");
    await expect(lesson.text()).toHaveText("Black blocks with the knight. It is pinned to the king.");
    await expect(page.getByTestId("lesson-moves").locator('[aria-current="step"]')).toHaveText("11…Nbd7");

    const api = await page.request.get("/api/learn/progress?legend=paul-morphy");
    expect(api.status()).toBe(200);
    const summary = ((await api.json()) as { data: { legends: { done: number; total: number; nextSlug: string | null; lessons: { status: string }[] }[] } }).data;
    expect(summary.legends[0]).toMatchObject({ done: 0, total: 1, nextSlug: "morphy-opera-game", lessons: [{ status: "in_progress" }] });

    // Resume plays on from ply 22; the run's start says resume (no attempt counted).
    await lesson.primary().click();
    await lesson.playUntilGuess();
    expect(await lesson.ply()).toBe(24);
    await lesson.move("d1", "d7");
    await telemetry.expect("learn_lesson_started", { slug: "morphy-opera-game", resume: true, attempt_no: 1 }, { count: 1, source: "server" });

    expect(await legendIslandPill(page, browser)).toBe(" · 0 of 1");
  },
);

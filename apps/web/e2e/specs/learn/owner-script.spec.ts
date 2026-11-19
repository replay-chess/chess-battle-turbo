// The owner test script as a member (phase-08 plan §1.2 steps 5–13), walked in the owner's order on a desktop and a
// phone with a screenshot per step (see _lib/owner-script.ts). Real data on the stack: persona `learn-fresh` for the
// legend games, the lesson and the drill; `learn-opening-due` for a due opening line; P5's `outbox` for a graded bank
// session and `learn-caughtup-fork` for the caught-up page. Games are played against the browser engine and analysed
// by the worker; lesson progress goes through LRN-2, drill grades through LRN-3, attempts through W1. Step 14 needs
// Phase 6 (not in this base): learn-lights-up.spec.ts S16 (`@p6-merged`) covers it once P6 is merged.
//
// Two notes on the script itself, both from the product's rules, not from this walk:
//   - Step 5 "Play 24.Rxd4, then resign → Full Review": a game shorter than ANALYSIS_MIN_PLIES (6) is never analysed
//     (P3), so the walk plays two more moves after 24.Rxd4 before it resigns.
//   - Step 13: no published lesson carries the `fork` theme yet (owner content), so the cards read "Legend lesson" and
//     "Morphy's Opera Game · 4 min" (J7's 240 s), the fallback wording, instead of "…on your top theme … · 6 min".
import { mergeTests, type Browser, type Page, type TestInfo } from "@playwright/test";
import { refreshSessionClaims, signIn } from "../../fixtures/auth";
import { ChessBoardHelper } from "../../fixtures/chess-board";
import { test as timeTest } from "../../fixtures/time";
import { poolSlot } from "../../fixtures/users";
import { DEVICES, type DeviceName } from "../review/_lib/devices";
import {
  expect,
  forbidSolutions,
  gotoOk,
  itemsById,
  openSummary,
  poolUserEmail,
  serverClock,
  sessionPayload,
  solveAndGradeAll,
  test as trainTest,
  waitForSession,
} from "../train/_lib/train";
import { installPausedClock, LessonPage } from "./_lib/lesson";
import { drillMove, ITALIAN_USER_MOVES, positionsCta, shot, visible } from "./_lib/owner-script";

const test = mergeTests(trainTest, timeTest);
test.describe.configure({ mode: "serial" });

const LESSON_SLUG = "morphy-opera-game";
/** The practice set's order (GC practice-set): Next cycles KT → BF → AK → TS → Opera Game → KT. */
const CYCLE: [slug: string, header: RegExp][] = [
  ["byrne-fischer-1956", /Byrne vs Fischer/],
  ["anderssen-kieseritzky-1851", /Anderssen vs Kieseritzky/],
  ["topalov-shirov-1998", /Topalov vs Shirov/],
  ["opera-game", /Morphy vs Brunswick/],
  ["kasparov-topalov-1999", /Kasparov vs Topalov/],
];
/** After the caught-up persona's 08:00 release (P5's bank-states spec). */
const CAUGHT_UP_AT = new Date("2026-11-10T12:00:00Z");

const board = (page: Page) => page.locator('[data-testid="game-board-container"]');
/**
 * The lesson's Play Lesson / Pause / Resume control: the side panel's primary button on desktop, the footer
 * transport's play toggle on phones (its aria-label carries the same words).
 */
const lessonToggle = (page: Page, device: DeviceName) =>
  device === "desktop-1440" ? page.getByTestId("lesson-primary") : page.getByTestId("lesson-transport-phone").locator("button[aria-pressed]");
async function expectToggle(page: Page, device: DeviceName, label: string): Promise<void> {
  if (device === "desktop-1440") await expect(lessonToggle(page, device)).toHaveText(label);
  else await expect(lessonToggle(page, device)).toHaveAttribute("aria-label", label);
}
const gameRef = (page: Page) => new URL(page.url()).pathname.split("/")[2]!;

async function archiveRefs(page: Page): Promise<string[]> {
  const res = await page.request.get("/api/me/games?limit=30");
  expect(res.status()).toBe(200);
  return ((await res.json()) as { data: { ref: string }[] }).data.map((g) => g.ref);
}

async function nextGame(page: Page, prev: string): Promise<string> {
  await page.waitForURL((u) => /\/game\//.test(u.pathname) && !u.pathname.endsWith(prev), { timeout: 120_000, waitUntil: "commit" });
  await new ChessBoardHelper(page).waitForBoard();
  return gameRef(page);
}

async function resignToCard(page: Page): Promise<void> {
  const helper = new ChessBoardHelper(page);
  await helper.resign();
  await expect(helper.gameResult()).toContainText("Defeat", { timeout: 30_000 });
}

/**
 * A page in a new context on the real clock, signed in afresh as the same member, on the same device. (Copying the
 * storage state of a page under `installPausedClock` carries session cookies whose lifetimes were computed on the fake
 * clock, which minutes of real time can leave expired: the island then rightly hides itself.)
 */
async function realClockPage(browser: Browser, device: DeviceName, email: string): Promise<Page> {
  const context = await browser.newContext(DEVICES[device]);
  const real = await context.newPage();
  await signIn(real, email, "");
  return real;
}

for (const device of ["desktop-1440", "android"] as DeviceName[]) {
  test.describe(`owner script as a member (${device})`, { tag: ["@p8", "@owner-script", "@local-only"] }, () => {
    test.use({ ...DEVICES[device], timezoneId: "UTC", serviceWorkers: "block" });

    test("steps 5–7: legend practice from the catalogue", async ({ page, persona }, testInfo: TestInfo) => {
      test.setTimeout(900_000);
      await persona("learn-fresh");
      await refreshSessionClaims(page);
      const helper = new ChessBoardHelper(page);
      let first = "";

      await test.step("5a. /legends/positions → Kasparov vs Topalov → Play vs Bot → the 30 s study phase", async () => {
        await gotoOk(page, "/legends/positions");
        await expect(page.getByTestId("positions-browser")).toHaveAttribute("data-selected", "kasparov-topalov-1999");
        const cta = positionsCta(page);
        await expect(cta).toHaveAttribute("data-visitor", "member", { timeout: 30_000 });
        await expect(cta.locator('[data-cta-label="member"]')).toHaveText("Play vs Bot");
        await shot(page, testInfo, device, "r05a-catalogue-member");
        await cta.click();
        first = await nextGame(page, "-");
        await expect(visible(page, "legend-study-card")).toBeVisible({ timeout: 30_000 });
        await expect(visible(page, "legend-study-card")).toContainText(/Study the position/i);
        await expect(page.getByTestId("legend-game-header")).toContainText("Kasparov vs Topalov");
        await shot(page, testInfo, device, "r05a-study");
      });

      await test.step("5b. I'm Ready → 24.Rxd4 → resign → 'You found 24.Rxd4, the move Kasparov played.'", async () => {
        await visible(page, "study-ready").click();
        await helper.waitForTurn("w", 30_000);
        await helper.makeMove("d1", "d4");
        await helper.waitForTurn("b", 10_000);
        await helper.waitForTurn("w", 60_000);
        for (let i = 0; i < 2; i++) {
          await helper.playValidMove("w");
          await helper.waitForTurn("b", 10_000).catch(() => undefined);
          await helper.waitForTurn("w", 60_000);
        }
        await resignToCard(page);
        await expect(page.getByTestId("legend-teaser-head")).toHaveText("You found 24.Rxd4, the move Kasparov played.", { timeout: 60_000 });
        await shot(page, testInfo, device, "r05b-found-rxd4");
      });

      await test.step("5c. Full Review → /review/<ref> → summary; Compare with Kasparov → /review/<ref>/legend", async () => {
        const compare = visible(page, "legend-compare");
        await expect(compare).toHaveText("Compare with Kasparov", { timeout: 180_000 });
        await expect(compare).toHaveAttribute("href", `/review/${first}/legend`);
        const review = page.locator(`a[href^="/review/${first}"]:not([href$="/legend"])`).filter({ visible: true }).first();
        await expect(review).toBeVisible({ timeout: 180_000 });
        await review.click();
        await page.waitForURL(new RegExp(`/review/${first}`), { timeout: 120_000 });
        await expect(page.getByTestId("review-summary").filter({ visible: true }).first()).toBeVisible({ timeout: 120_000 });
        await shot(page, testInfo, device, "r05c-review-summary");
        await gotoOk(page, `/review/${first}/legend`);
        await expect(page.getByTestId("compare-panel")).toContainText("You vs Kasparov", { timeout: 120_000 }); // the h1 on desktop, the top bar title on phones
        await shot(page, testInfo, device, "r05c-compare-kasparov");
      });

      let third = "";
      await test.step("6a. back on the result card: Rematch · as Black → game 2, colours swapped, no study", async () => {
        await gotoOk(page, `/game/${first}`);
        await visible(page, "legend-rematch").click();
        const second = await nextGame(page, first);
        await expect(board(page)).toHaveAttribute("data-player-color", "b", { timeout: 30_000 });
        await expect(page.getByTestId("legend-game-header")).toContainText("game 2");
        await expect(page.getByTestId("legend-study-card")).toHaveCount(0);
        await shot(page, testInfo, device, "r06a-rematch-game2-black");

        // 6b. Restart mid-game: same colour, the interrupted game is aborted and never shows in /games.
        for (let i = 0; i < 2; i++) {
          await helper.waitForTurn("b", 60_000);
          await helper.playValidMove("b");
          await helper.waitForTurn("w", 10_000).catch(() => undefined);
        }
        await helper.waitForTurn("b", 60_000);
        // The row's Restart and a popover on desktop; the action bar's Restart and a bottom sheet on phones.
        await page.locator('[data-testid="legend-restart"]:visible, [data-testid="legend-restart-bar"]:visible').first().click();
        await expect(page.locator('[data-testid="restart-confirm-popover"]:visible, [data-testid="restart-confirm-sheet"]:visible').first()).toContainText(
          "Restart from the position?",
        );
        await shot(page, testInfo, device, "r06b-restart-confirm");
        await visible(page, "restart-confirm").click();
        third = await nextGame(page, second);
        await expect(page.getByTestId("legend-game-header")).toContainText("game 3");
        await expect(board(page)).toHaveAttribute("data-player-color", "b", { timeout: 30_000 });
        expect(await archiveRefs(page), "the interrupted game never shows in /games").not.toContain(second);
        await shot(page, testInfo, device, "r06b-restarted-game3");
      });

      let last = "";
      await test.step("6c. Restart on the result card: the finished game stays in /games", async () => {
        await helper.waitForTurn("b", 60_000);
        await resignToCard(page);
        await visible(page, "legend-restart-over").click();
        last = await nextGame(page, third);
        await expect(page.getByTestId("legend-game-header")).toContainText("game 4");
        await expect.poll(async () => (await archiveRefs(page)).includes(third), { timeout: 15_000 }).toBe(true);
        await gotoOk(page, "/games");
        await expect(page.locator(`a[href*="${third}"]`).first()).toBeAttached({ timeout: 60_000 });
        await shot(page, testInfo, device, "r06c-games-list");
        await gotoOk(page, `/game/${last}`);
        await helper.waitForBoard();
      });

      await test.step("6d. Next position cycles KT → BF → AK → TS → Opera Game → KT", async () => {
        for (const [slug, header] of CYCLE) {
          await resignToCard(page);
          const next = visible(page, "legend-next");
          await expect(next).toHaveAttribute("href", `/play/legend/${slug}?entry=next`);
          await next.click();
          last = await nextGame(page, last);
          await expect(page.getByTestId("legend-game-header")).toContainText(header);
          await shot(page, testInfo, device, `r06d-next-${slug}`);
        }
      });

      await test.step("7. reload mid-game: the same position, clocks and move list", async () => {
        const study = visible(page, "study-ready");
        if (await study.isVisible().catch(() => false)) await study.click();
        await helper.waitForTurn("w", 60_000);
        await helper.playValidMove("w");
        await helper.waitForTurn("b", 10_000).catch(() => undefined);
        await helper.waitForTurn("w", 60_000);
        const plyBefore = await board(page).getAttribute("data-ply");
        const engineClock = page.getByTestId("player-bar-top").locator('[role="timer"]');
        const clockBefore = await engineClock.textContent();
        await shot(page, testInfo, device, "r07-before-reload");
        await page.reload();
        await helper.waitForBoard();
        expect(gameRef(page)).toBe(last);
        await expect(board(page)).toHaveAttribute("data-ply", plyBefore ?? "", { timeout: 30_000 });
        await expect(engineClock).toHaveText(clockBefore ?? "", { timeout: 10_000 });
        await shot(page, testInfo, device, "r07-after-reload");
      });
    });

    test("step 8: Morphy's page → Opera Game, move 10 → Learn › Legends → Back to Morphy", async ({ page, persona }, testInfo) => {
      test.setTimeout(300_000);
      await persona("learn-fresh");
      await refreshSessionClaims(page);
      const helper = new ChessBoardHelper(page);
      await gotoOk(page, "/legends/paul-morphy");
      const play = page.getByTestId("legend-positions").getByTestId("legend-row-play").first();
      await expect(play).toHaveAttribute("href", "/play/legend/opera-game?entry=legend", { timeout: 30_000 });
      await shot(page, testInfo, device, "r08-morphy-positions");
      await play.click();
      await nextGame(page, "-");
      await expect(visible(page, "legend-study-card")).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId("legend-game-header")).toContainText("Morphy vs Brunswick & Isouard · Paris Opera 1858");
      if (device === "desktop-1440") {
        await expect(page.locator('nav a[aria-current="page"]:visible').filter({ hasText: "Legends" })).toHaveCount(1);
      } else {
        // Phones play full screen: the top bar's back control returns to Morphy (S4 "the phone Back to Morphy").
        await expect(visible(page, "shell-back")).toHaveAttribute("href", "/legends/paul-morphy");
      }
      await shot(page, testInfo, device, "r08-opera-study-learn-nav");
      await visible(page, "study-ready").click();
      await helper.waitForTurn("w", 30_000);
      await helper.makeMove("c3", "b5");
      await helper.waitForTurn("w", 60_000);
      await resignToCard(page);
      const back = visible(page, "legend-back");
      await expect(back).toHaveText("Back to Morphy");
      await shot(page, testInfo, device, "r08-back-to-morphy");
      await back.click();
      await page.waitForURL(/\/legends\/paul-morphy$/);
    });

    test("steps 9, 10 and 12 (Train rows): the Opera Game lesson", async ({ page, persona, browser, telemetry }, testInfo) => {
      // Three full lesson runs on Playwright's clock, each write behind a fresh session token: ≈ 9 minutes on a phone.
      test.setTimeout(1_200_000);
      const me = await persona("learn-fresh");
      await refreshSessionClaims(page);
      for (const san of ["Rxd7", "Qb8+", "Rd8#", "d1d7", "b3b8", "d1d8"]) telemetry.forbid(san);

      await test.step("12a. /train before any lesson: plan step 3 'Legend lesson: …' and 'Legend lessons · Morphy 0 of 1'", async () => {
        await gotoOk(page, "/train");
        await expect(visible(page, "train-plan-step-3")).toContainText("Legend lesson: Morphy's Opera Game", { timeout: 120_000 });
        await expect(visible(page, "train-all-lessons")).toContainText("Morphy 0 of 1");
        await shot(page, testInfo, device, "r12a-train-before-lesson");
      });

      const lesson = new LessonPage(page);
      await test.step("9a. /legends/paul-morphy → Famous games → Opera Game → the lesson", async () => {
        await gotoOk(page, "/legends/paul-morphy");
        const card = page.getByTestId("legend-famous").getByTestId("famous-game-card").filter({ hasText: /Opera/ }).first();
        await expect(card).toHaveAttribute("href", new RegExp(`/learn/lessons/${LESSON_SLUG}`));
        await shot(page, testInfo, device, "r09a-morphy-famous-games");
        await card.click();
        await page.waitForURL(new RegExp(`/learn/lessons/${LESSON_SLUG}`), { timeout: 120_000 });
        await expect(lesson.player).toBeVisible({ timeout: 90_000 });
        // The rest of the lesson runs on Playwright's clock (autoplay advances only when the walk says so).
        await installPausedClock(page);
        await lesson.open();
        await expectToggle(page, device, "Play Lesson");
        await shot(page, testInfo, device, "r09a-lesson-start");
      });

      await test.step("10a. leave the lesson at move 12 and reopen it: it resumes there", async () => {
        await lessonToggle(page, device).click();
        await lesson.playUntilPly(22);
        await lessonToggle(page, device).click(); // Pause
        const saved = page.waitForResponse((r) => r.url().includes(`/api/learn/lessons/${LESSON_SLUG}/progress`) && r.status() === 200);
        await lesson.fresh();
        await page.clock.runFor(30_000);
        await saved;
        await lesson.open();
        expect(await lesson.ply()).toBe(22);
        await expectToggle(page, device, "Resume");
        await shot(page, testInfo, device, "r10a-resumed-at-move-12");
      });

      await test.step("9b. autoplay stops at 13.Rxd7; a hint at 16.Qb8+; 17.Rd8#; Finish → 2 of 3 stars", async () => {
        await lessonToggle(page, device).click();
        await lesson.playUntilGuess();
        expect(await lesson.ply()).toBe(24);
        await shot(page, testInfo, device, "r09b-stops-at-13-rxd7");
        await lesson.move("d1", "d7");
        await lesson.playUntilGuess();
        expect(await lesson.ply()).toBe(30);
        await lesson.fresh();
        await visible(page, "lesson-hint").click();
        await shot(page, testInfo, device, "r09b-hint-16-qb8");
        await lesson.move("b3", "b8");
        await lesson.playUntilGuess();
        await lesson.move("d1", "d8");
        await expect(lesson.player).toHaveAttribute("data-phase", "done");
        await lesson.finish();
        await expect(page.getByTestId("lesson-complete-stars")).toHaveAttribute("aria-label", "2 of 3 stars");
        await expect(page.getByTestId("lesson-complete-sentence")).toHaveText("You found 2 of Morphy's 3 moves on the first try and used one hint on 16.Qb8+.");
        await shot(page, testInfo, device, "r09b-lesson-complete-2-stars");
      });

      await test.step("9c + 12b. the legend island reads 'Lessons with Morphy · 1 of 1'; Train reads 'Morphy 1 of 1'", async () => {
        const real = await realClockPage(browser, device, me.email);
        const lrn1: string[] = [];
        real.on("response", (r) => {
          if (r.url().includes("/api/learn/progress")) lrn1.push(`${r.status()} ${new URL(r.url()).search}`);
        });
        try {
          await real.goto("/legends/paul-morphy");
          await expect(real.getByTestId("lesson-progress-island"), `LRN-1: ${lrn1.join(", ") || "no request"}`).not.toHaveAttribute("data-state", "loading", { timeout: 30_000 });
          testInfo.annotations.push({ type: "LRN-1", description: lrn1.join(", ") || "no request" });
          await expect(real.getByTestId("lesson-progress-island")).toContainText("Lessons with Morphy");
          await expect(real.getByTestId("lesson-progress-pill")).toHaveText(" · 1 of 1", { timeout: 30_000 });
          await shot(real, testInfo, device, "r09c-island-1-of-1");
          await gotoOk(real, "/train");
          await expect(visible(real, "train-all-lessons")).toContainText("Morphy 1 of 1", { timeout: 120_000 });
          await shot(real, testInfo, device, "r12b-train-lessons-1-of-1");
        } finally {
          await real.context().close();
        }
      });

      await test.step("10b. a replay for 3 stars, then a 1-star replay keeps 'Best: 3 stars'", async () => {
        await page.goto(`/learn/lessons/${LESSON_SLUG}/complete?run=none&from=legend`);
        await page.getByTestId("lesson-complete-replay").click();
        await lesson.player.waitFor();
        await lessonToggle(page, device).click();
        for (const [from, to] of [["d1", "d7"], ["b3", "b8"], ["d1", "d8"]] as const) {
          await lesson.playUntilGuess();
          await lesson.move(from, to);
        }
        await lesson.finish();
        await expect(page.getByTestId("lesson-complete-stars")).toHaveAttribute("aria-label", "3 of 3 stars");
        await shot(page, testInfo, device, "r10b-replay-3-stars");
        await lesson.open();
        await lessonToggle(page, device).click();
        for (let i = 0; i < 3; i++) {
          await lesson.playUntilGuess();
          await lesson.fresh();
          await visible(page, "lesson-show").click();
        }
        await expect(lesson.player).toHaveAttribute("data-phase", "done");
        await lesson.finish();
        await expect(page.getByTestId("lesson-complete-stars")).toHaveAttribute("aria-label", "1 of 3 stars");
        await expect(page.getByTestId("lesson-complete-best")).toHaveText("Best: 3 stars");
        await shot(page, testInfo, device, "r10b-1-star-best-3");
      });
    });

    test("step 11: the Italian stepper, the drill into the review queue, the due line in the runner", async ({ page, persona, serverNow }, testInfo) => {
      test.setTimeout(420_000);
      await persona("learn-fresh");
      await refreshSessionClaims(page);
      const fixed = new Date();
      fixed.setUTCMinutes(0, 0, 0);
      await serverNow.set(fixed);
      const step = page.getByTestId("stepper-step").filter({ visible: true }).first();

      let dueLabel = "";
      await test.step("11a. /openings/italian-game: Next, Previous, Play the Line (900 ms), Home/End", async () => {
        await gotoOk(page, "/openings/italian-game");
        await expect(step).toHaveText("Move 0 of 10");
        await visible(page, "stepper-next").click();
        await visible(page, "stepper-next").click();
        await expect(step).toHaveText("Move 2 of 10");
        await visible(page, "stepper-prev").click();
        await expect(step).toHaveText("Move 1 of 10");
        await visible(page, "stepper-play").click();
        await expect(visible(page, "stepper-play")).toHaveText("Pause");
        await expect(step).toHaveText("Move 3 of 10", { timeout: 5_000 });
        await shot(page, testInfo, device, "r11a-stepper-playing");
        await visible(page, "stepper-play").click();
        if (device === "desktop-1440") {
          await page.locator("h1").click();
          await page.keyboard.press("End");
          await expect(step).toHaveText("Move 10 of 10");
          await shot(page, testInfo, device, "r11a-stepper-end-key");
          await page.keyboard.press("Home");
          await expect(step).toHaveText("Move 0 of 10");
        }
      });

      await test.step("11b. Drill the Line: one wrong move slides back; 'Line complete' with the review date", async () => {
        await visible(page, "stepper-drill").click();
        await page.waitForURL(/\/learn\/openings\/drill\/italian-game/, { timeout: 120_000 });
        const drill = page.getByTestId("line-drill");
        await expect(drill).toHaveAttribute("data-ready", "", { timeout: 60_000 });
        const saved = page.waitForResponse((r) => /\/api\/learn\/openings\/italian-game\/drill$/.test(new URL(r.url()).pathname) && r.request().method() === "POST", { timeout: 60_000 });
        await drillMove(page, "e2", "e4");
        await expect(page.getByTestId("drill-step")).toHaveText("Move 2 of 10", { timeout: 10_000 });
        await drillMove(page, "b1", "c3");
        await expect(drill).toHaveAttribute("data-state", "wrong");
        await shot(page, testInfo, device, "r11b-wrong-move");
        await expect(drill).toHaveAttribute("data-state", "drilling", { timeout: 3_000 });
        await expect(page.getByTestId("drill-board").locator('[data-square="b1"] img')).toHaveCount(1);
        for (let i = 1; i < ITALIAN_USER_MOVES.length; i++) {
          await expect(page.getByTestId("drill-step")).toHaveText(`Move ${i * 2} of 10`, { timeout: 10_000 });
          await drillMove(page, ...ITALIAN_USER_MOVES[i]!);
        }
        const res = await saved;
        expect(res.status()).toBe(200);
        const card = ((await res.json()) as { data: { card: { dueLabel: string } } }).data.card;
        dueLabel = card.dueLabel;
        await expect(page.getByTestId("drill-save")).toHaveText(`Line complete. In your review queue · ${card.dueLabel}.`);
        testInfo.annotations.push({ type: "drill", description: `In your review queue · ${card.dueLabel}` });
        await shot(page, testInfo, device, "r11b-line-complete");
      });

      // §1.2 says "Opening lines · 0 due"; §8 (none due) and the hub row read "Next due {dueLabel}" with the line's date.
      await test.step("11c. /train shows the Opening lines row with nothing due: 'Next due <the drill's date>'", async () => {
        await gotoOk(page, "/train");
        const row = visible(page, "train-all-openings");
        await expect(row).toContainText("Opening lines", { timeout: 120_000 });
        await expect(row).toContainText(`Next due ${dueLabel}`);
        await shot(page, testInfo, device, "r11c-train-openings-0-due");
      });
      await serverNow.clear();
    });

    test("step 11 (due line): persona learn-opening-due drills its due line in the runner", async ({ page, persona }, testInfo) => {
      test.setTimeout(300_000);
      await test.step("11d. persona learn-opening-due: '1 due' → the runner's opening line → Good → the summary", async () => {
        await persona("learn-opening-due");
        await refreshSessionClaims(page);
        await gotoOk(page, "/train");
        const row = visible(page, "train-all-openings");
        await expect(row).toContainText("1 due", { timeout: 120_000 });
        await shot(page, testInfo, device, "r11d-train-openings-1-due");
        await row.click();
        await page.waitForURL(/\/train\/bank\/session\?s=/, { timeout: 120_000, waitUntil: "commit" });
        await expect(page.getByTestId("opening-line-item")).toBeVisible({ timeout: 60_000 });
        await expect(page.getByTestId("drill-board").filter({ visible: true }).first()).toBeVisible({ timeout: 60_000 });
        for (let i = 0; i < ITALIAN_USER_MOVES.length; i++) {
          // The step label sits in the side panel, which phones do not show: read it whether it is on screen or not.
          await expect(page.getByTestId("opening-line-item").getByTestId("drill-step").first()).toHaveText(`Move ${i * 2} of 10`, { timeout: 15_000 });
          await drillMove(page, ...ITALIAN_USER_MOVES[i]!);
        }
        await shot(page, testInfo, device, "r11d-runner-line-done");
        await visible(page, "trainer-grades").locator('[data-grade="good"]').click();
        await openSummary(page);
        await expect(page.getByTestId("summary-eyebrow")).toHaveText("Session summary · Opening lines");
        await shot(page, testInfo, device, "r11d-summary");
      });
    });

    test("step 12: Home's Play the Opera Game and ⌘K 'morphy'", async ({ page, persona }, testInfo) => {
      test.setTimeout(420_000);
      await persona("learn-fresh");
      await refreshSessionClaims(page);

      await test.step("12c. Home → Play the Opera Game → /play/legend/opera-game with the study phase", async () => {
        await gotoOk(page, "/home");
        const cta = visible(page, "home-start-legend");
        await expect(cta).toHaveAttribute("href", "/play/legend/opera-game?entry=home", { timeout: 120_000 });
        await shot(page, testInfo, device, "r12c-home");
        await cta.click();
        await nextGame(page, "-");
        await expect(page.getByTestId("legend-game-header")).toContainText("Morphy", { timeout: 120_000 });
        await expect(visible(page, "legend-study-card")).toBeVisible({ timeout: 30_000 });
        await shot(page, testInfo, device, "r12c-opera-study");
      });

      await test.step("12d. the command palette: 'morphy' lists Paul Morphy and opens /legends/paul-morphy", async () => {
        await gotoOk(page, "/train");
        await expect(page.getByTestId("train-hub")).toBeVisible({ timeout: 120_000 });
        const palette = page.getByTestId("command-palette");
        await expect(async () => {
          if (!(await palette.isVisible())) {
            const search = page.locator('[data-testid="shell-search-button"]:visible, [data-testid="shell-search-button-phone"]:visible').first();
            if (device === "desktop-1440" || !(await search.isVisible().catch(() => false))) await page.keyboard.press("ControlOrMeta+K");
            else await search.click();
          }
          await expect(palette).toBeVisible({ timeout: 2_000 });
        }).toPass({ timeout: 30_000, intervals: [500, 1_000, 2_000] });
        await page.keyboard.type("morphy");
        const item = page.getByTestId("palette-item-legend-paul-morphy");
        await expect(item).toContainText("Paul Morphy", { timeout: 30_000 });
        await shot(page, testInfo, device, "r12d-palette-morphy");
        await item.click();
        await page.waitForURL(/\/legends\/paul-morphy$/, { timeout: 120_000, waitUntil: "commit" });
        await expect(page.getByRole("heading", { level: 1 })).toContainText("Paul Morphy");
      });
    });

    test("step 13: a bank session's summary offers the Opera Game lesson", async ({ page, persona, telemetry }, testInfo) => {
      test.setTimeout(600_000);

      await test.step("13a. finish a bank session with a fork in it → 'Legend lesson: … Morphy's Opera Game'", async () => {
        await persona("outbox");
        await refreshSessionClaims(page);
        await gotoOk(page, "/train/bank/session");
        const ref = await waitForSession(page);
        const payload = await sessionPayload(page.request, ref);
        forbidSolutions(telemetry, payload.items);
        expect(await solveAndGradeAll(page, itemsById(payload), 10)).toBe(payload.items.length);
        await openSummary(page);
        const card = page.getByTestId("lesson-card");
        await expect(card).toHaveText(/^Legend lesson: .*Morphy's Opera Game · \d+ min$/);
        await expect(card).toHaveAttribute("href", `/learn/lessons/${LESSON_SLUG}?from=summary`);
        await card.scrollIntoViewIfNeeded();
        await shot(page, testInfo, device, "r13a-summary-lesson-card");
      });
    });

    test("step 13 (caught up): the caught-up page offers the Opera Game lesson", async ({ page, member, baseURL }, testInfo) => {
      test.setTimeout(300_000);
      await test.step("13b. clear the bank for the day → the caught-up page's lesson card", async () => {
        await member(poolUserEmail(testInfo));
        const { resetPersona } = await import("../../../scripts/dev/personas");
        await resetPersona(String(poolSlot(testInfo.parallelIndex, 0)), "learn-caughtup-fork", { now: CAUGHT_UP_AT, log: () => undefined });
        await refreshSessionClaims(page);
        const clock = await serverClock(page, baseURL!);
        clock.set(CAUGHT_UP_AT);
        await gotoOk(page, "/train/bank");
        await expect(page.locator('[data-testid="train-bank"][data-state="caughtup"]')).toBeVisible({ timeout: 120_000 });
        const card = page.getByTestId("lesson-card");
        await expect(card).toContainText("Legend lesson");
        await expect(card).toContainText("Morphy's Opera Game · 4 min");
        await card.scrollIntoViewIfNeeded();
        await shot(page, testInfo, device, "r13b-caughtup-lesson-card");
        await card.click();
        await page.waitForURL(new RegExp(`/learn/lessons/${LESSON_SLUG}\\?from=bank$`), { timeout: 120_000 });
        clock.clear();
      });
    });
  });
}

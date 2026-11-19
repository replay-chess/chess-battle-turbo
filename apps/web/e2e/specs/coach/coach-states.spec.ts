// Every coach board state on every device family, on real routes with rows from Postgres (phase-07 plan §12.5 "state
// coverage", §13 H1: "the state-coverage report shows every coach board state as real-data"). @p7
//
// The desktop boards' states are reached by the feature specs of this folder; the phone and tablet boards
// (V3iPhoneCoach, V3AndroidCoach, V3iPadPCoach, V3iPadLCoach) draw the same seven states, and each test below walks all
// seven on one device: `suggested` (coach-member's G-01 thread at ply 36), `explain` (the review's explain link),
// `typing` (a draft in the box), `streaming` (the `slow` fault, then Stop), `error` (`unverified_twice` → the
// engine-line fallback), `ratelimit` (coach-capped: today's fair use), `paywall` (coach-lapsing flipped to expired by
// set-membership.ts → the next question's 402). Each state is read from the screen's `data-board-state` and its own
// element, and the layout keeps the board and the composer (or the renew sheet) in the viewport.
import type { Page } from "@playwright/test";
import {
  ask,
  coachDevice,
  coachStateTags,
  COACH_STATES,
  composer,
  expect,
  flipMembership,
  openCoach,
  settled,
  tag,
  test,
  visibleTestId,
  withCoachFault,
  type CoachDevice,
} from "../../fixtures/coach";

test.describe.configure({ mode: "serial" });

async function inView(page: Page, testId: string) {
  const box = await page.getByTestId(testId).filter({ visible: true }).first().boundingBox();
  const vp = page.viewportSize()!;
  expect(box, `${testId} laid out`).not.toBeNull();
  expect(box!.y, `${testId} top`).toBeGreaterThanOrEqual(-1);
  expect(box!.y + box!.height, `${testId} bottom`).toBeLessThanOrEqual(vp.height + 1);
  expect(box!.x + box!.width, `${testId} right`).toBeLessThanOrEqual(vp.width + 1);
}

const boardState = (page: Page) => expect(page.getByTestId("coach-root"));

for (const device of ["iphone", "android", "ipad-portrait", "ipad-landscape"] as const satisfies readonly CoachDevice[]) {
  test.describe(`coach states on ${device}`, () => {
    test.use(coachDevice(device));

    test(`all seven board states on real data (${device}) @p7`, { tag: coachStateTags(device, ...COACH_STATES) }, async ({ page, coach, telemetry }) => {
      test.setTimeout(420_000);
      const member = await coach.lease("coach-member");

      // suggested: the stored thread, the chips, the board.
      await openCoach(page, `/review/${member.ref}/coach?ply=36`);
      await boardState(page).toHaveAttribute("data-board-state", "suggested");
      await inView(page, "coach-board");

      // explain: the review's "Ask about this move" link.
      await openCoach(page, `/review/${member.ref}/coach?ply=36&explain=1&from=moment`);
      await boardState(page).toHaveAttribute("data-board-state", "explain");
      await expect(visibleTestId(page, "coach-explain-card")).toContainText("19.Qd2");

      // typing: a draft in the box.
      await openCoach(page, `/review/${member.ref}/coach?ply=36`);
      const input = await composer(page);
      telemetry.forbid("Is my king safe after Bg3?");
      await input.fill("Is my king safe after Bg3?");
      await boardState(page).toHaveAttribute("data-board-state", "typing");
      await inView(page, "coach-composer");
      await input.fill("");

      // streaming: one sentence a second, then Stop.
      const offSlow = await withCoachFault(page, "slow");
      const n = await page.getByTestId("coach-bubble").count();
      await ask(page, `Why was 19.Qd2 a miss? ${tag()}`, telemetry);
      await expect(page.getByTestId("coach-bubble").nth(n).getByTestId("coach-sentence").first()).toBeVisible({ timeout: 30_000 });
      await boardState(page).toHaveAttribute("data-board-state", "streaming");
      await visibleTestId(page, "coach-stop").click();
      await expect(page.getByTestId("coach-stopped").last()).toBeVisible({ timeout: 5_000 });
      await offSlow();

      // error: both drafts fail → the engine-line fallback.
      const offBad = await withCoachFault(page, "unverified_twice");
      await ask(page, `What should I have played instead? ${tag()}`, telemetry);
      const fb = await settled(page, n + 2);
      await expect(fb).toHaveAttribute("data-status", "fallback");
      await boardState(page).toHaveAttribute("data-board-state", "error");
      await offBad();

      // ratelimit: today's fair use is spent.
      const capped = await coach.lease("coach-capped");
      await openCoach(page, `/review/${capped.ref}/coach`);
      await expect(visibleTestId(page, "coach-limit-note")).toContainText("You’ve reached today’s fair-use limit", { timeout: 30_000 });
      await boardState(page).toHaveAttribute("data-board-state", "ratelimit");

      // paywall: the membership ends, the next question gets the in-place renew sheet.
      const lapsing = await coach.lease("coach-lapsing");
      await openCoach(page, `/review/${lapsing.ref}/coach?ply=36`);
      await flipMembership(lapsing.pool, "expired", { emit: false });
      await ask(page, `Why did my attack fail? ${tag()}`, telemetry);
      await expect(page.getByTestId("renew-sheet")).toBeVisible({ timeout: 30_000 });
      await boardState(page).toHaveAttribute("data-board-state", "paywall");
      await inView(page, "renew-primary");
    });
  });
}

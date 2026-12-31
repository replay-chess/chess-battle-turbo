// A suggested question streams a verified answer (phase-07 plan §12.5 `coach-ask-stream.spec.ts`, owner tests T3, T5).
// @p7 @smoke
//
// `coach-fresh` (G-01 analysed, no thread): the "What’s the plan here?" chip → the thinking row → at least three
// sentences → VERIFIED → Show on board draws the line's arrows on the coach board → a reload shows the question and the
// answer again (CO-2 history from coach_messages). The server's `coach_answer_completed` reaches the PostHog sink with
// `counted: true`, matching the row and the meter; the question text never reaches telemetry.
import { chip, coachDevice, openSheet, coachStateTags, expect, openCoach, questionsUsed, settled, test, visibleTestId, type CoachDevice } from "../../fixtures/coach";

test.describe.configure({ mode: "serial" });

for (const device of ["desktop-1280", "android"] as const satisfies readonly CoachDevice[]) {
  test.describe(`coach ask stream on ${device}`, () => {
    test.use(coachDevice(device));

    test(
      `plan chip → thinking → verified sentences → Show on board → reload keeps the pair (${device}) @p7 @smoke @local-only`,
      { tag: coachStateTags(device, "suggested", "streaming") },
      async ({ page, coach, reviewDb, telemetry }) => {
        test.setTimeout(240_000);
        const user = await coach.lease("coach-fresh");
        await openCoach(page, `/review/${user.ref}/coach?ply=36`);
        await expect(page.getByTestId("coach-root")).toHaveAttribute("data-board-state", "suggested");
        const q0 = await questionsUsed(reviewDb, user.uid);

        await openSheet(page);
        // Desktop: the suggestion chips; phones: the starter questions in the sheet (the same CO-8/CO-1 suggestions).
        const plan = chip(page, "plan").or(page.getByRole("button", { name: "What’s the plan here?" }).filter({ visible: true })).first();
        await expect(plan).toBeVisible({ timeout: 30_000 });
        await expect(plan).toHaveText("What’s the plan here?");
        telemetry.forbid("What’s the plan here?");
        const before = await page.getByTestId("coach-bubble").count();
        await plan.click();
        // The thinking row (a fresh question goes to the model: `status{thinking}`, held on screen ≥ THINKING_MIN_MS).
        await expect(page.getByTestId("coach-thinking")).toBeVisible({ timeout: 5_000 });
        const bubble = await settled(page, before + 1);
        await expect(bubble).toHaveAttribute("data-status", "complete");
        await expect(bubble).toHaveAttribute("data-verified", "");
        expect(await bubble.getByTestId("coach-sentence").count(), "at least three sentences").toBeGreaterThanOrEqual(3);
        await expect(bubble.getByTestId("coach-verified")).toBeVisible();

        const show = bubble.getByTestId("coach-show-on-board");
        await expect(show).toBeVisible({ timeout: 15_000 });
        await show.click();
        await expect(page.locator('[data-testid="coach-board"] [data-arrow]').first()).toBeAttached({ timeout: 10_000 });

        expect(await questionsUsed(reviewDb, user.uid), "a counted answer moves the meter by one").toBe(q0 + 1);
        await telemetry.expect("coach_answer_completed", { counted: true, verified: true, status: "complete" }, { source: "server" });

        await page.reload({ waitUntil: "domcontentloaded" });
        await expect(page.getByTestId("coach-root")).toBeVisible({ timeout: 60_000 });
        await expect(visibleTestId(page, "coach-user-bubble")).toContainText("What’s the plan here?", { timeout: 30_000 });
        await expect(page.getByTestId("coach-bubble").last()).toHaveAttribute("data-verified", "");

        // fix-r8 (A7, staging 59201199: a ply-48 answer's arrows drawn on the ply-16 board): the stored answer draws on its
        // own position only; at another ply its button opens that position and nothing is drawn there.
        await page.goto(`/review/${user.ref}/coach?ply=20`, { waitUntil: "domcontentloaded" });
        await expect(page.getByTestId("coach-root")).toBeVisible({ timeout: 60_000 });
        await openSheet(page);
        const elsewhere = page.getByTestId("coach-bubble").last().getByTestId("coach-show-on-board");
        await expect(elsewhere).toHaveText("Go to This Position", { timeout: 30_000 });
        await expect(elsewhere).toHaveAttribute("data-elsewhere", "");
        await expect(page.locator('[data-testid="coach-board"] [data-arrow]')).toHaveCount(0);
        await elsewhere.click();
        await expect(page).toHaveURL(/[?&]ply=36\b/, { timeout: 30_000 });
        await openSheet(page);
        const here = page.getByTestId("coach-bubble").last().getByTestId("coach-show-on-board");
        await expect(here).toHaveText("Show on board", { timeout: 30_000 });
        await here.click();
        await expect(page.locator('[data-testid="coach-board"] [data-arrow]').first()).toBeAttached({ timeout: 10_000 });
      },
    );
  });
}

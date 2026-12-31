// The burst limit (phase-07 plan §12.5 `coach-ratelimit.spec.ts`, §8.9, D25 c; owner test T7; testing X5). @p7
//
// `coach-burst` is 5 questions a minute per member (COACH_BURST_LIMIT; P1's UNLOGGED rate_limit_buckets, whose window
// is the database's clock). `coach-fresh` asks five questions (the CO-3 pipeline answers each), the sixth gets the 429
// `rate_limited`: the note "Too many questions at once. Try again in N s." with a live countdown (`role=timer`), the
// input, Send and the chips disabled, the draft kept. When the window ends (real time: the bucket's clock is
// Postgres's `now()`, which `x-rc-now` cannot move) the controls come back and **the next question succeeds**.
import { ask, chip, coachDevice, coachStateTags, composer, expect, openCoach, questionsUsed, settled, tag, test, visibleTestId, type CoachDevice } from "../../fixtures/coach";

test.describe.configure({ mode: "serial" });

for (const device of ["desktop-1440", "android"] as const satisfies readonly CoachDevice[]) {
  test.describe(`coach burst limit on ${device}`, () => {
    test.use(coachDevice(device));

    test(
      `the 6th question in a minute → live countdown, controls disabled, draft kept → the next one succeeds (${device}) @p7`,
      { tag: coachStateTags(device, "ratelimit", "typing") },
      async ({ page, coach, reviewDb, telemetry }) => {
        test.setTimeout(300_000);
        const user = await coach.lease("coach-fresh");
        await openCoach(page, `/review/${user.ref}/coach?ply=36`);
        const q0 = await questionsUsed(reviewDb, user.uid);
        for (let k = 1; k <= 5; k++) {
          const question = `Burst ${k}: what was the plan here? ${tag()}`;
          telemetry.forbid(question);
          await ask(page, question, telemetry);
          const b = await settled(page, k);
          await expect(b).toHaveAttribute("data-status", "complete");
        }
        expect(await questionsUsed(reviewDb, user.uid)).toBe(q0 + 5);

        const sixth = `Burst 6: is my king safe? ${tag()}`;
        const input = await composer(page);
        telemetry.forbid(sixth);
        await input.fill(sixth);
        await expect(page.getByTestId("coach-root")).toHaveAttribute("data-board-state", "typing");
        await input.press("Enter");
        const note = visibleTestId(page, "coach-limit-note");
        await expect(note).toContainText(/Too many questions at once\. Try again in \d+ s\./, { timeout: 15_000 });
        await expect(page.getByTestId("coach-root")).toHaveAttribute("data-board-state", "ratelimit");
        await expect(page.getByRole("timer").first()).toBeVisible();
        await expect(visibleTestId(page, "coach-send")).toBeDisabled();
        await expect(visibleTestId(page, "coach-input")).toBeDisabled();
        await expect(visibleTestId(page, "coach-input")).toHaveValue(sixth);
        for (const c of await page.locator('[data-testid^="coach-chip-"]:visible').all()) await expect(c).toBeDisabled();
        const first = Number(/in (\d+) s/.exec((await note.textContent()) ?? "")?.[1]);
        await page.waitForTimeout(2_200);
        const later = Number(/in (\d+) s/.exec((await visibleTestId(page, "coach-limit-note").textContent()) ?? "")?.[1]);
        expect(later, "the countdown is live").toBeLessThan(first);
        await telemetry.expect("coach_rate_limited", {}, { source: "any" });
        expect(await questionsUsed(reviewDb, user.uid), "the refused question is not counted").toBe(q0 + 5);

        // The window ends: the note goes, the controls come back with the draft, and the next question succeeds.
        await expect(visibleTestId(page, "coach-input")).toBeEnabled({ timeout: 75_000 });
        await expect(page.getByTestId("coach-limit-note").filter({ visible: true })).toHaveCount(0);
        await expect(visibleTestId(page, "coach-input")).toHaveValue(sixth);
        if (await chip(page).isVisible().catch(() => false)) await expect(chip(page)).toBeEnabled();
        await (await composer(page)).press("Enter");
        const b = await settled(page, 6);
        await expect(b).toHaveAttribute("data-status", "complete");
        expect(await questionsUsed(reviewDb, user.uid)).toBe(q0 + 6);
      },
    );
  });
}

// The trial's fair use (phase-07 plan §12.5 `coach-trial.spec.ts`, §8.9 trial period, D25; owner test T14). @p7
//
// `coach-trial-capped` (a trialist two days in, today at the trial's 10 questions in America/Los_Angeles, 24 of 40
// used): the trial-day note on load; with the server clock moved to the next local day (`x-rc-now` on every request of
// the page, documents included, and the browser clock with it) the coach is open again and a question is answered and
// counted on that day. `coach-trial-spent` (all 40 trial questions used on earlier days, none today) → the trial-period
// note naming the day the membership starts (`trialEndsAt`).
import { serverClock } from "../train/_lib/train";
import { ask, coachDevice, coachStateTags, expect, openCoach, questionsUsed, settled, tag, test, visibleTestId, type CoachDevice } from "../../fixtures/coach";

test.describe.configure({ mode: "serial" });

const DAY_MS = 86_400_000;

for (const device of ["desktop-1440", "iphone"] as const satisfies readonly CoachDevice[]) {
  test.describe(`coach trial on ${device}`, () => {
    test.use(coachDevice(device));

    test(
      `coach-trial-capped → today's trial note; the next local day → answered and counted (${device}) @p7`,
      { tag: coachStateTags(device, "ratelimit", "suggested", "streaming") },
      async ({ page, coach, reviewDb, baseURL, telemetry }) => {
        test.setTimeout(240_000);
        const user = await coach.lease("coach-trial-capped");
        await openCoach(page, `/review/${user.ref}/coach`);
        await expect(visibleTestId(page, "coach-limit-note")).toContainText(
          "You’ve used today’s 10 trial questions. They reset at midnight in your time zone.",
          { timeout: 30_000 },
        );
        await expect(page.getByTestId("coach-root")).toHaveAttribute("data-board-state", "ratelimit");
        await expect(visibleTestId(page, "coach-footer")).toContainText(/FAIR-USE PAUSE · RESETS 00:00 · IN /);
        const q0 = await questionsUsed(reviewDb, user.uid);

        const tomorrow = new Date(Date.now() + DAY_MS);
        const clock = await serverClock(page, baseURL!);
        clock.set(tomorrow);
        await page.clock.install({ time: tomorrow });
        await openCoach(page, `/review/${user.ref}/coach`);
        await expect(page.getByTestId("coach-limit-note").filter({ visible: true })).toHaveCount(0);
        await expect(visibleTestId(page, "coach-send")).toBeVisible();
        await ask(page, `Where did my attack go wrong? ${tag()}`, telemetry);
        const b = await settled(page, 1);
        await expect(b).toHaveAttribute("data-status", "complete");
        expect(await questionsUsed(reviewDb, user.uid), "counted on the next local day").toBe(q0 + 1);
        const day = await reviewDb.$queryRaw<{ day: string; questions: number }[]>`
          SELECT to_char(day, 'YYYY-MM-DD') AS day, questions FROM coach_usage_days WHERE "userId" = ${user.uid} ORDER BY day DESC LIMIT 1`;
        const laTomorrow = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(tomorrow);
        expect(day[0]).toEqual({ day: laTomorrow, questions: 1 });
      },
    );

    test(
      `coach-trial-spent → the trial-period note with the membership's start day (${device}) @p7`,
      { tag: coachStateTags(device, "ratelimit") },
      async ({ page, coach, reviewDb }) => {
        test.setTimeout(240_000);
        const user = await coach.lease("coach-trial-spent");
        const ends = await reviewDb.$queryRaw<{ ends: Date }[]>`SELECT "trialEndsAt" AS ends FROM users WHERE id = ${user.uid}`;
        const date = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }).format(ends[0]!.ends);
        await openCoach(page, `/review/${user.ref}/coach`);
        await expect(visibleTestId(page, "coach-limit-note")).toContainText(
          `You’ve used the coach questions included in your trial. Full fair use starts with your membership on ${date}.`,
          { timeout: 30_000 },
        );
        // The footer names the same day, never a reset time (the trial total does not reset; verify-2 UI-9).
        await expect(visibleTestId(page, "coach-quota-label")).toHaveText(`FAIR-USE PAUSE · MEMBERSHIP STARTS ${date.toUpperCase()}`);
        await expect(visibleTestId(page, "coach-send")).toBeDisabled();
      },
    );
  });
}

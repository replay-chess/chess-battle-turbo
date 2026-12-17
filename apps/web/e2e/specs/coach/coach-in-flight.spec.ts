// One answer at a time per member (phase-07 plan §12.5 `coach-in-flight.spec.ts`, §7.4 step 3, AP-46). @p7
//
// Two pages of the same `coach-fresh` member: page 1 asks with the `timeout` fault (the server's direct answer at once,
// then a model that never answers, so the answer stays open until its 45 s deadline and is stored COMPLETE with what
// it said); page 2 asks while page 1 still streams → CO-3 answers 409 `in_flight` (its `coach-burst` hit given back)
// → page 2 shows "Still answering your last question in another tab." and keeps re-sending the same clientId until
// page 1's answer has ended, then completes by itself. Page 2 never aborts page 1's answer: both are stored COMPLETE.
// Round 9 clean-up (item 3): the `slow` fault made this timing-dependent (page 1 could finish before page 2 asked, or
// outlast page 2's two resends, after which page 2 dropped its question).
import { answersTo, ask, coachDevice, coachStateTags, expect, openCoach, settled, tag, test, visibleTestId, withCoachFault } from "../../fixtures/coach";

test.describe.configure({ mode: "serial" });

test.describe("coach in flight on desktop-1440", () => {
  test.use(coachDevice("desktop-1440"));

  test(
    "two tabs: the second shows the in-flight note, then completes on its own @p7",
    { tag: coachStateTags("desktop-1440", "ratelimit", "streaming") },
    async ({ page, coach, userPage, reviewDb, telemetry }) => {
      test.setTimeout(240_000);
      const user = await coach.lease("coach-fresh");
      await openCoach(page, `/review/${user.ref}/coach?ply=36`);
      const second = await userPage(user.email, "desktop-1440");
      await openCoach(second, `/review/${user.ref}/coach?ply=36`);

      const unfault = await withCoachFault(page, "timeout");
      const q1 = `Why was 19.Qd2 a miss? ${tag()}`;
      await ask(page, q1, telemetry);
      // The direct answer is on screen and the answer is still open (the model hangs until the 45 s deadline).
      await expect(page.getByTestId("coach-bubble").first().getByTestId("coach-sentence").first()).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId("coach-root")).toHaveAttribute("data-phase", /streaming|thinking|sending/);
      await unfault();

      const statuses: number[] = [];
      second.on("response", (r) => {
        if (r.request().method() === "POST" && new URL(r.url()).pathname === "/api/coach/messages") statuses.push(r.status());
      });
      const q2 = `Is my king safe? ${tag()}`;
      await ask(second, q2, telemetry);
      await expect(visibleTestId(second, "coach-limit-note")).toContainText("Still answering your last question in another tab.", { timeout: 15_000 });
      await expect(second.getByTestId("coach-root")).toHaveAttribute("data-board-state", "ratelimit");
      expect(statuses).toContain(409);

      // Page 2 waits with the note for as long as page 1's answer is open (far past its old two resends).
      await second.waitForTimeout(10_000);
      await expect(visibleTestId(second, "coach-limit-note")).toContainText("Still answering your last question in another tab.");
      expect(statuses.filter((s) => s === 409).length, "page 2 re-sent while it waited").toBeGreaterThanOrEqual(3);
      expect(statuses).not.toContain(429);

      const b1 = await settled(page, 1, 90_000);
      await expect(b1).toHaveAttribute("data-status", "complete");
      const b2 = await settled(second, 1, 90_000);
      await expect(b2).toHaveAttribute("data-status", "complete");
      expect((await answersTo(reviewDb, user.uid, q1))[0]?.status).toBe("COMPLETE");
      expect((await answersTo(reviewDb, user.uid, q2))[0]?.status).toBe("COMPLETE");
    },
  );
});

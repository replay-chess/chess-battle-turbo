// One answer at a time per member (phase-07 plan §12.5 `coach-in-flight.spec.ts`, §7.4 step 3, AP-46). @p7
//
// Two pages of the same `coach-fresh` member: page 1 asks with the `slow` fault (one sentence a second), page 2 asks
// while page 1 still streams → CO-3 answers 409 `in_flight` → page 2 shows "Still answering your last question in
// another tab." and, when page 1 has finished, sends again by itself and completes. Both answers are stored COMPLETE.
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

      await withCoachFault(page, "slow");
      const q1 = `Why was 19.Qd2 a miss? ${tag()}`;
      await ask(page, q1, telemetry);
      // (Round 7: the first item brings the server's 3-sentence direct answer at once; the second tab asks once it is
      // shown and the slow model is still writing (round 8: its next claim may repeat a said eval and be dropped, so the
      // 4th sentence is not waited for), so page 1 ends within the second tab's two resends, as before.)
      await expect(page.getByTestId("coach-bubble").first().getByTestId("coach-sentence").nth(2)).toBeVisible({ timeout: 30_000 });
      // (The slow mock writes one item a second; the second tab's two resends 2 s apart cover the last ~4 s of it.)
      await page.waitForTimeout(1_500);
      await expect(page.getByTestId("coach-root")).toHaveAttribute("data-phase", /streaming|thinking|sending/);

      const statuses: number[] = [];
      second.on("response", (r) => {
        if (r.request().method() === "POST" && new URL(r.url()).pathname === "/api/coach/messages") statuses.push(r.status());
      });
      const q2 = `Is my king safe? ${tag()}`;
      await ask(second, q2, telemetry);
      await expect(visibleTestId(second, "coach-limit-note")).toContainText("Still answering your last question in another tab.", { timeout: 15_000 });
      await expect(second.getByTestId("coach-root")).toHaveAttribute("data-board-state", "ratelimit");
      expect(statuses).toContain(409);

      await settled(page, 1, 60_000);
      const b2 = await settled(second, 1, 90_000);
      await expect(b2).toHaveAttribute("data-status", "complete");
      expect((await answersTo(reviewDb, user.uid, q1))[0]?.status).toBe("COMPLETE");
      expect((await answersTo(reviewDb, user.uid, q2))[0]?.status).toBe("COMPLETE");
    },
  );
});

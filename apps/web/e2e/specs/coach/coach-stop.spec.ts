// Stop (phase-07 plan §12.5 `coach-stop.spec.ts`, D19, AP-02; owner test T13). @p7
//
// The `slow` fault paces the mock's answer at one sentence a second (a real model's pace). Stop after two sentences →
// "Stopped" → the CO-9 beacon (`POST /api/coach/messages/<ref>/stop`) is sent → the row is ABORTED within 2 s; round 9
// counts it once, since chess sentences were shown (a Stop while still thinking is not counted: round9.int.test.ts),
// and the tokens are paid for (`chatCostMicroUsd` grows). The server's `coach_answer_completed {status: "aborted",
// counted: true}` reaches the PostHog sink.
import { answersTo, ask, chatCost, coachDevice, coachStateTags, expect, openCoach, questionsUsed, tag, test, visibleTestId, withCoachFault } from "../../fixtures/coach";

test.describe.configure({ mode: "serial" });

test.describe("coach stop on desktop-1440", () => {
  test.use(coachDevice("desktop-1440"));

  test(
    "Stop after two sentences → Stopped, beacon, ABORTED within 2 s, counted (chess sentences were shown: round 9), cost recorded @p7 @local-only",
    { tag: coachStateTags("desktop-1440", "streaming") },
    async ({ page, coach, reviewDb, telemetry }) => {
      test.setTimeout(240_000);
      const user = await coach.lease("coach-fresh");
      await openCoach(page, `/review/${user.ref}/coach?ply=36`);
      await withCoachFault(page, "slow");
      const q0 = await questionsUsed(reviewDb, user.uid);
      const cost0 = await chatCost(reviewDb, user.uid);
      const beacons: string[] = [];
      page.on("request", (r) => {
        if (r.method() === "POST" && /\/api\/coach\/messages\/[^/]+\/stop$/.test(new URL(r.url()).pathname)) beacons.push(r.url());
      });

      // The why_marked script is four sentences long, so Stop lands mid-answer.
      const question = `Why was 19.Qd2 a miss? ${tag()}`;
      await ask(page, question, telemetry);
      const bubble = page.getByTestId("coach-bubble").first();
      await expect.poll(() => bubble.getByTestId("coach-sentence").count(), { timeout: 30_000, intervals: [100] }).toBeGreaterThanOrEqual(2);
      await expect(page.getByTestId("coach-root")).toHaveAttribute("data-board-state", "streaming");
      const stoppedAt = Date.now();
      await visibleTestId(page, "coach-stop").click();
      await expect(page.getByTestId("coach-stopped").first()).toHaveText("Stopped", { timeout: 5_000 });
      await expect.poll(() => beacons.length, { timeout: 5_000 }).toBeGreaterThanOrEqual(1);
      await expect
        .poll(async () => (await answersTo(reviewDb, user.uid, question))[0]?.status ?? "none", { timeout: 2_000, intervals: [100] })
        .toBe("ABORTED");
      expect(Date.now() - stoppedAt, "ABORTED within 2 s of Stop").toBeLessThanOrEqual(2_500);
      // Round 9 item J: an answer stopped after a chess sentence was shown counts once (a Stop while still thinking does not:
      // lib/coach/round9.int.test.ts).
      await expect.poll(() => questionsUsed(reviewDb, user.uid), { timeout: 10_000 }).toBe(q0 + 1);
      await expect.poll(() => chatCost(reviewDb, user.uid), { timeout: 10_000 }).toBeGreaterThan(cost0);
      await telemetry.expect("coach_answer_completed", { status: "aborted", counted: true }, { source: "server" });
    },
  );

  test(
    "FIX-C round 6: the beacon alone (the stream's own disconnect never reaches a Vercel function) stops it within a poll; Try again re-asks at once @p7 @local-only",
    { tag: coachStateTags("desktop-1440", "streaming") },
    async ({ page, coach, reviewDb, telemetry }) => {
      test.setTimeout(240_000);
      const user = await coach.lease("coach-fresh");
      await openCoach(page, `/review/${user.ref}/coach?ply=36`);
      await withCoachFault(page, "slow");
      const q0 = await questionsUsed(reviewDb, user.uid);
      const question = `Why was 19.Qd2 a miss? ${tag()}`;
      await ask(page, question, telemetry);
      const bubble = page.getByTestId("coach-bubble").first();
      await expect(bubble.getByTestId("coach-sentence").first()).toBeVisible({ timeout: 30_000 });
      // Only the beacon: the browser keeps reading the stream.
      const ref = (await answersTo(reviewDb, user.uid, question))[0]!.ref;
      const beacon = await page.request.post(`/api/coach/messages/${ref}/stop`);
      expect(beacon.status()).toBe(204);
      await expect.poll(async () => (await answersTo(reviewDb, user.uid, question))[0]?.status ?? "none", { timeout: 5_000, intervals: [100] }).toBe("ABORTED");
      // Before round 6 the beacon was read only at the 3rd sentence; now within one 600 ms poll. (Round 7: the first claim
      // brings the server's 3-sentence direct answer at once; the poll stops what the slow model adds after it.)
      // (Round 11: the direct answer is 5 sentences: the better move's effect and its line were added.)
      expect(await bubble.getByTestId("coach-sentence").count()).toBeLessThanOrEqual(5);
      // (Round 9 item J: a sentence was shown before the Stop: counted once.)
      await expect.poll(() => questionsUsed(reviewDb, user.uid), { timeout: 10_000 }).toBe(q0 + 1);

      await expect(bubble.getByTestId("coach-try-again")).toBeVisible({ timeout: 10_000 });
      const started = Date.now();
      await bubble.getByTestId("coach-try-again").click();
      await expect(page.getByTestId("coach-bubble").last().getByTestId("coach-sentence").first()).toBeVisible({ timeout: 20_000 });
      expect(Date.now() - started, "Try again answers at once, never 409 already_completed").toBeLessThan(20_000);
    },
  );
});

// Retract and regenerate (phase-07 plan §12.5 `coach-retract.spec.ts`, §7.3 `retract`, §8.4). @p7
//
// Coach catalogue (PROMPT_VERSION 7): the model answers JSON items (claim ids + plain connectives); the mock's
// `unverified_*` faults are refused items now (an id in no catalogue, a connective with chess words: "19.Rxf6 wins
// Black’s queen"). A refused item is skipped (never shown) and the answer goes on; nothing shown is ever taken back.
// An answer with nothing valid is regenerated once: the thinking row says "Re-checking the answer" and the second
// answer streams (the row is COMPLETE, verified, `regenerated = true`).
import { answersTo, ask, coachDevice, coachStateTags, expect, openCoach, recordThinkingLabels, settled, tag, test, withCoachFault } from "../../fixtures/coach";

test.describe.configure({ mode: "serial" });

const BAD = "19.Rxf6 wins Black’s queen";

test.describe("coach retract on desktop-1440", () => {
  test.use(coachDevice("desktop-1440"));

  test(
    "refused items mid-answer are skipped, never shown; the valid claims before them are the answer, nothing retracted @p7",
    { tag: coachStateTags("desktop-1440", "streaming") },
    async ({ page, coach, reviewDb, telemetry }) => {
      test.setTimeout(240_000);
      const user = await coach.lease("coach-fresh");
      await openCoach(page, `/review/${user.ref}/coach?ply=36`);
      // Draft 1 cites two valid claims, then refused items (`x-rc-fault-at: 2`): shown with the direct answer, no regenerate.
      await withCoachFault(page, "unverified_once", 2);
      // The sentence count of the streaming bubble over time: it only rises (no retract).
      await page.evaluate(() => {
        const w = window as unknown as { __counts: number[] };
        w.__counts = [];
        new MutationObserver(() => {
          const b = document.querySelectorAll('[data-testid="coach-bubble"]');
          const last = b[b.length - 1];
          const n = last ? last.querySelectorAll('[data-testid="coach-sentence"]').length : -1;
          if (w.__counts[w.__counts.length - 1] !== n) w.__counts.push(n);
        }).observe(document.body, { subtree: true, childList: true });
      });
      const labels = await recordThinkingLabels(page);
      const question = `Why was 19.Qd2 a miss? ${tag()}`;
      await ask(page, question, telemetry);
      const bubble = await settled(page, 1);
      await expect(bubble).toHaveAttribute("data-status", "complete");
      await expect(bubble).toHaveAttribute("data-verified", "");
      // Round 7: the first valid claim brings the server's direct answer (the grade, what the engine's move kept, what
      // the move allowed). Round 8: the second valid claim ("Before 19.Qd2 you were clearly better.") repeats the eval
      // the comparison said, so it is dropped. Round 11: the direct answer also says what the better move does and its
      // line: five sentences.
      await expect(bubble.locator('[data-testid="coach-sentence"]')).toHaveCount(5);
      await expect(bubble).not.toContainText(BAD);
      const counts = await page.evaluate(() => (window as unknown as { __counts: number[] }).__counts);
      const shown = counts.filter((c) => c > 0);
      expect(shown.every((c, i) => i === 0 || c >= shown[i - 1]!), `the sentence count never drops: ${counts.join(",")}`).toBe(true);
      expect((await labels()).some((l) => /Re-checking the answer/i.test(l)), `labels: ${(await labels()).join(" → ")}`).toBe(false);
      const row = (await answersTo(reviewDb, user.uid, question))[0];
      expect(row?.status).toBe("COMPLETE");
      expect(row?.verified).toBe(true);
      expect(row?.regenerated).toBe(false);
    },
  );

  test(
    "an answer of refused items only → Re-checking the answer → a verified answer, regenerated @p7",
    { tag: coachStateTags("desktop-1440", "streaming") },
    async ({ page, coach, reviewDb, telemetry }) => {
      test.setTimeout(240_000);
      const user = await coach.lease("coach-fresh");
      await openCoach(page, `/review/${user.ref}/coach?ply=36`);
      await withCoachFault(page, "unverified_once", 0);
      const labels = await recordThinkingLabels(page);
      // Round 9: a question with no direct answer of the server's (it would be said before the model, and nothing would
      // be left to regenerate), so the refused first draft is regenerated.
      const question = `Tell me something about this position. ${tag()}`;
      await ask(page, question, telemetry);
      const bubble = await settled(page, 1);
      await expect(bubble).toHaveAttribute("data-status", "complete");
      await expect(bubble).toHaveAttribute("data-verified", "");
      await expect.poll(() => bubble.locator('[data-testid="coach-sentence"]').count()).toBeGreaterThanOrEqual(1);
      await expect(bubble).not.toContainText(BAD);
      expect((await labels()).some((l) => /Re-checking the answer/i.test(l)), `labels: ${(await labels()).join(" → ")}`).toBe(true);
      const row = (await answersTo(reviewDb, user.uid, question))[0];
      expect(row?.status).toBe("COMPLETE");
      expect(row?.verified).toBe(true);
      expect(row?.regenerated).toBe(true);
    },
  );
});

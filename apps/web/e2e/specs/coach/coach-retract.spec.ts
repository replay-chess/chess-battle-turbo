// Retract and regenerate (phase-07 plan §12.5 `coach-retract.spec.ts`, §7.3 `retract`, §8.4). @p7
//
// FIX-C drop-and-continue: a sentence the verifier rejects is dropped (never shown) and the draft goes on; a draft
// that keeps enough verified sentences is the answer, with nothing taken back. A draft that loses its first sentence
// (the one that answers) ends there: the thinking row says "Re-checking the answer" and the regenerated draft streams
// a verified answer (the row is COMPLETE, verified, `regenerated = true`).
import { answersTo, ask, coachDevice, coachStateTags, expect, openCoach, recordThinkingLabels, settled, tag, test, withCoachFault } from "../../fixtures/coach";

test.describe.configure({ mode: "serial" });

const BAD = "19.Rxf6 wins Black’s queen";

test.describe("coach retract on desktop-1440", () => {
  test.use(coachDevice("desktop-1440"));

  test(
    "a failed sentence mid-stream is dropped, never shown; the rest of the draft is the answer, nothing retracted @p7",
    { tag: coachStateTags("desktop-1440", "streaming") },
    async ({ page, coach, reviewDb, telemetry }) => {
      test.setTimeout(240_000);
      const user = await coach.lease("coach-fresh");
      await openCoach(page, `/review/${user.ref}/coach?ply=36`);
      // The failing sentence is the third of draft 1 (`x-rc-fault-at: 2`).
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
      await expect(bubble.locator('[data-testid="coach-sentence"]')).toHaveCount(3);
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
    "a failed first sentence ends the draft → Re-checking the answer → a verified answer, regenerated @p7",
    { tag: coachStateTags("desktop-1440", "streaming") },
    async ({ page, coach, reviewDb, telemetry }) => {
      test.setTimeout(240_000);
      const user = await coach.lease("coach-fresh");
      await openCoach(page, `/review/${user.ref}/coach?ply=36`);
      await withCoachFault(page, "unverified_once", 0);
      const labels = await recordThinkingLabels(page);
      const question = `Why was 19.Qd2 a miss? ${tag()}`;
      await ask(page, question, telemetry);
      const bubble = await settled(page, 1);
      await expect(bubble).toHaveAttribute("data-status", "complete");
      await expect(bubble).toHaveAttribute("data-verified", "");
      await expect(bubble.locator('[data-testid="coach-sentence"]')).toHaveCount(4);
      await expect(bubble).not.toContainText(BAD);
      expect((await labels()).some((l) => /Re-checking the answer/i.test(l)), `labels: ${(await labels()).join(" → ")}`).toBe(true);
      const row = (await answersTo(reviewDb, user.uid, question))[0];
      expect(row?.status).toBe("COMPLETE");
      expect(row?.verified).toBe(true);
      expect(row?.regenerated).toBe(true);
    },
  );
});

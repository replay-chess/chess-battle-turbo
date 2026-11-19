// Retract and regenerate (phase-07 plan §12.5 `coach-retract.spec.ts`, §7.3 `retract`, §8.4). @p7
//
// `unverified_once`: the first draft's sentences stream, one fails the verifier mid-stream, the server sends
// `retract` → the bubble clears, the thinking row says "Re-checking the answer", and the regenerated draft streams a
// verified answer. The row is COMPLETE, verified, `regenerated = true`.
import { answersTo, ask, coachDevice, coachStateTags, expect, openCoach, recordThinkingLabels, settled, tag, test, withCoachFault } from "../../fixtures/coach";

test.describe.configure({ mode: "serial" });

test.describe("coach retract on desktop-1440", () => {
  test.use(coachDevice("desktop-1440"));

  test(
    "a failed sentence mid-stream → cleared, Re-checking the answer → a verified answer @p7",
    { tag: coachStateTags("desktop-1440", "streaming") },
    async ({ page, coach, reviewDb, telemetry }) => {
      test.setTimeout(240_000);
      const user = await coach.lease("coach-fresh");
      await openCoach(page, `/review/${user.ref}/coach?ply=36`);
      // The failing sentence is the third of draft 1 (`x-rc-fault-at: 2`): two verified sentences stream first.
      await withCoachFault(page, "unverified_once", 2);
      // The sentence count of the streaming bubble over time: it must drop to 0 (the retract) after rising.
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
      const counts = await page.evaluate(() => (window as unknown as { __counts: number[] }).__counts);
      // Cleared: the bubble shows no sentence (0) or gives way to the thinking row (-1: no bubble) after showing two.
      const cleared = counts.findIndex((c, i) => c <= 0 && counts.slice(0, i).some((x) => x >= 2));
      expect(cleared, `two sentences appeared, then the retract cleared them: ${counts.join(",")}`).toBeGreaterThan(0);
      expect(Math.max(...counts.slice(cleared)), `the regenerated answer streams after the retract: ${counts.join(",")}`).toBeGreaterThanOrEqual(3);
      expect((await labels()).some((l) => /Re-checking the answer/i.test(l)), `labels: ${(await labels()).join(" → ")}`).toBe(true);
      const row = (await answersTo(reviewDb, user.uid, question))[0];
      expect(row?.status).toBe("COMPLETE");
      expect(row?.verified).toBe(true);
      expect(row?.regenerated).toBe(true);
    },
  );
});

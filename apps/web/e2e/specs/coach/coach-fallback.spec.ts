// Fallbacks (phase-07 plan §12.5 `coach-fallback.spec.ts`, §4.2.7, §5.8; owner test T6). @p7
//
// `coach-fresh` on G-01 at ply 36, the real CO-3 pipeline with the mock provider's scripted faults (`x-rc-fault`, test
// servers only):
//   - `unverified_twice`: both drafts fail the verifier → the error note with the engine's best line (19.Rxf5 …), no
//     VERIFIED, Try again; Try again without the fault regenerates IN PLACE (CO-4) → verified;
//   - `engine_down` + a what-if: the pre-run cannot reach the engine → the engine-offline copy naming the move;
//   - `llm_down`: the provider is down → the coach-offline copy.
// None of them is counted (coach_usage_days unchanged); each row is FALLBACK with its reason.
import { answersTo, ask, boardMove, coachDevice, coachStateTags, expect, latestAnswer, openCoach, questionsUsed, settled, tag, test, withCoachFault, type CoachDevice } from "../../fixtures/coach";

test.describe.configure({ mode: "serial" });

for (const device of ["desktop-1440", "iphone"] as const satisfies readonly CoachDevice[]) {
  test.describe(`coach fallback on ${device}`, () => {
    test.use(coachDevice(device));

    test(
      `unverified twice → engine line + Try again → verified; engine down; coach down; none counted (${device}) @p7 @local-only`,
      { tag: coachStateTags(device, "error", "streaming") },
      async ({ page, coach, reviewDb, telemetry }) => {
        test.setTimeout(300_000);
        const user = await coach.lease("coach-fresh");
        await openCoach(page, `/review/${user.ref}/coach?ply=36`);
        const q0 = await questionsUsed(reviewDb, user.uid);

        // 1. Both drafts fail → the engine-line fallback.
        let off = await withCoachFault(page, "unverified_twice");
        const question = `What should I have played instead? ${tag()}`;
        telemetry.forbid(question);
        await ask(page, question, telemetry);
        let bubble = await settled(page, 1);
        await expect(bubble).toHaveAttribute("data-status", "fallback");
        await expect(bubble).not.toHaveAttribute("data-verified", "");
        await expect(bubble.getByTestId("coach-verified")).toHaveCount(0);
        await expect(page.getByTestId("coach-root")).toHaveAttribute("data-board-state", "error");
        await expect(bubble).toContainText(/I.m not certain about this one\. Here is the engine.s best line instead: 19\.Rxf5/);
        await expect(bubble).toContainText("Its explanation didn’t pass our checks, so we’re showing the engine instead.");
        let row = (await answersTo(reviewDb, user.uid, question))[0];
        expect(row?.status).toBe("FALLBACK");
        expect(row?.verified).toBe(false);
        await telemetry.expect("coach_fallback_shown", {}, { source: "any" });

        // Try again (CO-4) without the fault: the same answer row is regenerated in place and verifies.
        await off();
        await bubble.getByTestId("coach-try-again").click();
        await expect.poll(() => page.getByTestId("coach-bubble").first().getAttribute("data-verified"), { timeout: 60_000 }).toBe("");
        bubble = page.getByTestId("coach-bubble").first();
        await expect(bubble).toHaveAttribute("data-status", "complete");
        row = (await answersTo(reviewDb, user.uid, question))[0];
        expect(row?.status).toBe("COMPLETE");
        expect(row?.verified).toBe(true);
        const afterRetry = await questionsUsed(reviewDb, user.uid);
        expect(afterRetry, "the regenerated answer counts once").toBe(q0 + 1);

        // 2. The engine is down and a what-if needs it → the engine-offline copy (not counted).
        off = await withCoachFault(page, "engine_down");
        await boardMove(page, "c3", "b5");
        await expect(page.getByTestId("coach-user-bubble").last()).toContainText("What if Nb5?", { timeout: 15_000 });
        bubble = await settled(page, 2);
        await expect(bubble).toHaveAttribute("data-status", "fallback");
        await expect(bubble).toContainText("The engine couldn’t check Nb5 just now. Try again in a minute.");
        await off();

        // 3. The provider is down → the coach-offline copy (not counted). (Round 9: a question with no direct answer of
        // the server's, so the answer waits on the model and the outage shows.)
        off = await withCoachFault(page, "llm_down");
        await ask(page, `Tell me something about this position. ${tag()}`, telemetry);
        bubble = await settled(page, 3);
        await expect(bubble).toHaveAttribute("data-status", "fallback");
        await expect(bubble).toContainText("The coach is offline right now, so this answer isn’t verified.");
        await off();
        expect((await latestAnswer(reviewDb, user.uid))?.status).toBe("FALLBACK");
        expect(await questionsUsed(reviewDb, user.uid), "fallbacks are not counted").toBe(afterRetry);
      },
    );
  });
}

// A what-if move on the coach board (phase-07 plan §12.5 `coach-whatif.spec.ts`, owner test T4). @p7
//
// `coach-fresh` at ply 36 (after 18…Bg3): Nd5 (c3 → d5) on the board asks "What if Nd5?"; the thinking row says
// "Checking Nd5 with the engine" while the engine pre-run (`play_moves` on the e2e worker's engine lane) runs; a verified
// answer arrives and is stored as a WHATIF question. The server's `coach_tool_called {tool: "play_moves"}` reaches the
// PostHog sink.
import { answersTo, ask, boardMove, coachDevice, coachStateTags, expect, openCoach, recordThinkingLabels, settled, tag, test, type CoachDevice } from "../../fixtures/coach";

test.describe.configure({ mode: "serial" });

for (const device of ["desktop-1440", "ipad-landscape"] as const satisfies readonly CoachDevice[]) {
  test.describe(`coach what-if on ${device}`, () => {
    test.use(coachDevice(device));

    test(
      `Nd5 on the board → "Checking Nd5 with the engine" → engine-checked answer (${device}) @p7 @local-only`,
      { tag: coachStateTags(device, "suggested", "streaming") },
      async ({ page, coach, reviewDb, telemetry }) => {
        test.setTimeout(240_000);
        const user = await coach.lease("coach-fresh");
        await openCoach(page, `/review/${user.ref}/coach?ply=36`);
        const labels = await recordThinkingLabels(page);
        const before = await page.getByTestId("coach-bubble").count();
        await boardMove(page, "c3", "d5");
        await expect(page.getByTestId("coach-user-bubble").last()).toContainText("What if Nd5?", { timeout: 15_000 });
        await expect(page.getByTestId("coach-whatif")).toBeVisible();
        const bubble = await settled(page, before + 1);
        await expect(bubble).toHaveAttribute("data-status", "complete");
        await expect(bubble).toHaveAttribute("data-verified", "");
        expect((await labels()).some((l) => /Checking Nd5 with the engine/.test(l)), `thinking labels: ${(await labels()).join(" → ")}`).toBe(true);

        const rows = await answersTo(reviewDb, user.uid, "What if Nd5?");
        expect(rows[0]?.kind).toBe("WHATIF");
        expect(rows[0]?.status).toBe("COMPLETE");
        expect(rows[0]?.verified).toBe(true);
        await telemetry.expect("coach_tool_called", { tool: "play_moves" }, { source: "server" });
      },
    );
  });
}

// Round 8 (run 6: the typed what-if on dev answered "The engine is unavailable right now"; the cause was the dev box's
// proxy, but nothing local exercised the typed path end to end): a TYPED legal what-if through the e2e stack's REAL
// worker gets the engine's line within the coach's 5 s engine budget and the small node count, never the non-answer.
test.describe("coach typed what-if with the real local worker on desktop-1440", () => {
  test.use(coachDevice("desktop-1440"));
  test("What if Nd5? (typed) → the engine's reply and line, not \"The engine is unavailable\" @p7 @local-only", { tag: coachStateTags("desktop-1440", "streaming") }, async ({ page, coach, telemetry }) => {
    test.setTimeout(240_000);
    const user = await coach.lease("coach-fresh");
    await openCoach(page, `/review/${user.ref}/coach?ply=36`);
    const labels = await recordThinkingLabels(page);
    const before = await page.getByTestId("coach-bubble").count();
    await ask(page, `What if Nd5? ${tag()}`, telemetry);
    const bubble = await settled(page, before + 1);
    await expect(bubble).toHaveAttribute("data-status", "complete");
    await expect(bubble).toHaveAttribute("data-verified", "");
    await expect(bubble).not.toContainText("The engine is unavailable");
    await expect(bubble).toContainText(/19\.Nd5/);
    await expect(bubble).toContainText(/engine's line|best reply/);
    expect((await labels()).some((l) => /Checking 19\.Nd5 with the engine|Checking Nd5 with the engine/.test(l)), `labels: ${(await labels()).join(" → ")}`).toBe(true);
  });
});

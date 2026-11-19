// A game still being analysed (phase-07 plan §12.5 `coach-not-ready.spec.ts`, §4.2.7, §5.2). @p7 @worker-faults
//
// A pool member finishes a bot game through the API (POST /api/games/<ref>/complete, as the game page does); the e2e
// worker analyses it for real (ENGINE=fake), held 20 s in its `writing` phase by a one-shot signed kick fault (honoured
// only by an APP_ENV=test worker). `/review/<ref>/coach` opens in `not_ready` with the review's progress and no
// composer; when the worker's `analysis:done` reaches the page the coach enables itself (no reload) and a question is
// answered from the fresh analysis.
import { completeBotGame, createBotGame, kickWorker } from "../review/_lib/games";
import { ask, coachDevice, coachStateTags, expect, gotoOk, settled, tag, test } from "../../fixtures/coach";

test.describe.configure({ mode: "serial" });

test.describe("coach not ready on desktop-1440", () => {
  test.use(coachDevice("desktop-1440"));

  test(
    "analysing → not_ready with progress → analysis:done → enabled, a question answered @p7 @worker-faults @local-only",
    { tag: coachStateTags("desktop-1440", "suggested", "streaming") },
    async ({ page, coach, telemetry }) => {
      test.setTimeout(300_000);
      await coach.lease("coach-fresh");
      const ref = await createBotGame(page);
      await kickWorker({ watch: ref, fault: "pause_at:writing:20000" });
      await completeBotGame(page, ref);
      await gotoOk(page, `/review/${ref}/coach`);
      await expect(page.getByTestId("coach-root")).toBeVisible({ timeout: 60_000 });
      await expect(page.getByTestId("coach-root")).toHaveAttribute("data-phase", "not_ready", { timeout: 30_000 });
      await expect(page.getByTestId("coach-not-ready")).toBeVisible();
      await expect(page.getByTestId("coach-progress")).toBeVisible();
      await expect(page.getByTestId("coach-input").filter({ visible: true }).first()).toBeDisabled();

      await expect(page.getByTestId("coach-root")).not.toHaveAttribute("data-phase", "not_ready", { timeout: 180_000 });
      await expect(page.getByTestId("coach-not-ready")).toHaveCount(0);
      await ask(page, `What was my worst move? ${tag()}`, telemetry);
      const b = await settled(page, 1);
      await expect(b).toHaveAttribute("data-status", /^(complete|fallback)$/);
    },
  );
});

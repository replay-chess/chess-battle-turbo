// The review's LLM text (phase-07 plan §12.5 `review-llm-text.spec.ts`, §5.6, §8.8; owner test T11). @p7 @worker-faults
//
// `coach-fresh` finishes a bot game (POST /api/games/<ref>/complete, as the game page does). The e2e worker analyses
// it for real (ENGINE=fake) and its final batch queues REVIEW_TEXT; the worker's mock provider writes the text, the
// verifier checks every sentence, and `review:text_ready` goes to the user room. Two one-shot kick faults (APP_ENV=test
// worker only) make the swap observable: `pause_at:writing` holds the analysis so the second kick lands after the
// analysis took its fault, and `pause_at:reviewtext` then holds the model call. So the game-over card first shows
// P3's template coach line (no VERIFIED), then — with no reload — the verified LLM line; the review's summary shows
// VERIFIED too. The rows are read back from player_reviews.
import { completeBotGame, createBotGame, jobsOfGame, kickWorker } from "../review/_lib/games";
import { openReview } from "../review/_lib/review";
import { recordSocketEvents } from "../review/_lib/socket-frames";
import { coachDevice, expect, gotoOk, test, type CoachDevice } from "../../fixtures/coach";

test.describe.configure({ mode: "serial" });

for (const device of ["desktop-1440", "iphone"] as const satisfies readonly CoachDevice[]) {
  test.describe(`review LLM text on ${device}`, () => {
    test.use(coachDevice(device));

    test(`game over: the template line, then the verified LLM line on review:text_ready; the summary VERIFIED (${device}) @p7 @worker-faults @local-only`, async ({ page, coach, reviewDb }) => {
      test.setTimeout(300_000);
      await coach.lease("coach-fresh");
      const ref = await createBotGame(page);
      await kickWorker({ watch: ref, fault: "pause_at:writing:5000" });
      await completeBotGame(page, ref);
      await expect
        .poll(async () => (await jobsOfGame(reviewDb, ref)).find((j) => j.kind === "ANALYZE_GAME")?.status ?? "none", { timeout: 60_000, intervals: [200] })
        .toBe("RUNNING");
      // The claimed analysis takes its kick fault as it starts; give it a moment so the next fault is REVIEW_TEXT's.
      await page.waitForTimeout(1_000);
      await kickWorker({ watch: ref, fault: "pause_at:reviewtext:20000" });

      const events = recordSocketEvents(page);
      await gotoOk(page, `/game/${ref}`);
      const line = page.getByTestId("review-coach-line").filter({ visible: true }).first();
      await expect(line).toBeVisible({ timeout: 120_000 });
      await expect(page.getByTestId("review-coach-verified").filter({ visible: true })).toHaveCount(0);
      const template = (await line.textContent())?.trim() ?? "";
      expect(template.length).toBeGreaterThan(0);
      const before = await reviewDb.$queryRaw<{ s: string }[]>`
        SELECT pr."textStatus"::text AS s FROM player_reviews pr JOIN games g ON g.id = pr."gameId" WHERE g."referenceId" = ${ref} AND pr.color = 'w'`;
      expect(before[0]?.s).toBe("TEMPLATE");

      await expect(page.getByTestId("review-coach-verified").filter({ visible: true }).first()).toBeVisible({ timeout: 90_000 });
      expect(events.some((e) => e.event === "review:text_ready"), "the socket event swapped the line").toBe(true);
      const row = await reviewDb.$queryRaw<{ s: string; src: string | null; v: string | null }[]>`
        SELECT pr."textStatus"::text AS s, pr.content->>'source' AS src, pr.content->'coachLine'->>'v' AS v
        FROM player_reviews pr JOIN games g ON g.id = pr."gameId" WHERE g."referenceId" = ${ref} AND pr.color = 'w'`;
      expect(row[0]).toEqual({ s: "READY", src: "llm", v: "true" });

      await openReview(page, ref);
      await expect(page.getByTestId("coach-line-verified").filter({ visible: true }).first()).toBeVisible({ timeout: 60_000 });
    });
  });
}

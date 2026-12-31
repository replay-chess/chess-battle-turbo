// Stop, then Try again re-asks (staging M4; phase-07 plan §4.2.3 `stopped`, §4.2.4 Try again, CO-3 / CO-4). @p7
//
// Two ways a Stop can leave the answer:
//   - before `meta` (the page has no coach message ref yet): the server has the question (its row is written), but the
//     page saw no byte of the answer. Round 9 item J: Try again re-sends the SAME clientId: the server re-answers an
//     answer stopped before any text in place (CO-4 on the same row) and replays one it had finished (not counted), so
//     a stale Try again can never count the question twice. The route below lets the question reach the server while
//     the page waits, so the server holds an answer for the first clientId.
//   - after `meta`, before any text (the `slow` fault: one sentence a second): the page knows the coach message, so Try
//     again is CO-4 `POST /api/coach/messages/<ref>/retry`, never CO-3 again.
// Both end in a complete answer.
import type { Request } from "@playwright/test";
import { answersTo, ask, coachDevice, coachStateTags, expect, openCoach, settled, tag, test, visibleTestId, withCoachFault } from "../../fixtures/coach";

test.describe.configure({ mode: "serial" });

const CO3 = /\/api\/coach\/messages(?:\?|$)/;
const isCo3 = (r: Request) => r.method() === "POST" && new URL(r.url()).pathname === "/api/coach/messages";
const isRetry = (r: Request) => r.method() === "POST" && /^\/api\/coach\/messages\/[^/]+\/retry$/.test(new URL(r.url()).pathname);

test.describe("coach Stop then Try again on desktop-1440", () => {
  test.use(coachDevice("desktop-1440"));

  test(
    "Round 8 (run 6): Stop at 0.4 s on a slow stream the server keeps writing, Try again within 1 s → 200 and an answer, no 409 @p7 @local-only",
    { tag: coachStateTags("desktop-1440", "streaming") },
    async ({ page, coach, telemetry }) => {
      test.setTimeout(240_000);
      const user = await coach.lease("coach-fresh");
      await openCoach(page, `/review/${user.ref}/coach?ply=36`);
      await withCoachFault(page, "slow");
      // The first question's stream goes on at the server after the page stops (as on Vercel, where the page leaving
      // never reaches the function): the route keeps the server's request open and gives the page nothing.
      let posts = 0;
      await page.route(CO3, async (route) => {
        if (route.request().method() !== "POST") return route.fallback();
        posts += 1;
        if (posts > 1) return route.fallback();
        void route.fetch().catch(() => undefined);
        await new Promise((r) => setTimeout(r, 60_000));
        await route.abort().catch(() => undefined);
      });
      const statuses: number[] = [];
      page.on("response", (r) => {
        if (isCo3(r.request())) statuses.push(r.status());
      });
      await ask(page, `Why was 19.Qd2 a miss? ${tag()}`, telemetry);
      await page.waitForTimeout(400);
      await visibleTestId(page, "coach-stop").click();
      await expect(page.getByTestId("coach-bubble").first()).toHaveAttribute("data-status", "stopped", { timeout: 5_000 });
      await page.waitForTimeout(800);
      await visibleTestId(page, "coach-try-again").click();
      const bubble = await settled(page, 1, 60_000);
      await expect(bubble).toHaveAttribute("data-status", "complete");
      await expect(bubble.getByTestId("coach-sentence").first()).toBeVisible();
      expect(statuses.filter((x) => x === 409), `CO-3 statuses ${statuses.join(",")}`).toEqual([]);
    },
  );

  test(
    "Stop before meta → Try again re-sends the same clientId: answered afresh, or the finished answer replayed (never counted twice) @p7 @local-only",
    { tag: coachStateTags("desktop-1440", "streaming") },
    async ({ page, coach, reviewDb, telemetry }) => {
      test.setTimeout(240_000);
      const user = await coach.lease("coach-fresh");
      await openCoach(page, `/review/${user.ref}/coach?ply=36`);

      const clientIds: string[] = [];
      let release: () => void = () => undefined;
      const stopped = new Promise<void>((resolve) => (release = resolve));
      await page.route(CO3, async (route) => {
        if (route.request().method() !== "POST") return route.fallback();
        const body = JSON.parse(route.request().postData() ?? "{}") as { clientId?: string };
        clientIds.push(body.clientId ?? "");
        if (clientIds.length > 1) return route.fallback();
        // The first question reaches the server (its rows are written and answered), but the page sees nothing until
        // Stop: the Stop lands before `meta`.
        void route.fetch().catch(() => undefined);
        await stopped;
        await route.abort().catch(() => undefined);
      });
      const retries: string[] = [];
      page.on("request", (r) => {
        if (isRetry(r)) retries.push(r.url());
      });

      const question = `Why was 19.Qd2 a miss? ${tag()}`;
      await ask(page, question, telemetry);
      await expect(page.getByTestId("coach-root")).toHaveAttribute("data-phase", "sending", { timeout: 10_000 });
      await visibleTestId(page, "coach-stop").click();
      release();
      await expect(page.getByTestId("coach-stopped").first()).toHaveText("Stopped", { timeout: 5_000 });
      await expect(page.getByTestId("coach-bubble").first()).toHaveAttribute("data-status", "stopped");

      // The server finished the first clientId's answer: resending that clientId could only replay it.
      await expect
        .poll(async () => (await answersTo(reviewDb, user.uid, question))[0]?.status ?? "none", { timeout: 60_000, intervals: [250] })
        .toMatch(/^(COMPLETE|FALLBACK|ABORTED)$/);
      const firstStatus = (await answersTo(reviewDb, user.uid, question))[0]?.status;

      await visibleTestId(page, "coach-try-again").click();
      const bubble = await settled(page, 1, 90_000);
      await expect(bubble).toHaveAttribute("data-status", "complete");
      // Round 8 (2g): the same typed question at the same ply is reused like a chip. When the server finished the
      // stopped answer (the page never saw it), Try again shows that answer (a replay, not counted); when the Stop
      // reached it first (ABORTED), the re-ask is a fresh answer.
      if (firstStatus === "COMPLETE") await expect(bubble).toHaveAttribute("data-replay", "");
      else await expect(bubble).not.toHaveAttribute("data-replay");
      await expect(bubble.getByTestId("coach-sentence").first()).toBeVisible();

      expect(clientIds, "two CO-3 posts").toHaveLength(2);
      // Round 9 item J (run 8 #20: a stale Try again with a fresh clientId was answered and counted again): Try again
      // re-sends the stopped question's own clientId, so the server answers it in place or replays what it finished.
      expect(clientIds[1], "Try again re-sends the stopped clientId").toBe(clientIds[0]);
      expect(retries, "no CO-4: there was no coach message to retry").toEqual([]);
      // One question with this text on the server, answered.
      await expect.poll(async () => (await answersTo(reviewDb, user.uid, question)).length, { timeout: 15_000 }).toBe(1);
      expect((await answersTo(reviewDb, user.uid, question))[0]?.status, "the answer is complete").toBe("COMPLETE");
    },
  );

  test(
    "Stop after meta, before any text → Try again is CO-4 retry of that coach message @p7 @local-only",
    { tag: coachStateTags("desktop-1440", "streaming") },
    async ({ page, coach, reviewDb, telemetry }) => {
      test.setTimeout(240_000);
      const user = await coach.lease("coach-fresh");
      await openCoach(page, `/review/${user.ref}/coach?ply=36`);
      // One sentence a second: `meta` arrives well before the first sentence.
      await withCoachFault(page, "slow");
      const co3: string[] = [];
      const retries: string[] = [];
      page.on("request", (r) => {
        if (isCo3(r)) co3.push(r.url());
        if (isRetry(r)) retries.push(new URL(r.url()).pathname);
      });

      const question = `Why was 19.Qd2 a miss? ${tag()}`;
      await ask(page, question, telemetry);
      // `meta` moved the screen from sending to thinking: the coach message ref is known.
      await expect(page.getByTestId("coach-root")).toHaveAttribute("data-phase", "thinking", { timeout: 30_000 });
      await visibleTestId(page, "coach-stop").click();
      await expect(page.getByTestId("coach-stopped").first()).toHaveText("Stopped", { timeout: 5_000 });
      const [row] = await answersTo(reviewDb, user.uid, question);
      expect(row, "the stopped answer's row").toBeTruthy();
      await expect
        .poll(async () => (await answersTo(reviewDb, user.uid, question))[0]?.status ?? "none", { timeout: 10_000, intervals: [200] })
        .toBe("ABORTED");

      await visibleTestId(page, "coach-try-again").click();
      await expect.poll(() => retries.length, { timeout: 10_000 }).toBe(1);
      expect(retries[0], "CO-4 on the stopped coach message").toBe(`/api/coach/messages/${row!.ref}/retry`);
      const bubble = await settled(page, 1, 90_000);
      await expect(bubble).toHaveAttribute("data-status", "complete");
      await expect(bubble).not.toHaveAttribute("data-replay");
      expect(co3, "the question was posted once; Try again never re-posts it").toHaveLength(1);
    },
  );
});

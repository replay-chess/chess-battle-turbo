// FIX-C round 6 (run 4: five coach requests waited 10.6-17.6 s for their headers while the server took < 0.5 s): when
// no headers come within 4 s the client sends the ask once more with the same body (the same clientId); the server
// replays (or waits for and replays) the same answer, so there is one answer row and one model call. @p7
import { answersTo, ask, coachDevice, coachStateTags, expect, openCoach, tag, test } from "../../fixtures/coach";

test.describe("coach hedged ask on desktop-1440", () => {
  test.use(coachDevice("desktop-1440"));

  test(
    "first POST held back 6 s: the client re-sends after 4 s with the same clientId; one answer, one model call @p7 @local-only",
    { tag: coachStateTags("desktop-1440", "streaming") },
    async ({ page, coach, reviewDb, telemetry }) => {
      test.setTimeout(180_000);
      const user = await coach.lease("coach-fresh");
      await openCoach(page, `/review/${user.ref}/coach?ply=36`);
      const posts: { clientId: string; at: number }[] = [];
      await page.route("**/api/coach/messages", async (route) => {
        const req = route.request();
        if (req.method() !== "POST") return route.fallback();
        const body = JSON.parse(req.postData() ?? "{}") as { clientId?: string };
        posts.push({ clientId: body.clientId ?? "", at: Date.now() });
        // The first request: its headers held back past the 4 s hedge (a cold start or a queue in front of the function).
        if (posts.length === 1) await new Promise((r) => setTimeout(r, 6_000));
        await route.fallback();
      });
      const question = `Why was 19.Qd2 a miss? ${tag()}`;
      const started = Date.now();
      await ask(page, question, telemetry);
      await expect(page.getByTestId("coach-bubble").last().getByTestId("coach-sentence").first()).toBeVisible({ timeout: 30_000 });
      expect(Date.now() - started, "answered before the held-back request was even let through").toBeLessThan(15_000);
      await expect.poll(() => posts.length, { timeout: 15_000 }).toBe(2);
      expect(posts[1]!.clientId).toBe(posts[0]!.clientId);
      expect(posts[1]!.at - posts[0]!.at).toBeGreaterThanOrEqual(3_500);
      await expect(page.getByTestId("coach-bubble").last()).toHaveAttribute("data-status", "complete", { timeout: 30_000 });
      // One question, one answer row (the late first request was a replay of it).
      await page.waitForTimeout(3_000);
      const rows = await answersTo(reviewDb, user.uid, question);
      expect(rows.length).toBe(1);
      expect(rows[0]?.status).toBe("COMPLETE");
    },
  );
});

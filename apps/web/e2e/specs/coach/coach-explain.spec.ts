// Explain this move from the review (phase-07 plan §12.5 `coach-explain.spec.ts`, owner tests T1–T2; D20). @p7 @smoke
//
// The `coach-member` persona owns the G-01 game (vs tal_fan_77), analysed, with the verified review text the product's
// writer stored. Start review → moments 1–3 (Reveal, the Ask link hovered on each: at most ONE CO-1 GET, D20) → moment
// 2's "Ask about this move" → the explain card "19.Qd2 · Miss · from your review" → Explain: the stored, verified
// explanation streams (`model = "stored"`), its SAN chips carry `data-checked` and the "Checked" tooltip, and the
// fair-use meter does not move (an explanation is not a question). Every answer is read back from coach_messages.
import { SAN_CHECKED_TITLES } from "../../../lib/coach/copy";
import { clickUntil, control, openReview } from "../review/_lib/review";
import { coachDevice, coachStateTags, expect, latestAnswer, questionsUsed, settled, test, visibleTestId, type CoachDevice } from "../../fixtures/coach";

test.describe.configure({ mode: "serial" });

for (const device of ["desktop-1440", "iphone"] as const satisfies readonly CoachDevice[]) {
  test.describe(`coach explain on ${device}`, () => {
    test.use(coachDevice(device));

    test(
      `review moment → Ask about this move → stored verified explanation, not counted (${device}) @p7 @smoke`,
      { tag: coachStateTags(device, "explain", "streaming") },
      async ({ page, coach, reviewDb }) => {
        test.setTimeout(300_000);
        const user = await coach.lease("coach-member");
        const contextGets: string[] = [];
        page.on("request", (r) => {
          if (r.url().includes("/api/coach/context")) contextGets.push(r.url());
        });

        await openReview(page, user.ref);
        // Hydration-safe: a click before React hydrates the review is lost (the P3 helper clicks until it lands).
        await clickUntil(control(page, "start-review"), () => expect(control(page, "reveal-answer")).toBeVisible({ timeout: 5_000 }), 60_000);
        const hrefs: string[] = [];
        for (let m = 1; m <= 3; m++) {
          await control(page, "reveal-answer").click({ timeout: 60_000 });
          const askLink = visibleTestId(page, "moment-ask-coach");
          await expect(askLink).toBeVisible({ timeout: 30_000 });
          if (device === "iphone") await askLink.dispatchEvent("pointerenter");
          else await askLink.hover();
          hrefs.push((await askLink.getAttribute("href")) ?? "");
          if (m < 3) {
            const next = page.locator('[data-testid="next-moment"]:visible, [data-testid="bar-next-moment"]:visible').first();
            if (await next.count()) await next.click();
            else {
              await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
              await page.keyboard.press("Enter");
            }
            await expect(control(page, "reveal-answer")).toBeVisible({ timeout: 30_000 });
          }
        }
        await page.waitForTimeout(1_000);
        expect(contextGets.length, "hovering all three moments fires at most one CO-1 request (D20)").toBeLessThanOrEqual(1);
        expect(hrefs[1]).toMatch(new RegExp(`^/review/${user.ref}/coach\\?ply=36&explain=1&from=moment$`));

        const q0 = await questionsUsed(reviewDb, user.uid);
        await page.goto(hrefs[1]!, { waitUntil: "domcontentloaded" });
        await expect(page.getByTestId("coach-root")).toBeVisible({ timeout: 90_000 });
        await expect(page.getByTestId("coach-root")).toHaveAttribute("data-board-state", "explain", { timeout: 60_000 });
        const card = visibleTestId(page, "coach-explain-card");
        await expect(card).toContainText(/19\.Qd2\s*·\s*Miss\s*·\s*from your review/);
        // coach-member has a history, so the log opens at the newest message: the card is right there, whole, without
        // scrolling (§4.2.7; it used to sit above the fold on phones and clipped on desktop).
        expect(await page.getByTestId("coach-bubble").count(), "the persona has a history").toBeGreaterThan(0);
        await expect(card).toBeInViewport({ ratio: device === "iphone" ? 0.6 : 1 });
        await expect(visibleTestId(page, "coach-explain")).toBeInViewport();
        await expect(page.getByTestId("coach-board")).toHaveAttribute("data-input", "", { timeout: 30_000 });

        const before = await page.getByTestId("coach-bubble").count();
        // Timed in the page, from the click event to the frame that shows the sentence. `expect().toBeVisible()` looks at
        // about 0, 100, 350, 850 and 1850 ms after the click call returns, so a wall clock around it reads 850 ms plus
        // the click for anything that came after 350 ms (CI run 53246538382: 1044 ms).
        const firstSentence = await page.evaluateHandle((bubbleIndex) => {
          const shown = new Promise<number>((resolve) => {
            document.addEventListener(
              "click",
              () => {
                // Not the event's own timeStamp: WebKit gives Playwright's click one from another clock.
                const clickedAt = performance.now();
                const look = () => {
                  const el = document.querySelectorAll('[data-testid="coach-bubble"]')[bubbleIndex]?.querySelector('[data-testid="coach-sentence"]');
                  if (el && el.getBoundingClientRect().height > 0) resolve(performance.now() - clickedAt);
                  else requestAnimationFrame(look);
                };
                requestAnimationFrame(look);
              },
              { capture: true, once: true },
            );
          });
          return { shown };
        }, before);
        await visibleTestId(page, "coach-explain").click();
        await expect(page.getByTestId("coach-bubble").nth(before).getByTestId("coach-sentence").first()).toBeVisible({ timeout: 10_000 });
        const firstSentenceMs = await firstSentence.evaluate((h) => h.shown);
        test.info().annotations.push({ type: "first-sentence-ms", description: String(Math.round(firstSentenceMs)) });
        expect(firstSentenceMs, "a measured duration").toBeGreaterThan(0);
        const bubble = await settled(page, before + 1);
        await expect(bubble).toHaveAttribute("data-status", "complete");
        await expect(bubble).toHaveAttribute("data-verified", "");
        await expect(bubble.getByTestId("coach-verified")).toBeVisible();
        const chips = bubble.locator("[data-checked]");
        expect(await chips.count(), "the explanation's moves are engine-checked chips").toBeGreaterThan(0);
        // FIX-3 (verify-3 S2): each chip is one the server checked, and its tooltip says where the move was found.
        const titles = await chips.evaluateAll((els) => els.map((e) => [e.getAttribute("data-source"), e.getAttribute("title")]));
        for (const [source, title] of titles) expect(title, String(source)).toBe(SAN_CHECKED_TITLES[source as keyof typeof SAN_CHECKED_TITLES]);
        // The plan's budget is < 1 s from the click to the first sentence (a stored explanation needs no model).
        expect(firstSentenceMs, "first sentence of a stored explanation").toBeLessThan(1_000);

        const row = await latestAnswer(reviewDb, user.uid);
        expect(row?.model, "the stored explanation (meta.model = stored)").toBe("stored");
        expect(row?.status).toBe("COMPLETE");
        expect(row?.verified).toBe(true);
        expect(await questionsUsed(reviewDb, user.uid), "an explanation is not counted").toBe(q0);
      },
    );
  });
}

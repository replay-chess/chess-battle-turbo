// "Report a wrong answer" (phase-07 plan §4.2.4, §4.2.5 Esc, flag `coach-feedback`; verify-1 UI finding 1). @p7
//
// `coach-member` (the G-01 thread with a verified answer the product stored) opens the coach on desktop. ⋯ → "Report a
// wrong answer" opens the popover and it STAYS open (the menu hands focus back to its trigger on close; the popover
// must not read that as a focus outside). Esc closes the popover only: the coach stays on screen (Esc goes back to the
// review only when nothing else consumes it). Then a reason and a note → Send → CO-7 stores the rating on that row
// (rating −1, the reason, the note), read back from coach_messages. With the ⋯ menu open, axe finds nothing.
import AxeBuilder from "@axe-core/playwright";
import { coachDevice, coachStateTags, expect, openCoach, tag, test, visibleTestId } from "../../fixtures/coach";

test.describe("coach report on desktop-1440", () => {
  test.use(coachDevice("desktop-1440"));

  test(
    "⋯ → Report opens and stays; Esc closes only the popover; a reason and a note are stored on the answer @p7",
    { tag: coachStateTags("desktop-1440", "suggested") },
    async ({ page, coach, reviewDb, telemetry }) => {
      test.setTimeout(180_000);
      const user = await coach.lease("coach-member");
      const url = `/review/${user.ref}/coach?ply=36`;
      await openCoach(page, url);
      await expect(page.getByTestId("coach-root")).toHaveAttribute("data-board-state", "suggested");

      // §4.2.8 "SAN is always in Geist Mono": every move of the stored verified answer is a mono chip (verify-1 UI 11).
      const answer = page.getByTestId("coach-answer").first();
      const chips = answer.locator("span[data-checked]");
      expect(await chips.allTextContents()).toEqual(expect.arrayContaining(["Qd2", "Rxf5"]));
      const fonts = await chips.evaluateAll((els) => [...new Set(els.map((e) => getComputedStyle(e).fontFamily))]);
      const prose = await answer.evaluate((e) => getComputedStyle(e).fontFamily);
      expect(fonts).toHaveLength(1);
      expect(fonts[0]).not.toBe(prose);
      expect(fonts[0]).toMatch(/mono/i);

      // The ⋯ menu open: nothing focusable is aria-hidden (a modal menu hid the page around it: aria-hidden-focus).
      await visibleTestId(page, "coach-more").first().click();
      await expect(page.getByTestId("coach-report")).toBeVisible();
      const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
      expect(axe.violations.map((v) => `${v.id}: ${v.nodes.slice(0, 3).map((n) => n.target.join(" ")).join(", ")}`)).toEqual([]);
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("coach-report")).toBeHidden();

      const popover = page.getByTestId("coach-report-popover");
      const openReport = async () => {
        await visibleTestId(page, "coach-more").first().click();
        await page.getByTestId("coach-report").click();
        await expect(popover).toBeVisible({ timeout: 10_000 });
      };
      await openReport();
      // It stays open (it used to close at once when the menu returned focus to its trigger).
      await page.waitForTimeout(500);
      await expect(popover).toBeVisible();

      await page.keyboard.press("Escape");
      await expect(popover).toBeHidden({ timeout: 5_000 });
      await page.waitForTimeout(1_000);
      expect(new URL(page.url()).pathname, "Esc in the popover does not leave the coach").toBe(`/review/${user.ref}/coach`);
      await expect(page.getByTestId("coach-root")).toBeVisible();
      // Focus goes back to the ⋯ button, not to <body> (verify-2 UI-6).
      await expect(visibleTestId(page, "coach-more").first()).toBeFocused();

      await openReport();
      await page.getByTestId("coach-report-wrong_move").click();
      const note = `the engine line looks off ${tag()}`;
      telemetry.forbid(note);
      await page.getByTestId("coach-report-note").fill(note);
      const sent = page.waitForResponse((r) => r.request().method() === "POST" && /\/api\/coach\/messages\/[^/]+\/feedback$/.test(new URL(r.url()).pathname));
      await page.getByTestId("coach-report-send").click();
      const res = await sent;
      expect(res.status()).toBe(204);
      await expect(popover).toBeHidden();
      const ref = new URL(res.url()).pathname.split("/")[4]!;
      const rows = await reviewDb.$queryRaw<{ rating: number | null; reason: string | null; note: string | null }[]>`
        SELECT rating::int AS rating, "ratingReason" AS reason, "ratingNote" AS note FROM coach_messages WHERE "referenceId" = ${ref} AND "userId" = ${user.uid}`;
      expect(rows).toEqual([{ rating: -1, reason: "wrong_move", note }]);
    },
  );
});

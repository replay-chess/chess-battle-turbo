// The coach's keyboard (phase-07 plan §12.5 `coach-keyboard.spec.ts`, §4.2.5, §4.2.6; P1 D20). @p7
//
// `coach-fresh` on a desktop (fine pointer, single-key shortcuts on): `A` on the review opens the coach at the move;
// `/` focuses the question box; Enter sends; ↑ in the empty box recalls the last question; `1` sends the first chip;
// `B` shows the last answer's line on the board; `2` sends the second chip; Esc stops an answer while it streams (the
// `slow` fault); Esc in the box blurs it and Esc again goes back to the review; `?` lists the Coach section of the shortcuts.
import { openReview, retryUntil } from "../review/_lib/review";
import { coachDevice, coachStateTags, expect, settled, tag, test, visibleTestId, withCoachFault } from "../../fixtures/coach";

test.describe.configure({ mode: "serial" });

const blur = (page: import("@playwright/test").Page) => page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

test.describe("coach keyboard on desktop-1440", () => {
  test.use(coachDevice("desktop-1440"));

  test(
    "A opens the coach; / focuses; ↑ recalls; 1 and 2 send chips; B shows the line; Esc stops, blurs, goes back; ? lists Coach @p7",
    { tag: coachStateTags("desktop-1440", "typing", "streaming", "suggested") },
    async ({ page, coach, telemetry }) => {
      test.setTimeout(300_000);
      const user = await coach.lease("coach-fresh");
      // FIX-C (m1): `A` opens the coach on the position the review shows. The review opens on 18.fxe3 (ply 34), so the
      // coach opens before 18…Bg3 (ply 35): a position with a move to talk about (the final position has none).
      await openReview(page, user.ref, "?ply=34");
      // Keys pressed before hydration are lost: press until the coach opens.
      await retryUntil(
        async () => {
          await blur(page);
          await page.keyboard.press("a");
        },
        () => page.waitForURL(new RegExp(`/review/${user.ref}/coach\\?`), { timeout: 3_000 }),
        60_000,
      );
      await expect(page.getByTestId("coach-root")).not.toHaveAttribute("data-phase", /loading/, { timeout: 60_000 });

      // `/` focuses the box (the palette stays closed); typing is the `typing` state; Enter sends.
      await blur(page);
      await page.keyboard.press("/");
      const input = visibleTestId(page, "coach-input");
      await expect(input).toBeFocused();
      await expect(page.getByTestId("command-palette-input")).toBeHidden();
      const question = `Why was 19.Qd2 a miss? ${tag()}`;
      // §12.5: a typed question never reaches telemetry (client or server).
      telemetry.forbid(question);
      await page.keyboard.type(question);
      await expect(page.getByTestId("coach-root")).toHaveAttribute("data-board-state", "typing");
      await page.keyboard.press("Enter");
      await settled(page, 1);
      // ↑ in the empty box recalls the last question.
      await input.focus();
      await page.keyboard.press("ArrowUp");
      await expect(input).toHaveValue(question);
      await input.fill("");

      // Esc blurs the box; then `1` sends the first chip.
      await page.keyboard.press("Escape");
      await expect(input).not.toBeFocused();
      const chip1 = page.locator('[data-testid="coach-chip-0"]:visible');
      const label1 = (await chip1.textContent())?.trim() ?? "";
      expect(label1.length).toBeGreaterThan(0);
      await page.keyboard.press("1");
      await expect(page.getByTestId("coach-user-bubble").last()).toContainText(label1, { timeout: 15_000 });
      await settled(page, 2);

      // `B` shows the last answer's line on the board.
      await page.keyboard.press("b");
      await expect(page.locator('[data-testid="coach-board"] [data-arrow]').first()).toBeAttached({ timeout: 10_000 });

      // `2` sends the second chip.
      const chip2 = page.locator('[data-testid="coach-chip-1"]:visible');
      const label2 = (await chip2.textContent())?.trim() ?? "";
      expect(label2.length).toBeGreaterThan(0);
      await page.keyboard.press("2");
      await expect(page.getByTestId("coach-user-bubble").last()).toContainText(label2, { timeout: 15_000 });
      await settled(page, 3);

      // Esc stops an answer while it streams (a new question with the `slow` fault: one sentence a second).
      await withCoachFault(page, "slow");
      await blur(page);
      await page.keyboard.press("/");
      const stopped = `Why was 19.Qd2 a miss? ${tag()}`;
      telemetry.forbid(stopped);
      await page.keyboard.type(stopped);
      await page.keyboard.press("Enter");
      await expect(page.getByTestId("coach-bubble").nth(3).getByTestId("coach-sentence").first()).toBeVisible({ timeout: 30_000 });
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("coach-stopped").last()).toHaveText("Stopped", { timeout: 5_000 });

      // `?` lists the Coach section; Esc closes it; Esc again → back to the review.
      await blur(page);
      await page.keyboard.press("Shift+Slash");
      const sheet = page.getByRole("dialog");
      await expect(sheet).toBeVisible({ timeout: 10_000 });
      await expect(sheet).toContainText("Coach");
      // Four columns at 1440: every row's keys stay inside their own row (no spill into the next column, no clipping).
      const spills = await page.getByTestId("shortcuts-dialog").locator("li").evaluateAll((items) =>
        items
          .map((li) => {
            const box = li.getBoundingClientRect();
            const keys = li.lastElementChild!.getBoundingClientRect();
            return keys.right > box.right + 0.5 || keys.left < box.left - 0.5 ? (li.textContent ?? "").trim() : null;
          })
          .filter((t) => t !== null),
      );
      expect(spills).toEqual([]);
      await page.keyboard.press("Escape");
      await expect(sheet).toBeHidden();
      await blur(page);
      await page.keyboard.press("Escape");
      await page.waitForURL(new RegExp(`/review/${user.ref}(\\?|$)`), { timeout: 30_000 });
    },
  );
});

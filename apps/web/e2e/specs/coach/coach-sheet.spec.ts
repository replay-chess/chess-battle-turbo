// The phone sheet keeps the newest message in view (phase-07 plan §4.1 rule 3: auto-scroll while at the bottom,
// otherwise the "New answer ↓" chip; verify-1 UI findings 4 and 16). @p7
//
// `coach-member` (the G-01 thread with a history the product stored) on a phone: the log opens at the newest message;
// "Expand conversation" then "Show board" keeps it there (it used to jump to the top, so later answers landed out of
// view with no chip); a typed question then streams into view; scrolled up, the next answer raises the chip instead,
// drawn on screen. `coach-fresh` (no thread yet) on a phone: the starter reads from its first line on open and after
// Expand → Show board (verify-2 UI-2: the toggle pin scrolled an empty thread to its bottom).
import type { Page } from "@playwright/test";
import { ask, coachDevice, coachStateTags, expect, openCoach, settled, tag, test, visibleTestId } from "../../fixtures/coach";

/** features/coach/CoachConversation.tsx FOLLOW_PX: within this many px of the bottom the log follows new messages. */
const FOLLOW_GAP_PX = 48;

const fromBottom = (page: Page) =>
  visibleTestId(page, "coach-log").evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight);

for (const device of ["iphone", "android"] as const) {
  test.describe(`coach sheet on ${device}`, () => {
    test.use(coachDevice(device));

    test(`an empty thread opens at the starter's first line and stays there after expand and collapse (${device}) @p7`, async ({ page, coach }) => {
      test.setTimeout(180_000);
      const user = await coach.lease("coach-fresh");
      await openCoach(page, `/review/${user.ref}/coach?ply=36`);
      await expect(visibleTestId(page, "coach-starter")).toBeVisible({ timeout: 30_000 });
      const top = () => visibleTestId(page, "coach-log").evaluate((el) => el.scrollTop);
      await page.waitForTimeout(1_000);
      expect(await top(), "the log opens at its top").toBe(0);
      const toggle = page.getByTestId("coach-sheet-toggle");
      await toggle.click();
      await expect(page.getByTestId("coach-root")).toHaveAttribute("data-sheet", "expanded");
      await toggle.click();
      await expect(page.getByTestId("coach-root")).not.toHaveAttribute("data-sheet", "expanded");
      await page.waitForTimeout(500);
      expect(await top(), "Show board leaves the starter at its first line").toBe(0);
      await expect(visibleTestId(page, "coach-starter")).toBeInViewport();
    });

    // fix-r14 item 3 (staging 0492a43f at 360: the expand control "needed a real mouse click; a synthetic click did
    // nothing"): it is one real button, named for assistive tech, that a script's click, the keyboard and a tap all
    // toggle, with aria-expanded following the sheet.
    test(`the sheet toggle is a real button: a scripted click, Enter and Space toggle it (${device}) @p7`, async ({ page, coach }) => {
      test.setTimeout(180_000);
      const user = await coach.lease("coach-fresh");
      await openCoach(page, `/review/${user.ref}/coach?ply=36`);
      await expect(visibleTestId(page, "coach-starter")).toBeVisible({ timeout: 30_000 });
      const root = page.getByTestId("coach-root");
      const toggle = page.getByRole("button", { name: "Expand conversation" });
      await expect(toggle).toHaveCount(1);
      await expect(toggle).toHaveAttribute("aria-expanded", "false");
      // A script's click (no pointer events at all).
      await toggle.evaluate((el) => (el as HTMLButtonElement).click());
      await expect(root).toHaveAttribute("data-sheet", "expanded");
      const collapse = page.getByRole("button", { name: "Show board" });
      await expect(collapse).toHaveAttribute("aria-expanded", "true");
      await collapse.dispatchEvent("click");
      await expect(root).not.toHaveAttribute("data-sheet", "expanded");
      // The keyboard.
      await toggle.focus();
      await page.keyboard.press("Enter");
      await expect(root).toHaveAttribute("data-sheet", "expanded");
      await expect(collapse).toBeFocused();
      await page.keyboard.press("Space");
      await expect(root).not.toHaveAttribute("data-sheet", "expanded");
      // A tap.
      await toggle.tap();
      await expect(root).toHaveAttribute("data-sheet", "expanded");
    });

    test(
      `expand and collapse keep the newest message in view; scrolled up, a new answer shows the chip (${device}) @p7`,
      { tag: coachStateTags(device, "suggested", "streaming") },
      async ({ page, coach, telemetry }) => {
        test.setTimeout(240_000);
        const user = await coach.lease("coach-member");
        await openCoach(page, `/review/${user.ref}/coach?ply=36`);
        await expect(page.getByTestId("coach-root")).toHaveAttribute("data-board-state", "suggested");
        const before = await page.getByTestId("coach-bubble").count();
        expect(before, "the persona has a history").toBeGreaterThan(0);
        await expect.poll(() => fromBottom(page), { message: "opens at the newest message" }).toBeLessThanOrEqual(FOLLOW_GAP_PX);

        const toggle = page.getByTestId("coach-sheet-toggle");
        await toggle.click();
        await expect(page.getByTestId("coach-root")).toHaveAttribute("data-sheet", "expanded");
        await expect.poll(() => fromBottom(page)).toBeLessThanOrEqual(FOLLOW_GAP_PX);
        await toggle.click();
        await expect(page.getByTestId("coach-root")).not.toHaveAttribute("data-sheet", "expanded");
        await expect.poll(() => fromBottom(page), { message: "Show board keeps the newest message" }).toBeLessThanOrEqual(FOLLOW_GAP_PX);
        await expect(page.getByTestId("coach-bubble").nth(before - 1)).toBeInViewport();

        const q1 = `Why was 19.Qd2 a miss? ${tag()}`;
        telemetry.forbid(q1);
        await ask(page, q1, telemetry);
        const answer = await settled(page, before + 1);
        await expect(answer).toBeInViewport();
        await expect(page.getByTestId("coach-new-answer")).toHaveCount(0);

        // Scrolled away from the bottom: the next answer does not yank the log; the chip offers it.
        await visibleTestId(page, "coach-log").evaluate((el) => el.scrollTo({ top: 0 }));
        await expect.poll(() => fromBottom(page)).toBeGreaterThan(FOLLOW_GAP_PX);
        const q2 = `What was the plan here? ${tag()}`;
        telemetry.forbid(q2);
        await ask(page, q2, telemetry);
        await settled(page, before + 2);
        // The chip is drawn on screen (sticky at the bottom of the log), not after the last bubble below the fold: the
        // click must not be what scrolls it into view (verify-2 UI-1).
        const newChip = visibleTestId(page, "coach-new-answer");
        await expect(newChip).toBeInViewport({ timeout: 10_000 });
        const onTop = await newChip.evaluate((el) => {
          const r = el.getBoundingClientRect();
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return !!hit && (hit === el || el.contains(hit));
        });
        expect(onTop, "the chip is the element under its own centre").toBe(true);
        await newChip.click();
        await expect.poll(() => fromBottom(page)).toBeLessThanOrEqual(FOLLOW_GAP_PX);
      },
    );
  });
}

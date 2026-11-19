// The general coach and ⌘K Ask (phase-07 plan §12.5 `coach-general.spec.ts`, §4.3, §4.4; owner test T10). @p7
//
// 1. A leased pool member (`coach-member`, its coach windows emptied by the lease, so the counted question never
//    walks a shared member towards the day cap or shares a burst bucket with a parallel run): /home → ⌘K → type a
//    question → Tab → the palette's Ask panel → Ask → `/coach?q=…` (then `/coach?from=palette`) in the general scope;
//    the question is sent once and a verified answer streams through CO-3; the row is read back.
// 2. A pool member with no games (P3's `review-empty` persona): /coach shows the empty state with Play and Import
//    (Import → /settings/connected) and no question box.
import { coachDevice, coachStateTags, expect, gotoOk, test } from "../../fixtures/coach";

test.describe.configure({ mode: "serial" });

test.describe("coach general on desktop-1440", () => {
  test.use(coachDevice("desktop-1440"));

  test(
    "⌘K → type → Tab → Ask → /coach answers a verified general question @p7",
    { tag: [...coachStateTags("desktop-1440", "streaming"), "@state:V3CommandPalette.ask"] },
    async ({ page, coach, reviewDb, telemetry }) => {
      test.setTimeout(240_000);
      const user = await coach.lease("coach-member");
      await gotoOk(page, "/home");
      const input = page.getByTestId("command-palette-input");
      await expect(async () => {
        if (!(await input.isVisible())) await page.keyboard.press("ControlOrMeta+K");
        await expect(input).toBeVisible({ timeout: 2_000 });
      }).toPass({ timeout: 30_000, intervals: [500, 1_000, 2_000] });
      const question = `Why did I lose my last game? ${Math.random().toString(36).slice(2, 6)}`;
      telemetry.forbid(question);
      await input.fill(question);
      await page.keyboard.press("Tab");
      await expect(page.getByTestId("palette-ask-panel")).toBeVisible({ timeout: 15_000 });
      // Shift+Tab goes back to the search with focus in its input, and Tab switches to Ask again (§4.4 Keys; verify-2 UI-3).
      await page.keyboard.press("Shift+Tab");
      await expect(page.getByTestId("palette-ask-panel")).toBeHidden();
      await expect(input).toBeFocused();
      await expect(input).toHaveValue(question);
      await page.keyboard.press("Tab");
      await expect(page.getByTestId("palette-ask-panel")).toBeVisible({ timeout: 15_000 });
      await page.getByTestId("palette-ask-submit").click();
      await page.waitForURL(/\/coach\?/, { timeout: 60_000 });
      await expect(page.getByTestId("coach-root")).toHaveAttribute("data-scope", "general", { timeout: 60_000 });
      await expect(page.getByTestId("coach-user-bubble").filter({ hasText: question })).toHaveCount(1, { timeout: 60_000 });
      const bubble = page.getByTestId("coach-bubble").last();
      await expect(bubble).toHaveAttribute("data-status", "complete", { timeout: 90_000 });
      await expect(bubble).toHaveAttribute("data-verified", "");
      const rows = await reviewDb.$queryRaw<{ status: string; verified: boolean; scope: string }[]>`
        SELECT a.status::text AS status, a.verified, t.kind::text AS scope FROM coach_messages q
        JOIN coach_messages a ON a."questionId" = q.id JOIN coach_threads t ON t.id = q."threadId"
        WHERE q."userId" = ${user.uid} AND q.text = ${question}`;
      expect(rows).toHaveLength(1);
      expect(rows[0]).toEqual({ status: "COMPLETE", verified: true, scope: "GENERAL" });
      await telemetry.expect("shell_palette_opened", {}, { source: "client" });
    },
  );

  test("a member with no games → the empty state with Play and Import, no question box @p7", async ({ page, persona }) => {
    test.setTimeout(180_000);
    await persona("review-empty");
    await gotoOk(page, "/coach");
    const empty = page.getByTestId("coach-no-games");
    await expect(empty).toBeVisible({ timeout: 30_000 });
    await expect(empty.getByRole("link", { name: /Play/ })).toBeVisible();
    const imp = empty.getByRole("link", { name: /Import/ });
    await expect(imp).toHaveAttribute("href", "/settings/connected");
    await expect(page.getByTestId("coach-input").filter({ visible: true })).toHaveCount(0);
  });
});

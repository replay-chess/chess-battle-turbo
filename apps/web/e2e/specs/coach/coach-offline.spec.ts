// Offline (phase-07 plan §12.5 `coach-offline.spec.ts`, §4.2.7). @p7
//
// `coach-member` (a stored thread: a verified answer and an engine-line fallback, written by the persona writer) on an
// iPhone: the history renders; the network drops (`context.setOffline(true)`) → the composer is disabled with the
// placeholder "Needs a connection" while the history stays readable; back online → the composer is enabled again.
import { coachDevice, coachStateTags, expect, openCoach, test } from "../../fixtures/coach";

test.describe.configure({ mode: "serial" });

test.describe("coach offline on iphone", () => {
  test.use(coachDevice("iphone"));

  test(
    "offline → composer disabled with Needs a connection, history readable; online → enabled @p7",
    { tag: coachStateTags("iphone", "suggested") },
    async ({ page, coach }) => {
      test.setTimeout(180_000);
      const user = await coach.lease("coach-member");
      await openCoach(page, `/review/${user.ref}/coach?ply=36`);
      const toggle = page.getByTestId("coach-sheet-toggle");
      if (await toggle.isVisible().catch(() => false)) await toggle.click();
      await expect(page.getByTestId("coach-bubble")).toHaveCount(2, { timeout: 30_000 });
      const input = page.getByTestId("coach-input").filter({ visible: true }).first();
      await expect(input).toBeEnabled();
      // The router prefetches the page's links (Back to review, the tab bar) once it is idle; going offline before they
      // finish makes Next log "Failed to fetch RSC payload" (the console guard's report, FIX-1 and FIX-2 runs). Offline
      // starts once the network is quiet.
      await page.waitForLoadState("networkidle");

      await page.context().setOffline(true);
      await expect(input).toBeDisabled({ timeout: 10_000 });
      await expect(input).toHaveAttribute("placeholder", "Needs a connection");
      await expect(page.getByTestId("coach-bubble").first()).toBeVisible();
      await expect(page.getByTestId("coach-bubble").first().getByTestId("coach-sentence").first()).toBeVisible();

      await page.context().setOffline(false);
      await expect(input).toBeEnabled({ timeout: 15_000 });
    },
  );
});

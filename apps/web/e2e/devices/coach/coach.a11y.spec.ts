// Accessibility of the coach (phase-07 plan §12.5 "Accessibility", §4.2.4; WCAG 2.1 AA). @p7
//
// axe (wcag2a/2aa/21a/21aa) on the coach in `suggested`, `streaming`, `ratelimit` and `paywall`, light and dark, on
// desktop-1440@100 and iphone@100: no violations allowed (the helper fails on any, serious or not). The demo route draws
// each state on the G-01 fixtures; the live roles are checked too: the thinking row is `role=status`, the countdown is
// `role=timer`, the conversation is a `log`.
import { expectNoAxeViolations } from "../a11y";
import { expect, test, waitForStable } from "../helpers";

const PROJECTS = new Set(["desktop-1440@100", "iphone@100"]);
const STATES = ["suggested", "streaming", "ratelimit", "paywall"] as const;

for (const state of STATES) {
  for (const theme of ["light", "dark"] as const) {
    test(`a11y coach ${state} ${theme} @p7`, async ({ page }, testInfo) => {
      test.skip(!PROJECTS.has(testInfo.project.name), "desktop-1440@100 and iphone@100 (plan §12.5)");
      const res = await page.goto(`/dev/ui/coach?state=${state}`);
      expect(res?.status()).toBe(200);
      await waitForStable(page);
      await expect(page.getByTestId("coach-root")).toBeVisible();
      await expect(page.getByRole("log").first()).toBeAttached();
      if (state === "streaming") await expect(page.locator('[data-testid="coach-thinking"][role="status"], [data-testid="coach-bubble"]').first()).toBeAttached();
      if (state === "ratelimit") await expect(page.getByRole("timer").first()).toBeAttached();
      if (state === "paywall") await expect(page.getByTestId("renew-sheet")).toBeVisible();
      await expectNoAxeViolations(page, { include: '[data-testid="coach-root"]', theme });
    });
  }
}

// axe on Settings › Account and the Delete account modal, light and dark (phase-10 plan §12.5 account.a11y, §4.12,
// §4.13; testing P10). @p10
//
// P1's expectNoAxeViolations (WCAG 2.0/2.1 A and AA: contrast, names, ARIA, landmarks; serious/critical fail) on every
// state of /dev/ui/account/delete (the real views on fixtures: the modal's default, active_sub, typed, deleting, error
// and deleted states over the page, and the page's account, verifying_email, exporting and error states), in both
// themes, on the four UI projects. The modal states also check the dialog semantics (role dialog, aria-modal, a name).
// Demo route because a deletion in flight, a failed delete and the email-code step are not reachable on demand with
// real data (the e2e specs cover the reachable states on rows).
import { expectNoAxeViolations } from "../a11y";
import { expect, test, waitForStable } from "../helpers";

const MODAL = ["default", "active_sub", "typed", "deleting", "error", "deleted"] as const;
const PAGE = ["account", "account_verifying_email", "account_exporting", "account_error"] as const;

for (const state of [...MODAL, ...PAGE]) {
  for (const theme of ["light", "dark"] as const) {
    test(`a11y p10 account ${state} ${theme} @p10`, async ({ page }) => {
      const res = await page.goto(`/dev/ui/account/delete?state=${state}`);
      expect(res?.status()).toBe(200);
      await expect(page.getByTestId("account-section")).toBeVisible({ timeout: 60_000 });
      const modal = (MODAL as readonly string[]).includes(state);
      if (modal) {
        const dialog = page.getByRole("dialog");
        await expect(dialog).toBeVisible();
        await expect(dialog).toHaveAttribute("aria-modal", "true");
        await expect(dialog).toHaveAccessibleName(state === "deleted" ? "Account deleted" : "Delete your account?");
      }
      await waitForStable(page);
      await expectNoAxeViolations(page, { include: modal ? '[data-testid="delete-account-dialog"]' : '[data-testid="account-demo"]', theme });
    });
  }
}

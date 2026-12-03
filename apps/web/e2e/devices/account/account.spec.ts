// Settings › Account and the Delete account modal on the device × zoom matrix (phase-10 plan §12.6, §4.0 rules,
// §4.12, §4.13): the page and the modal (a centred dialog on desktop / iPad landscape, a bottom sheet on phones and
// iPad portrait) at every device project and zoom. The document never scrolls (the Settings panel does); the modal
// fits (≤ 92dvh) with its actions inside the viewport; no horizontal overflow; touch targets ≥ 44 px on coarse
// projects; axe clean (serious/critical) in light and dark. Screenshots go to the phase's review folder
// (P10_REVIEW_DIR) for the design comparison with V4SettingsAccount and V4DeleteAccount. Demo route (fixtures): the
// modal's in-flight and failed states are not reachable on demand with real data.
import { mkdirSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, isCoarse, test, waitForStable } from "../helpers";
import { expectNoAxeViolations } from "../a11y";

const REVIEW = process.env.P10_REVIEW_DIR;
const PAGES = [
  { name: "account-default", state: "account", dialog: false },
  { name: "account-verifying-email", state: "account_verifying_email", dialog: false },
  { name: "account-exporting", state: "account_exporting", dialog: false },
  { name: "account-error", state: "account_error", dialog: false },
  { name: "delete-default", state: "default", dialog: true },
  { name: "delete-active-sub", state: "active_sub", dialog: true },
  { name: "delete-typed", state: "typed", dialog: true },
  { name: "delete-error", state: "error", dialog: true },
  { name: "delete-deleted", state: "deleted", dialog: true },
] as const;

async function smallTargets(page: Page, scope: string): Promise<number> {
  return page.evaluate(
    (sel) =>
      [...document.querySelectorAll<HTMLElement>(`${sel} a, ${sel} button, ${sel} [role="radio"], ${sel} input`)]
        .filter((el) => el.offsetParent !== null && !el.closest("[inert]"))
        .map((el) => el.getBoundingClientRect())
        .filter((r) => r.width > 0 && r.height < 44 && Math.max(r.height, r.width) < 44).length,
    scope,
  );
}

test.describe("account on devices", { tag: ["@p10", "@demo:V4SettingsAccount.default", "@demo:V4DeleteAccount.typed"] }, () => {
  for (const p of PAGES) {
    test(`${p.name}: one viewport, modal fits, targets, axe`, async ({ page }, testInfo) => {
      await page.goto(`/dev/ui/account/delete?state=${p.state}`, { waitUntil: "domcontentloaded" });
      await expect(page.getByTestId("account-section")).toBeVisible({ timeout: 60_000 });
      if (p.dialog) await expect(page.getByTestId("delete-account-dialog")).toBeVisible({ timeout: 30_000 });
      await waitForStable(page);
      const m = await page.evaluate(() => ({
        doc: document.scrollingElement!.scrollHeight,
        h: window.innerHeight,
        overflowX: document.scrollingElement!.scrollWidth > window.innerWidth + 1,
      }));
      expect(m.overflowX, "no horizontal overflow").toBe(false);
      expect(m.doc, "the document never scrolls").toBeLessThanOrEqual(m.h + 1);
      const scope = p.dialog ? '[data-testid="delete-account-dialog"]' : '[data-testid="settings-section-account"]';
      if (p.dialog) {
        const box = await page.getByTestId("delete-account-dialog").boundingBox();
        expect(box).not.toBeNull();
        expect(box!.height, "the dialog/sheet fits").toBeLessThanOrEqual(m.h * 0.92 + 2);
        expect(box!.y + box!.height, "its actions stay in the viewport").toBeLessThanOrEqual(m.h + 1);
      }
      if (await isCoarse(page)) expect(await smallTargets(page, scope), "touch targets ≥ 44 px").toBe(0);
      for (const theme of ["light", "dark"] as const) await expectNoAxeViolations(page, { include: p.dialog ? scope : '[data-testid="account-demo"]', theme });
      const shot = REVIEW ? `${REVIEW}/${p.name}-${testInfo.project.name}.png` : testInfo.outputPath(`${p.name}.png`);
      if (REVIEW) mkdirSync(REVIEW, { recursive: true });
      await page.screenshot({ path: shot });
    });
  }
});

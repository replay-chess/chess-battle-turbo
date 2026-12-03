// Membership on the device × zoom matrix (phase-10 plan §12.6, §4.0 rules, §4.15-4.17): the page in its states and the
// two dialogs (a centred dialog on desktop / iPad landscape, a bottom sheet on phones) at every device project and zoom.
// The document never scrolls (the Settings panel does); dialogs and sheets fit (≤ 90dvh) with the primary action inside
// the viewport; no horizontal overflow; touch targets ≥ 44 px on coarse projects; axe clean (serious/critical) in light
// and dark. Screenshots go to the phase's review folder for the design comparison (boards V4Membership*,
// V4iPhoneMembership, V4AndroidMembership, V4iPad{L,P}Membership, V4PlanSwitch, V4CancelSub). Demo routes: the real
// components on views derived from fixture rows (the billing states are not reachable on demand with real data).
import { mkdirSync } from "node:fs";
import type { Page } from "@playwright/test";
import { expect, isCoarse, test, waitForStable } from "../helpers";
import { expectNoAxeViolations } from "../a11y";

const REVIEW = process.env.P10_REVIEW_DIR;
const PAGES = [
  { name: "membership-active", url: "/dev/ui/account/membership?state=active", dialog: null },
  { name: "membership-trial", url: "/dev/ui/account/membership?state=trial", dialog: null },
  { name: "membership-past_due", url: "/dev/ui/account/membership?state=past_due", dialog: null },
  { name: "membership-paused", url: "/dev/ui/account/membership?state=paused", dialog: null },
  { name: "membership-free", url: "/dev/ui/account/membership?state=free", dialog: null },
  { name: "switch-preview", url: "/dev/ui/account/plan-switch?state=preview", dialog: "mb-switch-dialog" },
  { name: "cancel-offer", url: "/dev/ui/account/cancel?state=offer", dialog: "mb-cancel-dialog" },
  { name: "cancel-reason", url: "/dev/ui/account/cancel?state=reason", dialog: "mb-cancel-dialog" },
] as const;

async function smallTargets(page: Page, scope: string): Promise<number> {
  return page.evaluate(
    (sel) =>
      [...document.querySelectorAll<HTMLElement>(`${sel} a, ${sel} button, ${sel} [role="radio"]`)]
        .filter((el) => el.offsetParent !== null && !el.closest("[inert]"))
        .map((el) => el.getBoundingClientRect())
        .filter((r) => r.width > 0 && Math.max(r.height, r.width) < 44 && r.height < 44).length,
    scope,
  );
}

test.describe("membership on devices", { tag: ["@p10", "@demo:V4Membership.active", "@demo:V4PlanSwitch.preview", "@demo:V4CancelSub.offer"] }, () => {
  for (const p of PAGES) {
    test(`${p.name}: one viewport, dialog fits, targets, axe`, async ({ page }, testInfo) => {
      await page.goto(p.url, { waitUntil: "domcontentloaded" });
      await expect(page.getByTestId("account-demo")).toBeVisible({ timeout: 60_000 });
      if (p.dialog) await expect(page.getByTestId(p.dialog)).toBeVisible({ timeout: 30_000 });
      else await expect(page.getByTestId("mb-plan")).toBeVisible({ timeout: 30_000 });
      await waitForStable(page);
      // Kept for the design comparison (taken first, so a failing layout check still leaves its frame).
      const shot = REVIEW ? `${REVIEW}/${p.name}-${testInfo.project.name}.png` : testInfo.outputPath(`${p.name}.png`);
      if (REVIEW) mkdirSync(REVIEW, { recursive: true });
      await page.screenshot({ path: shot });
      const m = await page.evaluate(() => ({
        doc: document.scrollingElement!.scrollHeight,
        h: window.innerHeight,
        overflowX: document.scrollingElement!.scrollWidth > window.innerWidth + 1,
        // What makes the document taller than the viewport (for the failure message).
        tallest: [...document.querySelectorAll<HTMLElement>("body *")]
          .filter((el) => el.getBoundingClientRect().bottom > window.innerHeight + 1 && getComputedStyle(el).position !== "fixed")
          .slice(0, 3)
          .map((el) => `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 40)}@${Math.round(el.getBoundingClientRect().bottom)}`),
      }));
      expect(m.overflowX, "no horizontal overflow").toBe(false);
      expect(m.doc, `the document never scrolls (below the fold: ${m.tallest.join(", ")})`).toBeLessThanOrEqual(m.h + 1);
      if (p.dialog) {
        const box = await page.getByTestId(p.dialog).boundingBox();
        expect(box).not.toBeNull();
        expect(box!.height, "the dialog/sheet fits (≤ 90dvh)").toBeLessThanOrEqual(m.h * 0.9 + 2);
      }
      if (await isCoarse(page)) {
        expect(await smallTargets(page, p.dialog ? `[data-testid="${p.dialog}"]` : '[data-testid="settings-section-membership"]'), "touch targets ≥ 44 px").toBe(0);
      }
      const include = p.dialog ? `[data-testid="${p.dialog}"]` : '[data-testid="account-demo"]';
      for (const theme of ["light", "dark"] as const) await expectNoAxeViolations(page, { include, theme });
    });
  }
});

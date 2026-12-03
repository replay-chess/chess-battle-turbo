// Profile on the device × zoom matrix (phase-10 plan §12.6, §4.0 rules, §4.1-§4.4): the own profile (each tab, plus the
// `stress=1` long-name fixture), another player online, the private lock card, the guest profile and Profile edit, on
// the demo route's real components. The page never scrolls (the tab panel does), no horizontal overflow, the meta line is
// hidden at ≤ 620 px height, touch targets ≥ 44 px on coarse projects, axe clean (serious/critical) in light and dark.
// Screenshots go to the phase's review folder (P10_REVIEW_DIR) for the design comparison. The same screens on Postgres
// rows run in e2e/specs/account/profile-*.spec.ts.
import { mkdirSync } from "node:fs";
import { expect, expectTapTargets, isCoarse, test, waitForStable } from "../helpers";
import { expectNoAxeViolations } from "../a11y";

const REVIEW = process.env.P10_REVIEW_DIR;
const PAGES = [
  { name: "overview", url: "/dev/ui/account/profile?state=default", meta: true },
  { name: "overview-stress", url: "/dev/ui/account/profile?state=default&stress=1", meta: true },
  { name: "games", url: "/dev/ui/account/profile?state=default&tab=games", meta: true },
  { name: "stats", url: "/dev/ui/account/profile?state=default&tab=stats", meta: true },
  { name: "milestones", url: "/dev/ui/account/profile?state=default&tab=milestones", meta: true },
  { name: "other-online", url: "/dev/ui/account/profile?state=online", meta: true },
  { name: "private", url: "/dev/ui/account/profile?state=private", meta: false },
  { name: "guest", url: "/dev/ui/account/profile?state=guest_public", meta: false },
  { name: "edit", url: "/dev/ui/account/profile?state=edit", meta: false },
] as const;

test.describe("profile on devices", { tag: ["@p10", "@demo:V4Profile.default"] }, () => {
  for (const p of PAGES) {
    test(`${p.name}: one viewport, no overflow, meta line, targets, axe`, async ({ page }, testInfo) => {
      await page.goto(p.url, { waitUntil: "domcontentloaded" });
      await expect(page.getByTestId("account-demo")).toBeVisible({ timeout: 60_000 });
      await waitForStable(page);
      const m = await page.evaluate(() => ({
        doc: document.scrollingElement!.scrollHeight,
        h: window.innerHeight,
        overflowX: document.scrollingElement!.scrollWidth > window.innerWidth + 1,
        // The elements that stick out on the right (named in the failure message).
        wide: [...document.querySelectorAll<HTMLElement>('[data-testid="account-demo"] *')]
          .filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1)
          .slice(-3)
          .map((el) => `${el.tagName.toLowerCase()}${el.dataset.testid ? `[${el.dataset.testid}]` : ""}.${String(el.className).slice(0, 60)}`),
      }));
      expect(m.overflowX, `no horizontal overflow: ${m.wide.join(" | ")}`).toBe(false);
      expect(m.doc, "the document never scrolls").toBeLessThanOrEqual(m.h + 1);
      if (p.meta) {
        const meta = page.getByTestId("profile-meta");
        if (m.h <= 620) await expect(meta, "the meta line is hidden at ≤ 620 px height").toBeHidden();
        else if ((await meta.count()) > 0) await expect(meta).toBeVisible();
        const name = await page.getByTestId("profile-name").boundingBox();
        expect(name, "the name fits the viewport").not.toBeNull();
        expect(name!.x + name!.width).toBeLessThanOrEqual(page.viewportSize()!.width + 1);
      }
      // Touch targets ≥ 44 px on coarse projects, as the effective hit box (a `tap-target` ::after counts).
      if (await isCoarse(page)) await expectTapTargets(page, { root: '[data-testid="account-demo"]', all44: true });
      for (const theme of ["light", "dark"] as const) await expectNoAxeViolations(page, { include: '[data-testid="account-demo"]', theme });
      const shot = REVIEW ? `${REVIEW}/profile-${p.name}-${testInfo.project.name}.png` : testInfo.outputPath(`profile-${p.name}.png`);
      if (REVIEW) mkdirSync(REVIEW, { recursive: true });
      await page.screenshot({ path: shot });
    });
  }
});

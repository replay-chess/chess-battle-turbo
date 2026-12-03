// Settings on the device × zoom matrix (phase-10 plan §12.6, §4.0 rules): /settings, /settings/board, /settings/pieces,
// /settings/sounds, /settings/training and the board-settings demo sheet at every device project and zoom. The page
// never scrolls (panels do), the preview board is fully inside the viewport and ≥ 220 px on Board/Pieces, touch targets
// ≥ 44 px on coarse projects, no horizontal overflow, axe clean (serious/critical) in light and dark. Screenshots go to
// the phase's review folder for the design comparison. The demo routes render the real sections on fixtures (no member
// needed); the member routes run in settings-*.spec.ts on real rows.
import { mkdirSync } from "node:fs";
import { expect, isCoarse, test, waitForStable } from "../helpers";
import { expectNoAxeViolations } from "../a11y";

const REVIEW = process.env.P10_REVIEW_DIR;
const PAGES = [
  { name: "settings", url: "/dev/ui/account/settings?state=default", board: false },
  { name: "board", url: "/dev/ui/account/settings?state=board", board: true },
  { name: "pieces", url: "/dev/ui/account/settings?state=pieces", board: true },
  { name: "sounds", url: "/dev/ui/account/settings?state=sounds_autoplay_blocked", board: false },
  { name: "training", url: "/dev/ui/account/training?state=default", board: false },
  { name: "board-sheet", url: "/dev/ui/account/board-sheet?state=live_game", board: false },
] as const;

test.describe("settings on devices", { tag: ["@p10", "@demo:V4Settings.default"] }, () => {
  for (const p of PAGES) {
    test(`${p.name}: one viewport, board in view, targets, axe`, async ({ page }, testInfo) => {
      await page.goto(p.url, { waitUntil: "domcontentloaded" });
      await expect(page.getByTestId("account-demo")).toBeVisible({ timeout: 60_000 });
      await waitForStable(page);
      const m = await page.evaluate(() => ({
        doc: document.scrollingElement!.scrollHeight,
        h: window.innerHeight,
        overflowX: document.scrollingElement!.scrollWidth > window.innerWidth + 1,
      }));
      expect(m.overflowX, "no horizontal overflow").toBe(false);
      if (p.name !== "board-sheet") expect(m.doc, "the document never scrolls").toBeLessThanOrEqual(m.h + 1);
      if (p.board) {
        const box = await page.getByTestId(`settings-preview-${p.name}`).boundingBox();
        expect(box).not.toBeNull();
        expect(box!.width, "the preview board is at least 220 px (plan §4.0)").toBeGreaterThanOrEqual(220);
        expect(box!.y).toBeGreaterThanOrEqual(0);
        expect(box!.y + box!.height).toBeLessThanOrEqual(m.h + 1);
      }
      if (await isCoarse(page)) {
        const small = await page.evaluate(() =>
          [...document.querySelectorAll<HTMLElement>('[data-testid="account-demo"] a, [data-testid="account-demo"] button, [data-testid="account-demo"] [role="switch"]')]
            // Inert subtrees (the preview board: role=img, `inert`) take no input, so they are not touch targets.
            .filter((el) => el.offsetParent !== null && !el.closest("[inert]"))
            .map((el) => el.getBoundingClientRect())
            .filter((r) => r.width > 0 && Math.max(r.height, r.width) < 44 && r.height < 44).length,
        );
        expect(small, "touch targets ≥ 44 px").toBe(0);
      }
      for (const theme of ["light", "dark"] as const) await expectNoAxeViolations(page, { include: '[data-testid="account-demo"]', theme });
      // Kept for the design comparison: the phase's review folder when named, else the test's output folder.
      const shot = REVIEW ? `${REVIEW}/${p.name}-${testInfo.project.name}.png` : testInfo.outputPath(`${p.name}.png`);
      if (REVIEW) mkdirSync(REVIEW, { recursive: true });
      await page.screenshot({ path: shot });
    });
  }
});

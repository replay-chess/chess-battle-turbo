// Settings › Notifications and the pre-permission prompt on the device × zoom matrix (phase-10 plan §12.6, §4.0, §4.10,
// §4.11): every board state on the demo routes (the browser-dependent states cannot be reached on demand on every
// device: permission denied, iOS outside the Home Screen app, an open permission request). The page never scrolls
// (the panel does), the prompt fits (its primary button inside the viewport without scrolling the sheet), no
// horizontal overflow, touch targets ≥ 44 px on coarse projects, axe clean (serious/critical) in light and dark.
// Screenshots go to the phase's review folder for the design comparison. Real permission flows on real rows:
// e2e/specs/account/{notifications,notif-prompt}.spec.ts.
import { mkdirSync } from "node:fs";
import { expect, isCoarse, test, waitForStable } from "../helpers";
import { expectNoAxeViolations } from "../a11y";

const REVIEW = process.env.P10_REVIEW_DIR;
const PAGES = [
  ...["push_off", "enabled", "denied", "ios_install", "asking", "unsupported", "tz_mismatch"].map((s) => ({ name: `notify-${s}`, url: `/dev/ui/account/notify?state=${s}`, dialog: false })),
  { name: "notify-tournaments", url: "/dev/ui/account/notify?state=enabled&tournaments=1", dialog: false },
  ...["ask", "waiting", "denied", "ios_install_first"].map((s) => ({ name: `prompt-${s}`, url: `/dev/ui/account/notif-prompt?state=${s}`, dialog: true })),
  { name: "prompt-granted", url: "/dev/ui/account/notif-prompt?state=granted", dialog: false },
];

test.describe("notifications on devices", { tag: ["@p10", "@demo:V4SettingsNotifications.default", "@demo:V3NotifPrompt.default"] }, () => {
  for (const p of PAGES) {
    test(`${p.name}: one viewport, fits, targets, axe`, async ({ page }, testInfo) => {
      await page.goto(p.url, { waitUntil: "domcontentloaded" });
      await expect(page.getByTestId("account-demo")).toBeVisible({ timeout: 60_000 });
      await expect(page.getByTestId("settings-section-notifications")).toBeVisible();
      if (p.dialog) await expect(page.getByTestId("notif-prompt")).toBeVisible();
      await waitForStable(page);
      const m = await page.evaluate(() => ({
        doc: document.scrollingElement!.scrollHeight,
        h: window.innerHeight,
        overflowX: document.scrollingElement!.scrollWidth > window.innerWidth + 1,
      }));
      expect(m.overflowX, "no horizontal overflow").toBe(false);
      expect(m.doc, "the document never scrolls").toBeLessThanOrEqual(m.h + 1);
      if (p.dialog) {
        const dialog = await page.getByTestId("notif-prompt").boundingBox();
        expect(dialog).not.toBeNull();
        expect(dialog!.height, "the prompt fits in 90dvh").toBeLessThanOrEqual(m.h * 0.9 + 1);
        const primary = page.getByTestId("notif-prompt-body").getByRole("button").last();
        const box = await primary.boundingBox();
        expect(box!.y + box!.height, "the primary action is inside the viewport").toBeLessThanOrEqual(m.h + 1);
      }
      const scope = p.dialog ? '[data-testid="notif-prompt"]' : '[data-testid="account-demo"]';
      if (await isCoarse(page)) {
        const small = await page.evaluate(
          (sel) =>
            [...document.querySelectorAll<HTMLElement>(`${sel} a, ${sel} button, ${sel} [role="switch"], ${sel} select`)]
              .filter((el) => el.offsetParent !== null && !el.closest("[inert]"))
              .map((el) => el.getBoundingClientRect())
              .filter((r) => r.width > 0 && Math.max(r.height, r.width) < 44 && r.height < 44).length,
          scope,
        );
        expect(small, "touch targets ≥ 44 px").toBe(0);
      }
      for (const theme of ["light", "dark"] as const) await expectNoAxeViolations(page, { include: scope, theme });
      const shot = REVIEW ? `${REVIEW}/${p.name}-${testInfo.project.name}.png` : testInfo.outputPath(`${p.name}.png`);
      if (REVIEW) mkdirSync(REVIEW, { recursive: true });
      await page.screenshot({ path: shot });
    });
  }
});

// Visual baselines of the P10 account screens (phase-10 plan §12.6 X10, WP2.4 "visual baselines per theme", DoD
// "visual baselines committed"; verify-2 M4). @p10 @visual
//
// The plan's key states: profile overview, Settings › Board, membership active / trial / past_due / paused, the delete
// dialog typed, notifications enabled: 8 screens on desktop-1440@100 and iphone@100, light and dark = 32 images under
// e2e/__screenshots__/<project>/account/p10.visual.spec.ts/. The screens are the /dev/ui/account demo routes (fixed DTOs:
// the same pixels every run); their real-row reaches are the account specs and account/real-routes.spec.ts. Reduced
// motion (the devices config), a fixed browser clock, `[data-vr-mask]` masked; maxDiffPixelRatio from the config.
//
// Made and compared only in the official Playwright image (fonts and rasterisation must match), as p09.visual.spec.ts:
// the devices job serves the build, then this file runs in mcr.microsoft.com/playwright:v1.58.2-noble through the
// loopback proxy (`--update-snapshots` writes the baselines). Baselines change only through the `update-snapshots`
// label (.github/workflows/update-snapshots.yml).
import { setTheme } from "../a11y";
import { expect, test, waitForStable } from "../helpers";

const OFFICIAL_IMAGE = process.env.PLAYWRIGHT_BROWSERS_PATH === "/ms-playwright";
const RUN = OFFICIAL_IMAGE || process.env.VISUAL === "1";
const FIXED_NOW = new Date("2026-11-18T12:00:00Z");
const THEME_STORAGE_KEY = "chess-battle-theme";
const PROJECTS = new Set(["desktop-1440@100", "iphone@100"]);
const MASK = "[data-vr-mask]";

type Shot = { id: string; path: string };

const P10_SHOTS: Shot[] = [
  { id: "profile-overview", path: "/dev/ui/account/profile?state=default" },
  { id: "settings-board", path: "/dev/ui/account/settings?state=board" },
  { id: "membership-active", path: "/dev/ui/account/membership?state=active" },
  { id: "membership-trial", path: "/dev/ui/account/membership?state=trial" },
  { id: "membership-past-due", path: "/dev/ui/account/membership?state=past_due" },
  { id: "membership-paused", path: "/dev/ui/account/membership?state=paused" },
  { id: "delete-typed", path: "/dev/ui/account/delete?state=typed" },
  { id: "notifications-enabled", path: "/dev/ui/account/notify?state=enabled" },
];

test.describe("P10 visual @p10 @visual", () => {
  test.skip(!RUN, "visual baselines run only in the official Playwright image (or with VISUAL=1)");
  // eslint-disable-next-line no-empty-pattern -- Playwright needs a destructuring pattern here
  test.beforeEach(({}, testInfo) => {
    test.skip(!PROJECTS.has(testInfo.project.name), "the plan's visual projects only (desktop-1440@100, iphone@100)");
  });

  for (const shot of P10_SHOTS) {
    for (const theme of ["light", "dark"] as const) {
      test(`${shot.id} ${theme}`, async ({ page }) => {
        test.setTimeout(90_000);
        await page.clock.install({ time: FIXED_NOW });
        await page.addInitScript(
          ({ key, value }) => {
            try {
              localStorage.setItem(key, value);
            } catch {
              // storage blocked: setTheme() still switches the class
            }
          },
          { key: THEME_STORAGE_KEY, value: theme },
        );
        const res = await page.goto(shot.path);
        expect(res?.status()).toBe(200);
        await expect(page.getByTestId("account-demo").first()).toBeVisible({ timeout: 60_000 });
        await waitForStable(page);
        await setTheme(page, theme);
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        await expect(page).toHaveScreenshot(`${shot.id}-${theme}.png`, { mask: [page.locator(MASK)] });
      });
    }
  }
});

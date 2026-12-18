// Visual baselines of the P12 screens (phase-12 plan §12.3 "Visual baselines (CTe X10)"; WP-H "the visual spec +
// baselines"). @p12 @visual
//
// The plan's set: V4Tournaments `default` and `empty`; V4TournamentLive `searching` and `in_game`; V4TournamentResults
// `default`; V4Admin `default`; V4AdminTournamentCreate `validation` (the four errors after Create): 7 screens on
// desktop-1440@100 and iphone@100, light and dark = 28 images under e2e/__screenshots__/<project>/layout/p12.visual.spec.ts/.
// The screens are the /dev/ui/tournaments and /dev/ui/admin demo routes (fixed DTOs and a frozen clock: the same pixels
// every run); their real-row reaches are the tournaments and admin specs. Reduced motion (the devices config), a fixed
// browser clock, `[data-vr-mask]` masked; maxDiffPixelRatio from the config. The plan names
// `e2e/devices/visual/tournaments.spec.ts`; the file sits in layout/ like p05/p06/p10's visual specs, because the
// devices config's projects match layout/** (no config edit).
//
// Made and compared only in the official Playwright image (fonts and rasterisation must match), as p10.visual.spec.ts:
// the devices server serves the build, then this file runs in mcr.microsoft.com/playwright:v1.58.2-noble through the
// loopback proxy (`--update-snapshots` writes the baselines). Baselines change only through the `update-snapshots`
// label (.github/workflows/update-snapshots.yml).
import type { Page } from "@playwright/test";
import { setTheme } from "../a11y";
import { expect, test, waitForStable } from "../helpers";

const OFFICIAL_IMAGE = process.env.PLAYWRIGHT_BROWSERS_PATH === "/ms-playwright";
const RUN = OFFICIAL_IMAGE || process.env.VISUAL === "1";
/** = features/admin/fixtures.ts DEMO_TOURNAMENTS_NOW (the create form's defaults and errors are relative to it). */
const FIXED_NOW = new Date("2026-10-31T12:00:00.000Z");
const THEME_STORAGE_KEY = "chess-battle-theme";
const PROJECTS = new Set(["desktop-1440@100", "iphone@100"]);
const MASK = "[data-vr-mask]";

type Shot = { id: string; path: string; ready: string; act?: (page: Page) => Promise<void> };

const P12_SHOTS: Shot[] = [
  { id: "list-default", path: "/dev/ui/tournaments?screen=list&state=default&tab=live", ready: "tournaments-screen" },
  { id: "list-empty", path: "/dev/ui/tournaments?screen=list&state=empty&tab=upcoming", ready: "tournaments-empty" },
  { id: "live-searching", path: "/dev/ui/tournaments?screen=live&state=searching", ready: "arena-screen" },
  { id: "live-in-game", path: "/dev/ui/tournaments?screen=live&state=in_game", ready: "arena-screen" },
  { id: "results-default", path: "/dev/ui/tournaments?screen=results&state=default", ready: "results-screen" },
  { id: "admin-dashboard", path: "/dev/ui/admin?screen=dashboard&state=default", ready: "admin-shell" },
  {
    id: "admin-create-validation",
    path: "/dev/ui/admin?screen=create&state=validation",
    ready: "tournament-form",
    act: async (page) => {
      await expect(page.locator('[data-testid="tournament-form"][data-hydrated]')).toBeVisible({ timeout: 60_000 });
      await page.getByRole("button", { name: "Create Tournament" }).click();
      await expect(page.getByTestId("tournament-form-note")).toHaveText("4 fields need attention.");
    },
  },
];

test.describe("P12 visual @p12 @visual", () => {
  test.skip(!RUN, "visual baselines run only in the official Playwright image (or with VISUAL=1)");
  // eslint-disable-next-line no-empty-pattern -- Playwright needs a destructuring pattern here
  test.beforeEach(({}, testInfo) => {
    test.skip(!PROJECTS.has(testInfo.project.name), "the plan's visual projects only (desktop-1440@100, iphone@100)");
  });

  for (const shot of P12_SHOTS) {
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
        await expect(page.getByTestId(shot.ready).first()).toBeVisible({ timeout: 60_000 });
        await shot.act?.(page);
        await waitForStable(page);
        await setTheme(page, theme);
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        await expect(page).toHaveScreenshot(`${shot.id}-${theme}.png`, { mask: [page.locator(MASK)] });
      });
    }
  }
});

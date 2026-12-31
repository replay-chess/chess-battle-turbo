// Visual baselines of the P8 screens (phase-08 plan §12.3 "Visual baselines", testing X10). @p8 @visual
//
// The public Learn pages (/legends, /legends/paul-morphy, /legends/positions, /openings, /openings/italian-game,
// /learn/legends) over the real catalogue, the S3 Kasparov–Topalov result card with the `found` teaser, and the P8b
// lesson states (narrating, guess), on desktop-1440 and iPhone at 100 %, light and dark. Reduced motion (the devices
// config), a fixed browser clock, `[data-vr-mask]` masked (avatars, relative dates), maxDiffPixelRatio 0.002 (the
// config). V3LessonComplete (S8) is not baselined here: the page exists only for a member's finished run (its layout
// is checked by learn.one-viewport.spec.ts's real-route test, its content by lesson.spec.ts).
//
// Made and compared only in the official Playwright image (fonts and rasterisation must match), as P5's baselines:
//   docker run --rm --add-host=host.docker.internal:host-gateway -v "$PWD":"$PWD" -w "$PWD/apps/web" \
//     -e DEVICES_BASE_URL=http://localhost:3100 mcr.microsoft.com/playwright:v1.58.2-noble \
//     bash -c 'node e2e/devices/loopback-proxy.mjs 3100 host.docker.internal:3100 & \
//       npx playwright test -c playwright.devices.config.ts layout/learn.visual.spec.ts --update-snapshots'
// Baselines change only through the `update-snapshots` label (.github/workflows/update-snapshots.yml).
import { setTheme } from "../a11y";
import { expect, test, waitForStable } from "../helpers";

const OFFICIAL_IMAGE = process.env.PLAYWRIGHT_BROWSERS_PATH === "/ms-playwright";
const RUN = OFFICIAL_IMAGE || process.env.VISUAL === "1";
const FIXED_NOW = new Date("2026-11-05T12:00:00Z");
const THEME_STORAGE_KEY = "chess-battle-theme";
const PROJECTS = new Set(["desktop-1440@100", "iphone@100"]);

type Shot = { id: string; path: string; ready: string };

const SHOTS: Shot[] = [
  { id: "legends", path: "/legends", ready: '[data-testid="legends-grid"]' },
  { id: "legend-morphy", path: "/legends/paul-morphy", ready: '[data-testid="legend-positions"]' },
  { id: "positions", path: "/legends/positions", ready: '[data-testid="positions-list"]' },
  { id: "openings", path: "/openings", ready: '[data-testid="openings-page"]' },
  { id: "opening-italian", path: "/openings/italian-game", ready: '[data-testid="opening-title"]' },
  { id: "guide-legends", path: "/learn/legends", ready: '[data-testid="guide-steps"]' },
  { id: "kt-result-found", path: "/dev/ui/learn/game?state=over_checkmate_win&reveal=found", ready: '[data-testid="legend-teaser"][data-teaser="found"]' },
  { id: "lesson-narrating", path: "/dev/ui/learn/lesson?state=narrating", ready: '[data-testid="lesson-player"]' },
  { id: "lesson-guess", path: "/dev/ui/learn/lesson?state=guess", ready: '[data-testid="lesson-player"][data-phase="guess"]' },
];

test.describe("P8 visual @p8 @visual", () => {
  test.skip(!RUN, "visual baselines run only in the official Playwright image (or with VISUAL=1)");
  // eslint-disable-next-line no-empty-pattern -- Playwright needs a destructuring pattern here
  test.beforeEach(({}, testInfo) => {
    test.skip(!PROJECTS.has(testInfo.project.name), "the plan's visual projects only (desktop-1440, iPhone)");
  });

  for (const shot of SHOTS) {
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
        await expect(page.locator(shot.ready).first()).toBeVisible({ timeout: 60_000 });
        await waitForStable(page);
        await setTheme(page, theme);
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        await expect(page).toHaveScreenshot(`${shot.id}-${theme}.png`, { mask: [page.locator("[data-vr-mask]")] });
      });
    }
  }
});

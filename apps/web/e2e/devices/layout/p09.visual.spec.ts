// Visual baselines of the P9 play screens (phase-09 plan §12.6, testing X10). @p9 @visual
//
// V3PlayHub on each of its 4 tabs, V3Queue searching and widened, V3MatchFound countdown, V3ChallengeShare waiting,
// V3ChallengeAccept default and V3PositionShare default: 10 screens on desktop-1440@100 and iphone@100, light and dark
// = 40 images (the plan's sum reads 9 states and 36 images for these same 10 screens) under e2e/__screenshots__/<project>/layout/p09.visual.spec.ts/. Reduced motion (the devices config), a
// fixed browser clock, `[data-vr-mask]` masked, plus the two running timers (the queue's elapsed time and the match
// countdown); maxDiffPixelRatio 0.002 (the config). The plan names no folder; the devices config matches layout/** on
// the layout projects, so the file sits beside the P3/P4/P5 visual specs.
//
// Made and compared only in the official Playwright image (fonts and rasterisation must match). Locally (stage A):
// the P9 devices job builds and serves the app on :3900, then runs this file in the image through the loopback proxy
// (build/phase9/bin/devices.sh p9-visual; P9_VISUAL_UPDATE=1 writes the baselines). By hand, from the repo root:
//   docker run --rm --add-host=host.docker.internal:host-gateway -v "$PWD":"$PWD" -w "$PWD/apps/web" \
//     -e DEVICES_BASE_URL=http://localhost:3100 mcr.microsoft.com/playwright:v1.58.2-noble \
//     bash -c 'node e2e/devices/loopback-proxy.mjs 3100 host.docker.internal:3100 & \
//       npx playwright test -c playwright.devices.config.ts layout/p09.visual.spec.ts --update-snapshots'
// Baselines change only through the `update-snapshots` label (.github/workflows/update-snapshots.yml).
import { setTheme } from "../a11y";
import { expect, test, waitForStable } from "../helpers";

const OFFICIAL_IMAGE = process.env.PLAYWRIGHT_BROWSERS_PATH === "/ms-playwright";
const RUN = OFFICIAL_IMAGE || process.env.VISUAL === "1";
const FIXED_NOW = new Date("2026-11-18T12:00:00Z");
const THEME_STORAGE_KEY = "chess-battle-theme";
const PROJECTS = new Set(["desktop-1440@100", "iphone@100"]);
/** Masked besides `[data-vr-mask]`: the seconds that tick while the screenshot is compared. */
const TICKING = '[data-vr-mask], [data-testid="queue-elapsed"], [data-testid="match-count"]';

type Shot = { id: string; path: string; ready: string };

const P9_SHOTS: Shot[] = [
  ...(["legend", "bot", "friend", "online"] as const).map((tab) => ({
    id: `hub-${tab}`,
    path: `/dev/ui/play/hub?tab=${tab}&state=default`,
    ready: `[data-testid="play-hub"][data-tab="${tab}"][data-ready]`,
  })),
  { id: "queue-searching", path: "/dev/ui/play/queue?state=searching", ready: '[data-testid="queue-screen"][data-state="searching"]' },
  { id: "queue-widened", path: "/dev/ui/play/queue?state=widened", ready: '[data-testid="queue-screen"][data-state="widened"]' },
  { id: "match-countdown", path: "/dev/ui/play/match?state=countdown", ready: '[data-testid="match-found"]' },
  { id: "challenge-waiting", path: "/dev/ui/play/challenge?state=waiting", ready: '[data-rc-challenge][data-state="waiting"]' },
  { id: "accept-default", path: "/dev/ui/play/accept?state=default&guest=0", ready: '[data-rc-challenge][data-state="default"]' },
  { id: "share-default", path: "/dev/ui/play/share?state=default&variant=member", ready: '[data-testid="shared-position"]' },
];

test.describe("P9 visual @p9 @visual", () => {
  test.skip(!RUN, "visual baselines run only in the official Playwright image (or with VISUAL=1)");
  // eslint-disable-next-line no-empty-pattern -- Playwright needs a destructuring pattern here
  test.beforeEach(({}, testInfo) => {
    test.skip(!PROJECTS.has(testInfo.project.name), "the plan's visual projects only (desktop-1440@100, iphone@100)");
  });

  for (const shot of P9_SHOTS) {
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
        await expect(page).toHaveScreenshot(`${shot.id}-${theme}.png`, { mask: [page.locator(TICKING)] });
      });
    }
  }
});

// Visual baselines of the coach (phase-07 plan §12.5 "Visual baselines", TST X10). @p7 @visual
//
// The seven board states (suggested, explain, typing, streaming, error, ratelimit, paywall) of /dev/ui/coach on the
// G-01 fixtures at desktop-1440@100 and iphone@100, light and dark; `paywall` (the RenewSheet) on ipad-portrait@100 and
// `error` (the engine-line fallback) on android@100. Reduced motion (the devices config) and a fixed browser clock.
// Made and compared only in the official Playwright image (see ../ui/visual.spec.ts for the reasons), e.g. from the
// repo root with a devices server on the host:
//   docker run --rm --add-host=host.docker.internal:host-gateway -v "$PWD":"$PWD" -w "$PWD/apps/web" \
//     -e DEVICES_BASE_URL=http://host.docker.internal:3100 mcr.microsoft.com/playwright:v1.58.2-noble \
//     npx playwright test -c playwright.devices.config.ts coach/coach.visual.spec.ts --update-snapshots
import { setTheme } from "../a11y";
import { familyOf } from "../game/families";
import { expect, test, waitForStable } from "../helpers";
import { coachDemoTags, type CoachBoardState } from "../../fixtures/coach";

const OFFICIAL_IMAGE = process.env.PLAYWRIGHT_BROWSERS_PATH === "/ms-playwright";
const RUN = OFFICIAL_IMAGE || process.env.VISUAL === "1";
const FIXED_NOW = new Date("2026-11-05T12:00:00Z");
const THEME_STORAGE_KEY = "chess-battle-theme";
/**
 * The demo stream's pacing (THINK_MS, SENTENCE_MS of app/dev/ui/coach/demo-script.ts; that module loads the G-01 JSON
 * fixtures, which the Playwright loader cannot import, so the two numbers are repeated here).
 */
const THINK_MS = 700;
const SENTENCE_MS = 650;

const BOARD_STATES: readonly CoachBoardState[] = ["suggested", "explain", "typing", "streaming", "error", "ratelimit", "paywall"];

const SHOTS: { project: string; family: "desktop" | "iphone" | "ipad-portrait" | "android"; state: CoachBoardState; themes: readonly ("light" | "dark")[] }[] = [
  ...BOARD_STATES.map((state) => ({ project: "desktop-1440@100", family: "desktop" as const, state, themes: ["light", "dark"] as const })),
  ...BOARD_STATES.map((state) => ({ project: "iphone@100", family: "iphone" as const, state, themes: ["light", "dark"] as const })),
  { project: "ipad-portrait@100", family: "ipad-portrait", state: "paywall", themes: ["light"] },
  { project: "android@100", family: "android", state: "error", themes: ["light"] },
];

const DEVICE = { desktop: "desktop-1440", iphone: "iphone", "ipad-portrait": "ipad-portrait", android: "android" } as const;

test.describe("coach visual @p7 @visual", () => {
  test.skip(!RUN, "visual baselines run only in the official Playwright image (or with VISUAL=1)");

  for (const shot of SHOTS) {
    for (const theme of shot.themes) {
      test(`${shot.family} coach ${shot.state} ${theme}`, { tag: coachDemoTags(DEVICE[shot.family], shot.state) }, async ({ page }, testInfo) => {
        test.skip(testInfo.project.name !== shot.project || familyOf(testInfo) !== shot.family, `${shot.project} baseline`);
        test.setTimeout(90_000);
        await page.clock.install({ time: FIXED_NOW });
        // `streaming` is a scripted stream: the clock stands still from the start and moves exactly to the middle of the
        // first sentence (THINK_MS + one SENTENCE_MS of app/dev/ui/coach/demo-script.ts), so every run draws the same frame.
        if (shot.state === "streaming") await page.clock.pauseAt(new Date(FIXED_NOW.getTime() + 1_000));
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
        const res = await page.goto(`/dev/ui/coach?state=${shot.state}`);
        expect(res?.status()).toBe(200);
        if (shot.state === "streaming") {
          // The clock stands still, so no animation frame runs on its own: run it to the middle of the first sentence (the
          // theme came from storage before the first paint, see the init script above).
          await page.clock.runFor(THINK_MS + SENTENCE_MS + 50);
          await expect(page.getByTestId("coach-root")).toHaveAttribute("data-board-state", "streaming", { timeout: 30_000 });
          await page.evaluate(() => document.fonts.ready);
          await page.clock.runFor(100);
        } else {
          await expect(page.getByTestId("coach-root")).toHaveAttribute("data-board-state", shot.state, { timeout: 60_000 });
          await waitForStable(page);
          await setTheme(page, theme);
          // The countdown and any timer stop where they are, so two shots in a row match.
          await page.clock.pauseAt(new Date((await page.evaluate(() => Date.now())) + 1_000));
        }
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        await expect(page).toHaveScreenshot(`${shot.family}-coach-${shot.state}-${theme}.png`, { mask: [page.locator("[data-vr-mask]")] });
      });
    }
  }
});

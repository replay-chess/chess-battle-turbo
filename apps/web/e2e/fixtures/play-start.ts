// Starting a game from /play, for the specs of earlier phases that only need "a bot game" (P1 data layer, P2 bot and
// game-document specs, P5 train T12, the P0 smoke specs). /play is the legacy page while `play-hub-v3` is off and the
// Play hub (phase-09 plan §4.1) while it is on (ci.yml's P9 step, bin/e2e.sh with P9_FLAGS_ON): the same spec must
// start its game on both (verify-1 plan M3 / tests F4: 15 specs waited for the legacy `start-game-button` with the
// flag on). Each control creates the game with POST /api/games and the page navigates to /game/<ref>.
//
//   legacy  /play: "Play the Machine" is the default mode; `start-game-button` creates the game.
//   hub     /play?tab=bot: the Bot tab; the CTA (`hub-cta`, "Play") creates the game once the hub hydrated.
import type { Locator, Page } from "@playwright/test";

/** The bot tab of the hub; the legacy page ignores `tab=bot` (its default mode is the bot). */
export const PLAY_BOT_PATH = "/play?tab=bot";

/** The control that starts a bot game on whichever /play is served (the hub's only once it has hydrated). */
export function botStartControl(page: Page): Locator {
  return page.locator('[data-testid="start-game-button"], [data-testid="play-hub"][data-ready][data-tab="bot"] [data-testid="hub-cta"]').first();
}

/** The primary start control of /play on any tab: the legacy Start, or the hydrated hub's CTA. */
export function playStartControl(page: Page): Locator {
  return page.locator('[data-testid="start-game-button"], [data-testid="play-hub"][data-ready] [data-testid="hub-cta"]').first();
}

/** True when /play is the hub (play-hub-v3 on for this member). Call after playLandmark() is visible. */
export async function playIsHub(page: Page): Promise<boolean> {
  return (await page.locator('[data-testid="play-hub"][data-ready]').count()) > 0;
}

/** The landmark of whichever /play is served: the legacy Start button or the hydrated hub. */
export function playLandmark(page: Page): Locator {
  return page.locator('[data-testid="start-game-button"], [data-testid="play-hub"][data-ready]').first();
}

/** Opens the bot start of /play (no click). */
export async function openBotStart(page: Page, opts: { timeout?: number } = {}): Promise<Locator> {
  await page.goto(PLAY_BOT_PATH, { timeout: opts.timeout ?? 180_000 });
  const start = botStartControl(page);
  await start.waitFor({ state: "visible", timeout: opts.timeout ?? 180_000 });
  return start;
}

/** Opens /play and clicks the bot start control once (the caller waits for /game/<ref>). */
export async function clickBotStart(page: Page, opts: { timeout?: number } = {}): Promise<void> {
  const start = await openBotStart(page, opts);
  await start.click();
}

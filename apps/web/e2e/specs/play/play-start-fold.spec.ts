// /play on short laptop and tablet windows (staging passes 2026-12-03: bc28075a m1, 8-9-11 m14). Member A, the real
// route, whichever /play the server serves: the legacy page while `play-hub-v3` is off, the Play hub while it is on.
//
//   start in view   at 1280×543, 1440×682 and 1024×591 the start control (legacy "Start Game", or the hub's CTA) is
//                   inside the viewport without scrolling, also after the legacy time-control list is opened (it grew
//                   the options column, and the board beside it re-centred ~75 px lower).
//   tab row fixed   (hub only) the tab row keeps its y on all four tabs: the card was centred beside the board, so a
//                   tab of another height moved the title and the tabs (Online y 192, Legend 108 …), and a second
//                   click on the next tab missed.
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "../../fixtures";
import { playIsHub, playLandmark, playStartControl } from "../../fixtures/play-start";

const SIZES = [
  { width: 1280, height: 543 },
  { width: 1440, height: 682 },
  { width: 1024, height: 591 },
] as const;

async function inViewport(page: Page, el: Locator): Promise<boolean> {
  const b = await el.boundingBox();
  const vp = page.viewportSize()!;
  return !!b && b.y >= 0 && b.x >= 0 && b.y + b.height <= vp.height + 1 && b.x + b.width <= vp.width + 1;
}

async function openPlay(page: Page): Promise<void> {
  await page.goto("/play", { timeout: 180_000 });
  await expect(playLandmark(page)).toBeVisible({ timeout: 120_000 });
  // The legacy page animates its controls in (framer-motion, up to 1 s); the hub hydrates. Let either settle.
  await page.waitForTimeout(1_500);
}

test.describe("play start control and tab row on short windows", () => {
  for (const size of SIZES) {
    test(`${size.width}×${size.height}: the start control is in view`, async ({ authedPage: page }) => {
      await page.setViewportSize(size);
      await openPlay(page);
      const start = playStartControl(page);
      await expect(start).toBeVisible();
      expect(await inViewport(page, start), "start control inside the viewport without scrolling").toBe(true);

      if (await playIsHub(page)) {
        const tabs = ["legend", "bot", "friend", "online"];
        const ys: number[] = [];
        for (const t of tabs) {
          await page.getByTestId(`hub-tab-${t}`).click();
          await expect(page.locator(`[data-testid="play-hub"][data-tab="${t}"]`)).toHaveCount(1);
          ys.push(Math.round((await page.getByRole("tablist").first().boundingBox())!.y));
          expect(await inViewport(page, playStartControl(page)), `${t}: start control in view`).toBe(true);
        }
        expect(new Set(ys).size, `the tab row keeps its y on every tab (${ys.join(", ")})`).toBe(1);
      } else {
        // The legacy time-control list: opening it must not push the start control out or move the board.
        const board = page.locator('[data-testid="chess-board"]').first();
        // The selector's header button names the selected control's group ("5 | 5 Blitz"). On a short window it can
        // sit under the sticky Start bar: scroll it to the middle first, as a member would, so the measurement below
        // compares the board before and after opening the list only (Playwright's click would otherwise scroll the
        // page itself, and the sticky board column would follow that scroll).
        const toggle = page.getByRole("button", { name: /bullet|blitz|rapid|classical/i }).first();
        await toggle.evaluate((el) => el.scrollIntoView({ block: "center" }));
        await page.waitForTimeout(300);
        const before = (await board.boundingBox())?.y ?? null;
        await toggle.click();
        await page.waitForTimeout(500);
        expect(await inViewport(page, playStartControl(page)), "start control still in view with the list open").toBe(true);
        if (before !== null && (await board.isVisible())) {
          const after = (await board.boundingBox())!.y;
          expect(Math.abs(after - before), "the board does not move when the list opens").toBeLessThan(2);
        }
      }
    });
  }
});

// Layout findings of the 2026-12-04 round-2 staging passes (build 22612b27) on the demo routes:
//   queue board   /play/online's board (searching, match found) is the board of the game screen it turns into, within a
//                 few px, at the eight sizes QA measured plus two short ones (275–296 px on 360–390 px phones against 358–388 in the game; 553 px at 820×1180
//                 with ~527 px empty under it; 492 px at 1180×820). The board is fully inside the viewport and not
//                 covered, the queue's action (Cancel Search) is on screen, the page never scrolls (the route skeleton,
//                 loading.tsx, is the same [data-rc-queue] stage, so it takes the same edge)
//   More          the phone game page has ONE "More" control in the accessibility tree (a hidden 0×0 twin with the same
//                 name used to answer accessibility-tree clicks while the visible one stayed shut)
//   top bar       phones: a long legend game title (the Opera Game's) is whole at 360; the avatar button is
//                 44 × 44 px itself (not only its tap area)
//   More below    the result card's "More below" cue is a real button on phones (named, focusable) and scrolls the card
// Each test runs on one project (the others skip).
import type { Page } from "@playwright/test";
import { expect, gotoStable, test } from "./fixtures";

const DESKTOP = "desktop-1440@100";
const PHONE = "iphone@100";
const TABLET = "ipad-portrait@100";

type Size = { width: number; height: number };

/** The board of a screen: the queue's static board or the game board. */
async function boardBox(page: Page): Promise<{ x: number; y: number; width: number; height: number }> {
  const board = page.locator('[data-rc-board-slot]').filter({ visible: true }).first();
  await expect(board).toBeVisible();
  return (await board.boundingBox())!;
}

/** Corners and centre of the board answer with the board itself (nothing lies on top of it). */
async function boardUncovered(page: Page): Promise<boolean> {
  return page.locator("[data-rc-board-slot]").first().evaluate((el) => {
    const r = el.getBoundingClientRect();
    const pts = [
      [r.left + 4, r.top + 4],
      [r.right - 4, r.top + 4],
      [r.left + 4, r.bottom - 4],
      [r.right - 4, r.bottom - 4],
      [r.left + r.width / 2, r.top + r.height / 2],
    ];
    return pts.every(([x, y]) => {
      const hit = document.elementFromPoint(x!, y!);
      return !!hit && el.contains(hit);
    });
  });
}

async function pageScrolls(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const se = document.scrollingElement!;
    const main = document.querySelector("[data-rc-main]");
    return se.scrollHeight > innerHeight + 1 || se.scrollWidth > innerWidth + 1 || (!!main && main.scrollHeight > main.clientHeight + 1);
  });
}

const QUEUE_SIZES: { project: string; size: Size }[] = [
  { project: PHONE, size: { width: 360, height: 800 } },
  { project: PHONE, size: { width: 390, height: 844 } },
  { project: PHONE, size: { width: 430, height: 932 } },
  { project: TABLET, size: { width: 768, height: 1024 } },
  { project: TABLET, size: { width: 820, height: 1180 } },
  { project: TABLET, size: { width: 1024, height: 768 } },
  { project: TABLET, size: { width: 1180, height: 820 } },
  { project: DESKTOP, size: { width: 1440, height: 900 } },
  // the cropping hunt: iPhone Safari with its toolbar (a short portrait stage) and a phone in landscape (side mode)
  { project: PHONE, size: { width: 393, height: 659 } },
  { project: PHONE, size: { width: 844, height: 390 } },
];

for (const { project, size } of QUEUE_SIZES) {
  test(`queue board at ${size.width}×${size.height} is the game board, whole and on one screen`, async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== project, `runs on ${project}`);
    await page.setViewportSize(size);
    // the game screen the queue turns into (the demo game in play: its control bar and move strip on phones)
    await gotoStable(page, "/dev/ui/game?state=your_move");
    const game = await boardBox(page);
    for (const state of ["searching", "timeout", "error"] as const) {
      await gotoStable(page, `/dev/ui/play/queue?state=${state}`);
      const queue = await boardBox(page);
      const what = `${size.width}×${size.height} ${state}`;
      if (state === "searching") {
        // the search turns into the game: the same board, at the same place
        expect(Math.abs(queue.width - game.width), `${what}: queue board ${queue.width} vs game board ${game.width}`).toBeLessThanOrEqual(4);
        expect(Math.abs(queue.y - game.y), `${what}: queue board top ${queue.y} vs game ${game.y}`).toBeLessThanOrEqual(4);
      } else {
        // a search that ended (no opponent, an error): on stacked layouts the board may give way to the card's actions
        expect(queue.width, `${what}: board ${queue.width} ≤ the game's ${game.width}, never under its 222 px floor`).toBeLessThanOrEqual(game.width + 4);
        expect(queue.width, `${what}: board floor`).toBeGreaterThanOrEqual(Math.min(game.width, 222) - 1);
      }
      expect(queue.x >= -0.5 && queue.y >= -0.5 && queue.x + queue.width <= size.width + 0.5 && queue.y + queue.height <= size.height + 0.5, `${what}: board inside the viewport`).toBe(true);
      expect(await boardUncovered(page), `${what}: nothing covers the board`).toBe(true);
      expect(await pageScrolls(page), `${what}: the page does not scroll`).toBe(false);
      const action = page.locator('[data-testid="queue-cancel"], [data-testid="queue-retry"], [data-testid="queue-play-bot"]').filter({ visible: true }).first();
      await expect(action, `${what}: the queue's action is shown`).toBeInViewport({ ratio: 1 });
    }
    // match found: the same board, and Go to Board on screen (the card has the room the game's strip and bar have)
    await gotoStable(page, "/dev/ui/play/match?state=countdown");
    const match = await boardBox(page);
    expect(Math.abs(match.width - game.width), `${size.width}×${size.height} match found: board ${match.width} vs game ${game.width}`).toBeLessThanOrEqual(4);
    expect(await boardUncovered(page), "match found: nothing covers the board").toBe(true);
    expect(await pageScrolls(page), "match found: the page does not scroll").toBe(false);
    await expect(page.getByTestId("match-go").filter({ visible: true }).first(), "match found: Go to Board is shown").toBeInViewport({ ratio: 1 });
  });
}

test.describe("phones", () => {
  // eslint-disable-next-line no-empty-pattern -- Playwright needs a destructuring pattern here
  test.beforeEach(({}, testInfo) => test.skip(testInfo.project.name !== PHONE, `runs on ${PHONE}`));

  test("390×844 game: one More control in the accessibility tree, and it opens the menu", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await gotoStable(page, "/dev/ui/game?state=your_move");
    const more = page.getByRole("button", { name: /^more\b/i });
    await expect(more).toHaveCount(1);
    // one ⋯ control in the document once hydrated (the side row's twin was a 0×0 node with the same name)
    await expect(page.locator('[data-testid="game-menu-button"], [data-testid="game-menu-button-bar"]')).toHaveCount(1);
    const box = (await more.boundingBox())!;
    expect(box.width * box.height, "the More control has a box").toBeGreaterThan(0);
    await more.click();
    await expect(page.getByRole("menu")).toBeVisible();
    // every named control of the game screen: none is a zero-size twin of a visible one
    const twins = await page.evaluate(() => {
      const named = [...document.querySelectorAll("[data-rc-stage] button, [data-rc-stage] a[href], [data-rc-stage] [role=button]")].filter((el) => {
        // Rendered controls only: a node under a display:none ancestor has no box and is out of the accessibility tree
        // (the side move list on phones, say); a rendered 0×0 node is not, and that is the twin this looks for.
        const cs = getComputedStyle(el);
        return el.getClientRects().length > 0 && cs.visibility !== "hidden" && !el.closest("[aria-hidden=true], [inert], [hidden]");
      });
      const name = (el: Element) => (el.getAttribute("aria-label") || el.textContent || "").trim();
      const zero = named.filter((el) => {
        const r = el.getBoundingClientRect();
        return r.width * r.height === 0;
      });
      return zero.map(name).filter((n) => n && named.some((o) => !zero.includes(o) && name(o) === n));
    });
    expect(twins, "zero-size controls named like a visible one").toEqual([]);
  });

  test("360×800 legend game: the title is whole; the avatar button is 44 × 44 px", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    // the Opera Game's long name ("Morphy vs Duke Karl of Brunswick and Count Isouard": 397 px on one line)
    await gotoStable(page, "/dev/ui/learn/game?state=your_move&slug=opera-game");
    const title = page.getByTestId("legend-topbar-title").locator("> span").first();
    await expect(title).toBeVisible();
    const cut = await title.evaluate((el) => el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1);
    expect(cut, `"${await title.textContent()}" whole`).toBe(false);
    const avatar = (await page.getByTestId("shell-account-avatar").boundingBox())!;
    expect(avatar.width, "avatar button width").toBeGreaterThanOrEqual(43.5);
    expect(avatar.height, "avatar button height").toBeGreaterThanOrEqual(43.5);
  });

  test("390×844 legend result card: More below is a named button and scrolls the card", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await gotoStable(page, "/dev/ui/learn/game?state=over_resign_loss");
    const cue = page.getByRole("button", { name: /more below/i });
    await expect(cue).toBeVisible();
    const hit = await cue.evaluate((el) => {
      const r = el.getBoundingClientRect();
      const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return !!at && el.contains(at);
    });
    expect(hit, "the cue answers a tap at its centre").toBe(true);
    const scroller = page.locator("[data-rc-aside]").first();
    const before = await scroller.evaluate((el) => el.scrollTop);
    await cue.click();
    await expect.poll(() => scroller.evaluate((el) => el.scrollTop)).toBeGreaterThan(before + 20);
  });
});

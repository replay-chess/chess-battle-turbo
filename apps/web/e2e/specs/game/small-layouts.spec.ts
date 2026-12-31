// Small layouts (fix-r8 A9; staging pass 59201199):
//   - 360 × 740, a legend game opened from the legend's page: "Morphy" showed twice in the top bar (back link and title);
//   - 600 × 440, a bot game: "vs Engine 1200 · unrated" showed twice (the shell's top bar and the side panel's head);
//   - 600 × 440, the result after a reload: the player name was cut ("TestPool24 …" in 89 px of a 248 px bar: the bar's
//     avatar was meant to go on a bar this narrow, but a Tailwind utility kept it);
//   - 360 × 740, the command palette: a game row's hint took the row and the title (the opponent) shrank to "v…".
// Data: the leased `learn-fresh` persona (legend and bot games through the real routes) and member A (its seeded games,
// found by the palette's search).
import { expect, type Page } from "@playwright/test";
import { refreshSessionClaims, signIn, test } from "../../fixtures/auth";
import { ChessBoardHelper } from "../../fixtures/chess-board";
import { leasePersona } from "../../fixtures/lease";
import { PLAY_BOT_PATH, botStartControl } from "../../fixtures/play-start";
import { poolEmail, poolSlot } from "../../fixtures/users";

test.describe.configure({ mode: "serial" });

/** Visible text nodes matching `re` (painted: not hidden by display / visibility anywhere up the tree). */
async function visibleMatches(page: Page, re: RegExp, maxTop = Infinity): Promise<string[]> {
  return page.evaluate(
    ({ src, flags, maxTop }) => {
      const r = new RegExp(src, flags);
      const out: string[] = [];
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let n = walker.nextNode(); n; n = walker.nextNode()) {
        const el = n.parentElement;
        const t = n.textContent?.trim() ?? "";
        if (!el || !r.test(t)) continue;
        const box = el.getBoundingClientRect();
        if (box.width < 1 || box.height < 1 || box.top > maxTop || box.bottom < 0) continue;
        let shown = true;
        for (let p: Element | null = el; p; p = p.parentElement) {
          const st = getComputedStyle(p);
          if (st.display === "none" || st.visibility === "hidden") shown = false;
        }
        if (shown) out.push(t);
      }
      return out;
    },
    { src: re.source, flags: re.flags, maxTop },
  );
}

test("legend top bar at 360, bot game head and result names at 600 × 440", { tag: ["@p8", "@local-only"] }, async ({ page }, testInfo) => {
  test.setTimeout(300_000);
  await signIn(page, poolEmail(poolSlot(testInfo.parallelIndex, 0)), "");
  await leasePersona("learn-fresh", testInfo);
  await refreshSessionClaims(page);

  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/play/legend/opera-game?entry=legend");
  await page.waitForURL(/\/game\/[^/?]+$/, { timeout: 120_000, waitUntil: "commit" });
  await page.getByTestId("study-ready").click({ timeout: 60_000 });
  await expect(page.getByTestId("legend-topbar-name")).toBeVisible();
  // The top bar (its 56 px): the legend named once, by the back link.
  expect(await visibleMatches(page, /Morphy/, 56), "the legend's name in the top bar").toHaveLength(1);

  await page.setViewportSize({ width: 600, height: 440 });
  await page.goto(PLAY_BOT_PATH);
  await botStartControl(page).click({ timeout: 90_000 });
  await page.waitForURL(/\/game\/[^/?]+$/, { timeout: 60_000, waitUntil: "commit" });
  await expect(page.getByTestId("game-topbar-title")).toBeVisible({ timeout: 60_000 });
  expect(await visibleMatches(page, /vs Engine \d+ · unrated/i), "the game's line once").toHaveLength(1);

  const board = new ChessBoardHelper(page);
  await board.resign();
  await expect(board.gameResult().first()).toBeAttached({ timeout: 30_000 });
  await page.reload();
  await expect(page.getByTestId("player-bar-bottom")).toBeVisible({ timeout: 60_000 });
  // Every bar leaves its name room for a 14-character name ("TestPool24 E2E"), and no name is cut.
  const bars = await page.evaluate(() =>
    [...document.querySelectorAll(".g-pchip")].map((b) => {
      const nm = b.querySelector(".g-nm__name") as HTMLElement;
      const c = document.createElement("canvas").getContext("2d")!;
      c.font = getComputedStyle(nm).font;
      const rating = b.querySelector(".g-nm__rating") as HTMLElement | null;
      return { pos: b.getAttribute("data-pos"), room: nm.parentElement!.clientWidth - (rating?.offsetWidth ?? 0), need: Math.ceil(c.measureText("TestPool24 E2E").width), cut: nm.scrollWidth > nm.clientWidth + 1 };
    }),
  );
  for (const b of bars) {
    expect(b.cut, `${b.pos}: name cut`).toBe(false);
    expect(b.room, `${b.pos}: room for a 14-character name`).toBeGreaterThanOrEqual(b.need);
  }
});

test("the palette's game rows keep the opponent at 360", { tag: ["@p1", "@local-only"] }, async ({ authedPage: page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/home");
  // The palette's own shortcut, as shell-palette-search.spec.ts opens it (until the shell's key handler is live).
  const palette = page.getByTestId("command-palette");
  await expect(page.getByTestId("app-shell")).toBeVisible({ timeout: 30_000 });
  await expect(async () => {
    if (!(await palette.isVisible())) await page.keyboard.press("ControlOrMeta+K");
    await expect(palette).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000, intervals: [500, 1_000, 2_000] });
  await page.keyboard.type("vs", { delay: 50 });
  const rows = page.locator('[data-testid^="palette-item-game-"]');
  await expect(rows.first()).toBeVisible({ timeout: 30_000 });
  const titles = await rows.evaluateAll((els) =>
    els.map((e) => {
      const t = e.querySelector("[data-palette-title]") as HTMLElement;
      const h = e.querySelector("[data-palette-hint]") as HTMLElement | null;
      return { text: t.textContent ?? "", width: t.clientWidth, cut: t.scrollWidth > t.clientWidth + 1, hint: h?.textContent ?? "", hintCut: !!h && h.scrollWidth > h.clientWidth + 1 };
    }),
  );
  expect(titles.length).toBeGreaterThan(0);
  for (const t of titles) {
    // "vs Topalov, Wijk aan Zee 1999 (1800)": the opponent is readable (the row's own line, not a squeezed corner).
    expect(t.width, `${t.text}: the title's room`).toBeGreaterThanOrEqual(200);
    expect(t.text).toMatch(/^vs /);
    // fix-r9 item 8: the detail line is whole (result, day, time and the move count), never cut mid-timestamp.
    expect(t.hintCut, `${t.hint}: the detail line is cut`).toBe(false);
    expect(t.hint).toMatch(/^Game · /);
  }
});

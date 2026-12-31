// Every result-card variant on real phone, tablet and short-window sizes (staging 2026-12-04, F4 / m6 / m7 and the
// 1440×683 move-list strip). The round-1 rule in short-viewports.spec.ts gave the card's region 40 % of the free height
// and only asked that each CTA be reachable after scrollIntoViewIfNeeded(): the test scrolled the card for the member,
// so a legend card whose Rematch / Restart / Next Position / All Positions / Share sat 300 px below the fold, with no
// sign that anything was there, still passed (and its demo card, without the review and coach slots, was shorter than
// the real one). Here, at each size:
//   - the result title is on screen and every result CTA is on screen WITHOUT scrolling (the CTA block is pinned to the
//     bottom of the card's scroller), never under the Back/Next control bar;
//   - when the card's scroller holds more than it shows, a "More below" cue is on screen and scrolls it;
//   - the page itself never scrolls; in side mode the move list yields before the card scrolls (fix-r5 F2, staging
//     2026-12-16: at 768 × 723 the legend card sat in a 172 px scroller over a 136 px list, "More below" over its
//     heading): a card that scrolls leaves the list no more than a sliver, and the cue never covers the title;
//   - side mode on a short stage (≤ 460 px: 600 × 440 showed only "DEFEAT") opens the Result sheet by itself, with the
//     title and every CTA on screen in it;
//   - fix-r7: one card on screen at every size (the panel's copy is hidden while its sheet is open), reloads at
//     700 × 440 and 600 × 440 included, with no player name cut there.
//
// Variants and their source:
//   bot (real)             member A: POST /api/games (bot), resigned through PLAY-4 complete, /game/<ref> loaded
//   legend practice (real) member A: /play/legend/opera-game → I'm Ready → 10.Nxb5 → resign → the comparison teaser
//   bot + review slots     /dev/ui/game-over?slot=done&bank=2 (P3 accuracy + P5 bank + coach line: the tallest card)
//   online rated           /dev/ui/game?state=over_resign_win&rated=1 (the demo seeds the "Blitz 1184 → 1192 (+8)" line)
//   friend                 /dev/ui/game?state=over_checkmate_loss (a FRIEND/ONLINE demo seat: Rematch, New Game, Share)
//   abandoned / draw       /dev/ui/game?state=over_abandoned, ?state=over_agreement
// Online/friend/abandoned/draw are demo states: member A has no rated human games and two sessions are out of scope
// for the device matrix.
import { randomUUID } from "node:crypto";
import { clerkSetup } from "@clerk/testing/playwright";
import type { Page } from "@playwright/test";
import { signIn } from "../../fixtures/auth";
import { ChessBoardHelper } from "../../fixtures/chess-board";
import { expect, gotoStable, test } from "./fixtures";

const DESKTOP = "desktop-1440@100";
const PHONE = "iphone@100";
type Size = { width: number; height: number };
const PHONE_SIZES: Size[] = [
  { width: 360, height: 800 },
  { width: 390, height: 844 },
  { width: 430, height: 932 },
  { width: 768, height: 1024 },
];
const DESKTOP_SIZES: Size[] = [
  { width: 545, height: 683 },
  { width: 1440, height: 683 },
  // fix-r5 F2: the two-column (side) layout on tablets and short windows
  { width: 600, height: 440 },
  { width: 700, height: 440 },
  { width: 768, height: 600 },
  { width: 768, height: 723 },
  { width: 900, height: 500 },
  { width: 1024, height: 500 },
];
const sizesFor = (project: string) => (project === PHONE ? PHONE_SIZES : project === DESKTOP ? DESKTOP_SIZES : []);

const DEMOS = [
  ["bot + review slots", "/dev/ui/game-over?slot=done&bank=2"],
  ["online rated", "/dev/ui/game?state=over_resign_win&freeze=1&rated=1"],
  ["friend", "/dev/ui/game?state=over_checkmate_loss&freeze=1"],
  ["abandoned", "/dev/ui/game?state=over_abandoned&freeze=1"],
  ["draw", "/dev/ui/game?state=over_agreement&freeze=1"],
  ["bot (demo)", "/dev/ui/game?state=over_resign_loss&freeze=1&mode=bot"],
  ["legend practice (demo)", "/dev/ui/learn/game?state=over_resign_loss&reveal=found"],
] as const;

type CardMetrics = {
  sheet: boolean;
  cueOverTitle: boolean;
  title: boolean;
  ctas: { label: string; onScreen: boolean; underBar: boolean }[];
  scroller: { h: number; sh: number; top: number; hidden: number } | null;
  more: boolean;
  pageScroll: boolean;
  moves: number | null;
};

/** Everything measured in one pass, nothing scrolled (in the Result sheet when it is open). */
async function measure(page: Page): Promise<CardMetrics> {
  return page.evaluate(() => {
    const sheetEl = document.querySelector('[data-testid="result-sheet"]');
    const hit = (el: Element) => {
      const r = el.getBoundingClientRect();
      const x = r.x + r.width / 2;
      const y = r.y + r.height / 2;
      if (r.width === 0 || x < 0 || y < 0 || x > innerWidth || y > innerHeight) return false;
      const h = document.elementFromPoint(x, y);
      return !!h && (h === el || el.contains(h));
    };
    const zone = sheetEl ? sheetEl.querySelector('[data-testid="zone-result-sheet"]') : document.querySelector('[data-testid="zone-result"]');
    const bar = sheetEl ? null : document.querySelector('[data-testid="game-action-bar"]');
    const barTop = bar && bar.getBoundingClientRect().height > 0 ? bar.getBoundingClientRect().top : Infinity;
    const ctas = zone
      ? [...zone.querySelectorAll(".g-cta :is(a, button)")]
          .filter((el) => (el as HTMLElement).offsetParent !== null)
          .map((el) => {
            const r = el.getBoundingClientRect();
            return {
              label: (el.getAttribute("aria-label") || el.textContent || "").trim().slice(0, 40),
              onScreen: hit(el),
              underBar: r.bottom > barTop + 1 && r.top < innerHeight,
            };
          })
      : [];
    // The card's scroller: the zone itself (side mode) or the stage aside (stack mode).
    const cands = [zone, zone?.closest("[data-rc-aside]")].filter(Boolean) as HTMLElement[];
    const sc = cands.find((el) => el.scrollHeight > el.clientHeight + 8 && /auto|scroll/.test(getComputedStyle(el).overflowY)) ?? null;
    const cue = sheetEl ? sheetEl.querySelector('[data-testid="result-more-below-sheet"]') : document.querySelector('[data-testid="result-more-below"]');
    const title = zone?.querySelector('[data-testid="game-result-title"]') ?? null;
    const overlap = (a: Element | null, b: Element | null) => {
      if (!a || !b) return false;
      const x = a.getBoundingClientRect();
      const y = b.getBoundingClientRect();
      return x.width > 0 && y.width > 0 && x.left < y.right && x.right > y.left && x.top < y.bottom && x.bottom > y.top;
    };
    const moves = document.querySelector(".g-moves");
    return {
      sheet: !!sheetEl,
      cueOverTitle: overlap(cue, title),
      title: !!title && hit(title),
      ctas,
      // how much of the CARD (not the move strip after it) is below the scroller's bottom edge
      scroller: sc && {
        h: sc.clientHeight,
        sh: sc.scrollHeight,
        top: sc.scrollTop,
        hidden: Math.round(sc === zone ? sc.scrollHeight - sc.clientHeight - sc.scrollTop : zone!.getBoundingClientRect().bottom - sc.getBoundingClientRect().bottom),
      },
      more: !!cue && hit(cue),
      pageScroll: document.scrollingElement!.scrollHeight > innerHeight + 1,
      // side mode only: in stack mode the list is hidden (its wrapper is display: none) and a strip replaces it
      moves: !sheetEl && moves && (moves as HTMLElement).offsetParent !== null ? Math.round(moves.getBoundingClientRect().height) : null,
    };
  });
}

async function expectCard(page: Page, label: string, opts: { autoSheet?: boolean } = { autoSheet: true }): Promise<void> {
  // fix-r6 (staging 6065f6db m1): a stacked tablet-wide stage under 860 px tall keeps the board and shows the card in the
  // Result sheet; opened by itself at the end, by its Result button after (a sheet closed at an earlier size).
  await page.waitForTimeout(400);
  const resultButton = page.getByTestId("result-sheet-button");
  if ((await page.getByRole("dialog").count()) === 0 && (await resultButton.isVisible().catch(() => false))) {
    await resultButton.click();
    await expect(page.getByTestId("result-sheet")).toBeVisible();
  }
  await expect(page.getByTestId("game-result-title").filter({ visible: true }).first(), `${label}: the result title`).toBeVisible();
  // fix-r5 F2: a short side-mode stage opens the Result sheet by itself (as the folded phone layout does).
  const short = await page.evaluate(() => {
    const st = document.querySelector(".rc-stage")?.getBoundingClientRect();
    return !!st && st.width > st.height && st.width >= 590 && st.height <= 460;
  });
  if (short && opts.autoSheet) await expect(page.getByTestId("result-sheet"), `${label}: the Result sheet opens by itself`).toBeVisible({ timeout: 5_000 });

  // Let a lazily loaded slot (review primary, teaser) settle before measuring.
  await page.waitForTimeout(400);
  // fix-r7 (staging run 9, 700 × 440: the card showed twice, in the panel and in the sheet over the board): one card.
  expect(await page.getByTestId("game-result-title").filter({ visible: true }).count(), `${label}: one result card on screen`).toBe(1);
  const m = await measure(page);
  expect(m.title, `${label}: the result title is on screen`).toBe(true);
  expect(m.cueOverTitle, `${label}: "More below" never covers the title`).toBe(false);
  expect(m.ctas.length, `${label}: result CTAs`).toBeGreaterThan(0);
  for (const c of m.ctas) {
    expect(c.onScreen, `${label}: "${c.label}" on screen without scrolling`).toBe(true);
    expect(c.underBar, `${label}: "${c.label}" not under the control bar`).toBe(false);
  }
  if (m.scroller && m.scroller.hidden > 8) {
    expect(m.more, `${label}: ${m.scroller.hidden} px of the card are below (${m.scroller.h} of ${m.scroller.sh} px) and it says More below`).toBe(true);
    await page.getByTestId(m.sheet ? "result-more-below-sheet" : "result-more-below").click();
    const before = m.scroller;
    await expect
      .poll(
        async () => {
          const s = (await measure(page)).scroller;
          // It scrolls by what is hidden, up to the cue's step (a 9 px remainder scrolls 9 px); the cue is a row of the
          // card (fix-r5 F2), so the card may be whole before that much scrolled: then nothing is hidden any more.
          return !s || s.hidden <= 8 || s.top >= before.top + Math.min(20, before.hidden) - 1;
        },
        { message: `${label}: More below scrolls the card` },
      )
      .toBe(true);
  }
  expect(m.pageScroll, `${label}: the page does not scroll`).toBe(false);
  // Side mode: the card first; the list yields (to a sliver) before the card has to scroll.
  if (m.moves !== null && m.scroller && m.scroller.hidden > 8) expect(m.moves, `${label}: the list yields before the card scrolls`).toBeLessThanOrEqual(24);
}

for (const [name, path] of DEMOS) {
  test(`result card · ${name}: reachable at every size @p2`, async ({ page }, testInfo) => {
    const sizes = sizesFor(testInfo.project.name);
    test.skip(sizes.length === 0, `runs on ${PHONE} and ${DESKTOP}`);
    test.setTimeout(30_000 + sizes.length * 20_000);
    for (const size of sizes) {
      await page.setViewportSize(size);
      await gotoStable(page, path);
      await expectCard(page, `${name} ${size.width}×${size.height}`);
    }
  });
}

const MEMBER = "A";
async function member(page: Page): Promise<void> {
  const email = process.env[`E2E_USER_${MEMBER}_EMAIL`];
  test.skip(!email || !process.env.CLERK_SECRET_KEY, `E2E_USER_${MEMBER}_EMAIL / CLERK_SECRET_KEY not set`);
  await clerkSetup();
  await signIn(page, email!, process.env[`E2E_USER_${MEMBER}_PASSWORD`] ?? "");
}

/** The card, measured at each size on the same page (the legend card's reveal lives in the page only). */
async function eachSize(page: Page, project: string, label: string): Promise<void> {
  let shortSeen = false;
  for (const size of sizesFor(project)) {
    // a Result sheet a short size opened by itself is closed before the next size (fix-r5 F2); it opens once per game,
    // so later short sizes measure the panel's card, which must hold up on its own
    const short = size.width > size.height && size.height <= 520;
    const autoSheet = short && !shortSeen;
    if (short) shortSeen = true;
    if (await page.getByTestId("result-sheet").isVisible().catch(() => false)) {
      await page.keyboard.press("Escape");
      await expect(page.getByTestId("result-sheet")).toHaveCount(0);
    }
    await page.setViewportSize(size);
    await expectCard(page, `${label} ${size.width}×${size.height}`, { autoSheet });
    await expectBoardAndBars(page, `${label} ${size.width}×${size.height}`);
    // back to the top for the next size
    await page.evaluate(() => document.querySelectorAll("[data-rc-aside], [data-testid=zone-result]").forEach((el) => el.scrollTo(0, 0)));
  }
}

/**
 * fix-r6 (staging 6065f6db m1, m2), with the Result sheet closed: at 768 × 723 the board keeps ≥ 400 px and the names
 * are not cut to "TestPo…" (the stacked card had taken 320 px and left a 241 px board); on every size the rating in a
 * player bar is whole and clear of the WON / LOST tag (700 × 440: "27" behind LOST).
 */
async function expectBoardAndBars(page: Page, label: string): Promise<void> {
  if (await page.getByTestId("result-sheet").isVisible().catch(() => false)) {
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("result-sheet")).toHaveCount(0);
  }
  await page.waitForTimeout(300);
  const m = await page.evaluate(() => {
    const vis = (e: Element) => e.getBoundingClientRect().width > 0;
    const board = [...document.querySelectorAll("[data-rc-board-slot]")].find(vis);
    const bars = [...document.querySelectorAll(".g-pchip")].filter(vis).map((chip) => {
      const line = chip.querySelector(".g-nm__line")!.getBoundingClientRect();
      const rating = chip.querySelector("[data-testid^='player-rating-']");
      const tag = chip.querySelector(".g-tag");
      const name = chip.querySelector<HTMLElement>(".g-nm__name")!;
      const r = rating?.getBoundingClientRect() ?? null;
      const t = tag?.getBoundingClientRect() ?? null;
      return {
        text: chip.querySelector(".g-nm__line")!.textContent,
        ratingWhole: !r || (r.right <= line.right + 0.5 && r.left >= line.left - 0.5),
        ratingClearOfTag: !r || !t || r.right <= t.left + 0.5,
        nameCut: name.scrollWidth > name.clientWidth + 1,
      };
    });
    return { board: board ? Math.round(board.getBoundingClientRect().width) : 0, bars };
  });
  for (const b of m.bars) {
    expect(b.ratingWhole, `${label}: the rating in "${b.text}" is whole`).toBe(true);
    expect(b.ratingClearOfTag, `${label}: the rating in "${b.text}" is clear of the result tag`).toBe(true);
  }
  if (/768×723/.test(label)) {
    expect(m.board, `${label}: the board keeps at least 400 px with the result card`).toBeGreaterThanOrEqual(400);
    for (const b of m.bars) expect(b.nameCut, `${label}: "${b.text}" is not cut`).toBe(false);
  }
}

test("result card · bot (real game): reachable at every size @p2", async ({ page }, testInfo) => {
  test.skip(sizesFor(testInfo.project.name).length === 0, `runs on ${PHONE} and ${DESKTOP}`);
  test.setTimeout(180_000);
  await member(page);
  const res = await page.request.post("/api/games", {
    data: { mode: "BOT", start: { kind: "initial" }, color: "w", botElo: 400, tc: { initialSeconds: 900, incrementSeconds: 10 } },
    headers: { "Idempotency-Key": randomUUID() },
  });
  expect(res.status(), await res.text()).toBe(201);
  const ref = ((await res.json()) as { data: { game: { ref: string } } }).data.game.ref;
  if (testInfo.project.name === PHONE) await page.setViewportSize({ width: 360, height: 800 });
  await gotoStable(page, `/game/${ref}`);
  const helper = new ChessBoardHelper(page);
  if (testInfo.project.name === PHONE) {
    // m7: the top bar's game title was cut at 360 ("VS ENGINE 400 · UNRAT…")
    const title = page.getByTestId("game-topbar-title");
    await expect(title).toContainText(/engine/i);
    expect(await title.evaluate((el) => el.closest("[data-testid=shell-topbar-title]")!.scrollWidth > el.closest("[data-testid=shell-topbar-title]")!.clientWidth + 1), `"${await title.textContent()}" whole`).toBe(false);
  }
  await helper.waitForTurn("w", 30_000);
  await helper.makeMove("e2", "e4");
  await helper.waitForTurn("w", 60_000);
  await helper.resign();
  await expect(helper.gameResult()).toBeVisible({ timeout: 15_000 });
  await eachSize(page, testInfo.project.name, "bot (real)");
});

/**
 * fix-r7 (staging run 9): at 700 × 440 the finished game's card showed twice after a reload (the panel's copy behind the
 * Result sheet that a short side-mode stage opens by itself), and the player name read "TestPool2…". Reloaded at
 * 700 × 440 and 600 × 440: one card with the sheet open, one with it closed, and no name cut in the bars.
 */
async function expectOneCardAfterReload(page: Page, label: string): Promise<void> {
  for (const size of [
    { width: 700, height: 440 },
    { width: 600, height: 440 },
  ]) {
    const at = `${label} ${size.width}×${size.height} after a reload`;
    await page.setViewportSize(size);
    await page.reload();
    await expect(page.getByTestId("game-result-title").filter({ visible: true }).first(), `${at}: the result title`).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("result-sheet"), `${at}: the Result sheet opens by itself`).toBeVisible({ timeout: 5_000 });
    await page.waitForTimeout(400);
    expect(await page.getByTestId("game-result-title").filter({ visible: true }).count(), `${at}: one card with the sheet open`).toBe(1);
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("result-sheet")).toHaveCount(0);
    await page.waitForTimeout(300);
    expect(await page.getByTestId("game-result-title").filter({ visible: true }).count(), `${at}: one card with the sheet closed`).toBe(1);
    const cut = await page.evaluate(() =>
      [...document.querySelectorAll<HTMLElement>(".g-pchip .g-nm__name")]
        .filter((n) => n.getBoundingClientRect().width > 0 && n.scrollWidth > n.clientWidth + 1)
        .map((n) => n.textContent ?? ""),
    );
    expect(cut, `${at}: no player name is cut`).toEqual([]);
  }
}

test("result card · bot (real game): one card after a reload at 700 × 440 and 600 × 440 @p2", async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== DESKTOP, `runs on ${DESKTOP}`);
  test.setTimeout(180_000);
  await member(page);
  const res = await page.request.post("/api/games", {
    data: { mode: "BOT", start: { kind: "initial" }, color: "w", botElo: 400, tc: { initialSeconds: 300, incrementSeconds: 0 } },
    headers: { "Idempotency-Key": randomUUID() },
  });
  expect(res.status(), await res.text()).toBe(201);
  const ref = ((await res.json()) as { data: { game: { ref: string } } }).data.game.ref;
  await gotoStable(page, `/game/${ref}`);
  const helper = new ChessBoardHelper(page);
  await helper.waitForTurn("w", 30_000);
  await helper.makeMove("e2", "e4");
  await helper.waitForTurn("w", 60_000);
  const completed = page.waitForResponse((r) => r.request().method() === "POST" && /\/api\/games\/[^/]+\/complete$/.test(new URL(r.url()).pathname), { timeout: 60_000 });
  await helper.resign();
  await expect(helper.gameResult()).toBeVisible({ timeout: 15_000 });
  expect((await completed).status()).toBe(200);
  await expectOneCardAfterReload(page, "bot (real)");
});

test("result card · legend practice with the comparison (real game): reachable at every size @p8", async ({ page }, testInfo) => {
  test.skip(sizesFor(testInfo.project.name).length === 0, `runs on ${PHONE} and ${DESKTOP}`);
  test.setTimeout(240_000);
  await member(page);
  await page.goto("/play/legend/opera-game");
  await page.waitForURL(/\/game\/[^/?]+$/, { timeout: 60_000 });
  const helper = new ChessBoardHelper(page);
  // A game left open by an interrupted run resumes: discard it and start again from the study phase.
  const study = page.getByTestId("study-ready");
  if (!(await study.isVisible({ timeout: 30_000 }).catch(() => false))) {
    await helper.resign();
    await page.getByTestId("legend-restart-over").click();
    await expect(study).toBeVisible({ timeout: 60_000 });
  }
  await study.click();
  await helper.waitForTurn("w", 30_000);
  await helper.makeMove("c3", "b5"); // 10.Nxb5, Morphy's move
  await helper.waitForTurn("w", 60_000);
  await helper.resign();
  await expect(helper.gameResult()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("legend-teaser-head")).toContainText("You found 10.Nxb5", { timeout: 60_000 });
  await eachSize(page, testInfo.project.name, "legend (real)");
});

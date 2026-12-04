// Every result-card variant on real phone, tablet and short-window sizes (staging 2026-12-04, F4 / m6 / m7 and the
// 1440×683 move-list strip). The round-1 rule in short-viewports.spec.ts gave the card's region 40 % of the free height
// and only asked that each CTA be reachable after scrollIntoViewIfNeeded(): the test scrolled the card for the member,
// so a legend card whose Rematch / Restart / Next Position / All Positions / Share sat 300 px below the fold, with no
// sign that anything was there, still passed (and its demo card, without the review and coach slots, was shorter than
// the real one). Here, at each size:
//   - the result title is on screen and every result CTA is on screen WITHOUT scrolling (the CTA block is pinned to the
//     bottom of the card's scroller), never under the Back/Next control bar;
//   - when the card's scroller holds more than it shows, a "More below" cue is on screen and scrolls it;
//   - the page itself never scrolls; side mode (desktop) keeps a usable move list under the card (≥ 120 px).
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
  title: boolean;
  ctas: { label: string; onScreen: boolean; underBar: boolean }[];
  scroller: { h: number; sh: number; top: number; hidden: number } | null;
  more: boolean;
  pageScroll: boolean;
  moves: number | null;
};

/** Everything measured in one pass, nothing scrolled. */
async function measure(page: Page): Promise<CardMetrics> {
  return page.evaluate(() => {
    const hit = (el: Element) => {
      const r = el.getBoundingClientRect();
      const x = r.x + r.width / 2;
      const y = r.y + r.height / 2;
      if (r.width === 0 || x < 0 || y < 0 || x > innerWidth || y > innerHeight) return false;
      const h = document.elementFromPoint(x, y);
      return !!h && (h === el || el.contains(h));
    };
    const zone = document.querySelector('[data-testid="zone-result"]');
    const bar = document.querySelector('[data-testid="game-action-bar"]');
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
    const cue = document.querySelector('[data-testid="result-more-below"]');
    const title = document.querySelector('[data-testid="game-result-title"]');
    const moves = document.querySelector(".g-moves");
    return {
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
      moves: moves && (moves as HTMLElement).offsetParent !== null ? Math.round(moves.getBoundingClientRect().height) : null,
    };
  });
}

async function expectCard(page: Page, label: string): Promise<void> {
  await expect(page.getByTestId("game-result-title").first()).toBeVisible();
  // Let a lazily loaded slot (review primary, teaser) settle before measuring.
  await page.waitForTimeout(400);
  const m = await measure(page);
  expect(m.title, `${label}: the result title is on screen`).toBe(true);
  expect(m.ctas.length, `${label}: result CTAs`).toBeGreaterThan(0);
  for (const c of m.ctas) {
    expect(c.onScreen, `${label}: "${c.label}" on screen without scrolling`).toBe(true);
    expect(c.underBar, `${label}: "${c.label}" not under the control bar`).toBe(false);
  }
  if (m.scroller && m.scroller.hidden > 8) {
    expect(m.more, `${label}: ${m.scroller.hidden} px of the card are below (${m.scroller.h} of ${m.scroller.sh} px) and it says More below`).toBe(true);
    await page.getByTestId("result-more-below").click();
    await expect
      .poll(async () => (await measure(page)).scroller?.top ?? 0, { message: `${label}: More below scrolls the card` })
      // It scrolls by what is hidden, up to the cue's step (a 9 px remainder scrolls 9 px).
      .toBeGreaterThanOrEqual(m.scroller.top + Math.min(20, m.scroller.hidden) - 1);
  }
  expect(m.pageScroll, `${label}: the page does not scroll`).toBe(false);
  if (m.moves !== null) expect(m.moves, `${label}: the move list under the card`).toBeGreaterThanOrEqual(120);
}

for (const [name, path] of DEMOS) {
  test(`result card · ${name}: reachable at every size @p2`, async ({ page }, testInfo) => {
    const sizes = sizesFor(testInfo.project.name);
    test.skip(sizes.length === 0, `runs on ${PHONE} and ${DESKTOP}`);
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
  for (const size of sizesFor(project)) {
    await page.setViewportSize(size);
    await expectCard(page, `${label} ${size.width}×${size.height}`);
    // back to the top for the next size
    await page.evaluate(() => document.querySelectorAll("[data-rc-aside], [data-testid=zone-result]").forEach((el) => el.scrollTo(0, 0)));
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

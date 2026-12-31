// Legend practice, the whole loop (phase-08 plan §12.3 `legend-practice.spec.ts`, S3/S14, D8-8; owner test §1.2 steps
// 5–7). Persona `learn-fresh` (an entitled member with no unfinished legend game), on the real stack: the catalogue
// (WP-3's static page, `LEARN_PUBLIC_V3=on`), PLAY-1 from S14, P2's local runner + the browser engine, PLAY-4, P3's
// analysis on the e2e worker (fake engine) and the PostHog sink. Every row is written by the product.
//
//   catalogue → Play → /game study (STUDY) → I'm Ready → 24.Rxd4 (d1d4) → resign → "You found 24.Rxd4, the move
//   Kasparov played." → Rematch (as Black, "game 2", no study) → mid-game Restart with the confirmation (that game
//   never shows in /games) → Restart on a finished game (it stays in /games) → Next → Byrne vs Fischer → reload
//   mid-game resumes moves and clocks → once the worker's analysis is done the review link opens /review/<ref>.
// Telemetry: legend_practice_started {slug, entry: "catalogue"} once and legend_practice_completed
// {found_legend_move: true} once (server sink); no event carries the legend move (d1d4, 24.Rxd4).
import { expect, mergeTests, type Page, type TestInfo } from "@playwright/test";
import { refreshSessionClaims, signIn, test as authTest } from "../../fixtures/auth";
import { ChessBoardHelper } from "../../fixtures/chess-board";
import { leasePersona } from "../../fixtures/lease";
import { test as telemetryTest } from "../../fixtures/telemetry";
import { poolEmail, poolSlot } from "../../fixtures/users";

const test = mergeTests(authTest, telemetryTest);
test.describe.configure({ mode: "serial" });

const KT = "kasparov-topalov-1999";
const BF = "byrne-fischer-1956";
/** Screenshots for the design review go to $LEARN_REVIEW_DIR when it is set (the build's review folder, not the repo). */
const REVIEW_DIR = process.env.LEARN_REVIEW_DIR ?? "";

async function shot(page: Page, name: string): Promise<void> {
  if (REVIEW_DIR) await page.screenshot({ path: `${REVIEW_DIR}/${name}.png` });
}

/** The one-viewport rule (plan §4): the board and both player bars on screen, the document itself never scrolls. */
async function expectOneViewport(page: Page, label: string): Promise<void> {
  const vp = page.viewportSize()!;
  const boardBox = await page.locator("[data-rc-board-slot]").boundingBox();
  expect(boardBox, label).not.toBeNull();
  expect(boardBox!.y + boardBox!.height, `${label}: board bottom`).toBeLessThanOrEqual(vp.height + 1);
  expect(boardBox!.x + boardBox!.width, `${label}: board right`).toBeLessThanOrEqual(vp.width + 1);
  for (const bar of ["player-bar-top", "player-bar-bottom"]) await expect(page.getByTestId(bar), `${label}: ${bar}`).toBeInViewport();
  const scroll = await page.evaluate(() => ({ h: document.scrollingElement!.scrollHeight, ih: window.innerHeight }));
  expect(scroll.h, `${label}: document scroll`).toBeLessThanOrEqual(scroll.ih + 1);
}

/** Leases `learn-fresh` on this worker's pool slot and signs `page` in as it; returns the member's ref. */
async function lease(page: Page, testInfo: TestInfo, name: string): Promise<string> {
  const email = poolEmail(poolSlot(testInfo.parallelIndex, 0));
  await signIn(page, email, "");
  await leasePersona(name, testInfo);
  await refreshSessionClaims(page);
  const me = await page.request.get("/api/me");
  expect(me.status()).toBe(200);
  return ((await me.json()) as { data: { user: { ref: string } } }).data.user.ref;
}

const board = (page: Page) => page.locator('[data-testid="game-board-container"]');
const gameRef = (page: Page) => new URL(page.url()).pathname.split("/")[2]!;

async function phase(page: Page): Promise<string | null> {
  return board(page).getAttribute("data-phase");
}

/** The member's games in the archive (P3's /api/me/games lists COMPLETED games only; the newest page is enough here). */
async function archiveRefs(page: Page): Promise<string[]> {
  const res = await page.request.get("/api/me/games?limit=30");
  expect(res.status()).toBe(200);
  return ((await res.json()) as { data: { ref: string }[] }).data.map((g) => g.ref);
}

test(
  "catalogue → study → found 24.Rxd4 → rematch → restart ×2 → next → resume → review",
  { tag: ["@p8", "@smoke", "@local-only", "@state:V3TryGameKT.study", "@state:V3TryGameKT.your_move", "@state:V3TryGameKT.their_move", "@state:V3TryGameOver.over_resign_loss", "@state:V3TryGame.study", "@state:V3TryGame.your_move", "@state:V3TryGame.their_move", "@state:V3TryGameKT.default", "@state:V3TryGameBF.default"] },
  async ({ page, telemetry }, testInfo) => {
    test.setTimeout(420_000);
    const ref = await lease(page, testInfo, "learn-fresh");
    telemetry.forbid("d1d4");
    telemetry.forbid("24.Rxd4");
    const helper = new ChessBoardHelper(page);

    // ── S1 → S14 → S3 study ──
    await page.goto("/legends/positions");
    await expect(page.getByTestId("positions-browser")).toBeVisible();
    await expect(page.getByTestId("positions-browser")).toHaveAttribute("data-selected", KT);
    // The CTA knows the visitor once the page has hydrated (MemberCta swaps label and href in place).
    // On a phone the same CTA sits in the bottom bar (`positions-bar-cta`); the detail panel's one is hidden.
    const cta = page.locator('[data-testid="positions-cta"]:visible, [data-testid="positions-bar-cta"]:visible').first();
    await expect(cta).toHaveAttribute("data-visitor", "member", { timeout: 30_000 });
    await expect(cta).toHaveAttribute("href", `/play/legend/${KT}?entry=catalogue`);
    await cta.click();
    await page.waitForURL(/\/game\/[^/?]+$/, { timeout: 120_000, waitUntil: "commit" });
    const first = gameRef(page);
    await helper.waitForBoard();
    await expect(page.getByTestId("legend-study-card")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("legend-study-line")).toContainText("You play Kasparov · White to move");
    await expect(page.getByTestId("legend-game-header")).toContainText("Kasparov vs Topalov · Wijk aan Zee 1999");
    await expect(page.getByTestId("legend-game-header")).toContainText("5+3 · vs Engine · game 1");
    await expect(page.getByTestId("legend-practice-strip")).toContainText("Saved to your games. The coach reviews it when you finish.");
    // Plan S3 PlayerBars: "You · as Kasparov"; fix-r7 (staging run 9: "Engine 220…" at 360): the engine's bar carries the
    // name of the side it plays, "Topalov" (its ≈ strength and P2's calibration note in the line's title), not "Engine · as Topalov".
    await expect(page.getByTestId("player-as-bottom")).toHaveText(/·\s*as Kasparov/);
    await expect(page.getByTestId("player-bar-top").locator(".g-nm__name")).toHaveText("Topalov");
    await expect(page.getByTestId("player-as-top")).toHaveCount(0);
    await expect(page.getByTestId("player-bar-top").locator('[title*="strength not yet calibrated"]')).toHaveCount(1);
    expect(await phase(page)).toMatch(/^study/);
    await shot(page, "kt-study-desktop");

    // ── I'm Ready → your move → the legend's move → resign ──
    await page.getByTestId("study-ready").click();
    await expect.poll(() => phase(page)).not.toMatch(/^study/);
    await expect(page.getByTestId("legend-coach-line")).toContainText("You play Kasparov from here.");
    await helper.waitForTurn("w", 30_000);
    await helper.makeMove("d1", "d4");
    await helper.waitForTurn("b", 10_000);
    await helper.waitForTurn("w", 60_000); // the engine answered (their_move → your_move)
    await helper.resign();
    await expect(helper.gameResult()).toContainText("Defeat", { timeout: 15_000 });
    await expect(page.getByTestId("legend-teaser-head")).toHaveText("You found 24.Rxd4, the move Kasparov played.", { timeout: 60_000 });
    await shot(page, "kt-over-found-desktop");
    await telemetry.expect("legend_practice_started", { slug: KT, entry: "catalogue", reason: "new", series_no: 1, study_s: 30 }, { count: 1, source: "server", distinctId: ref });
    await telemetry.expect("legend_practice_completed", { slug: KT, found_legend_move: true }, { count: 1, source: "server", distinctId: ref, timeout: 30_000 });
    expect(await archiveRefs(page)).toContain(first);

    // ── Rematch: Black, game 2, no study ──
    await page.getByTestId("legend-rematch").click();
    await page.waitForURL((u) => /\/game\//.test(u.pathname) && !u.pathname.endsWith(first), { timeout: 60_000, waitUntil: "commit" });
    const second = gameRef(page);
    await helper.waitForBoard();
    await expect(board(page)).toHaveAttribute("data-player-color", "b", { timeout: 30_000 });
    await expect(page.getByTestId("legend-game-header")).toContainText("game 2");
    expect(await phase(page)).not.toMatch(/^study/);
    await expect(page.getByTestId("legend-study-card")).toHaveCount(0);
    // The member now has Topalov's side (FIX-2: the chips follow the member's colour, not the hero's).
    await expect(page.getByTestId("player-as-bottom")).toHaveText(/·\s*as Topalov/);
    await expect(page.getByTestId("player-bar-top").locator(".g-nm__name")).toHaveText("Kasparov");

    // ── Mid-game Restart (two of the member's moves → the confirmation) ──
    for (let i = 0; i < 2; i++) {
      await helper.waitForTurn("b", 60_000);
      await helper.playValidMove("b");
      await helper.waitForTurn("w", 10_000).catch(() => undefined);
    }
    await helper.waitForTurn("b", 60_000);
    // §8.5: the tab hidden mid-game pauses the clocks; on return the member is told why (FIX-2).
    await page.evaluate(() => {
      const set = (v: "hidden" | "visible") => {
        Object.defineProperty(document, "visibilityState", { value: v, configurable: true });
        Object.defineProperty(document, "hidden", { value: v === "hidden", configurable: true });
        document.dispatchEvent(new Event("visibilitychange"));
      };
      set("hidden");
      set("visible");
      delete (document as { visibilityState?: unknown }).visibilityState;
      delete (document as { hidden?: unknown }).hidden;
    });
    await expect(page.getByText("Paused while this tab was hidden")).toBeVisible({ timeout: 10_000 });
    // Side mode: Restart in the panel's row and a popover; a phone: Restart in the bottom bar and a sheet.
    await page.locator('[data-testid="legend-restart"]:visible, [data-testid="legend-restart-bar"]:visible').first().click();
    const confirm = page.locator('[data-testid="restart-confirm-popover"]:visible, [data-testid="restart-confirm-sheet"]:visible').first();
    await expect(confirm).toContainText("Restart from the position?");
    await expect(confirm).toContainText("This game is discarded.");
    await confirm.getByTestId("restart-confirm").click();
    await page.waitForURL((u) => /\/game\//.test(u.pathname) && !u.pathname.endsWith(second), { timeout: 60_000, waitUntil: "commit" });
    const third = gameRef(page);
    await helper.waitForBoard();
    await expect(page.getByTestId("legend-game-header")).toContainText("game 3");
    await expect(board(page)).toHaveAttribute("data-player-color", "b", { timeout: 30_000 });
    await telemetry.expect("legend_practice_aborted", { slug: KT, reason: "restart" }, { count: 1, source: "server", distinctId: ref });
    expect(await archiveRefs(page)).not.toContain(second);

    // ── Restart on a finished game: it stays in /games ──
    await helper.waitForTurn("b", 60_000);
    await helper.resign();
    await expect(helper.gameResult()).toContainText("Defeat", { timeout: 15_000 });
    // No move of the member's in this game (resigned on its first turn): the round-1 copy (teaser-copy.ts NO_MOVE_TEXT,
    // c9a5839a) says so; this line still expected the pre-round-1 "other side" headline (failing on 25cc9be2 too).
    await expect(page.getByTestId("legend-teaser-head")).toHaveText("You didn't play a move this time.", { timeout: 60_000 });
    await page.getByTestId("legend-restart-over").click();
    await page.waitForURL((u) => /\/game\//.test(u.pathname) && !u.pathname.endsWith(third), { timeout: 60_000, waitUntil: "commit" });
    await expect(page.getByTestId("legend-game-header")).toContainText("game 4");
    const fourth = gameRef(page);
    await expect.poll(async () => (await archiveRefs(page)).includes(third), { timeout: 15_000 }).toBe(true);
    await helper.waitForTurn("b", 60_000);
    await helper.resign();
    await expect(helper.gameResult()).toContainText("Defeat", { timeout: 15_000 });

    // ── Next → Byrne vs Fischer (no study: the next position is not the first game of a series) ──
    await expect(page.getByTestId("legend-next")).toHaveAttribute("href", `/play/legend/${BF}?entry=next`);
    await page.getByTestId("legend-next").click();
    await page.waitForURL((u) => /\/game\//.test(u.pathname) && !u.pathname.endsWith(fourth), { timeout: 120_000, waitUntil: "commit" });
    const bf = gameRef(page);
    await helper.waitForBoard();
    await expect(page.getByTestId("legend-game-header")).toContainText("Byrne vs Fischer");
    await expect(page.getByTestId("legend-game-header")).toContainText("game 1");
    expect(await phase(page)).not.toMatch(/^study/);
    await telemetry.expect("legend_practice_started", { slug: BF, entry: "next", reason: "next", study_s: 0 }, { count: 1, source: "server", distinctId: ref });

    // ── Reload mid-game: the same moves and clocks come back ──
    await helper.waitForTurn("b", 30_000);
    await helper.makeMove("g4", "e6"); // 17…Be6, Fischer's move
    await helper.waitForTurn("w", 10_000);
    await helper.waitForTurn("b", 60_000);
    await helper.playValidMove("b");
    await helper.waitForTurn("w", 10_000);
    await helper.waitForTurn("b", 60_000);
    // The engine's clock (White) is stopped on Black's turn: it must come back exactly; the ply count too.
    const plyBefore = await board(page).getAttribute("data-ply");
    const engineClock = page.getByTestId("player-bar-top").locator('[role="timer"]');
    const clockBefore = await engineClock.textContent();
    await page.reload();
    await helper.waitForBoard();
    expect(gameRef(page)).toBe(bf);
    await expect(board(page)).toHaveAttribute("data-ply", plyBefore ?? "", { timeout: 30_000 });
    await expect(engineClock).toHaveText(clockBefore ?? "", { timeout: 10_000 });

    // ── Finish with ≥ 6 plies → the worker analyses it → the review link opens /review/<ref> ──
    await helper.resign();
    await expect(helper.gameResult()).toContainText("Defeat", { timeout: 15_000 });
    await expect(page.getByTestId("legend-teaser-head")).toHaveText("You found 17…Be6, the move Fischer played.", { timeout: 60_000 });
    const review = page.locator('a[href^="/review/"]').first();
    await expect(review).toBeVisible({ timeout: 180_000 });
    await review.click();
    await page.waitForURL(new RegExp(`/review/${bf}`), { timeout: 60_000 });
  },
);

const SIZES = [
  { name: "desktop-1440", width: 1440, height: 900 },
  { name: "desktop-150pct", width: 960, height: 600 },
  { name: "ipad-landscape", width: 1194, height: 834 },
  { name: "ipad-portrait", width: 834, height: 1194 },
  { name: "iphone", width: 393, height: 852 },
  { name: "android", width: 412, height: 915 },
] as const;

test(
  "one viewport: the KT game in study, your_move and over at six sizes (board, both bars, no page scroll)",
  { tag: ["@p8", "@local-only", "@state:V3iPhoneTryGameKT.study", "@state:V3AndroidTryGameKT.study", "@state:V3iPadPTryGameKT.study", "@state:V3iPadLTryGameKT.study"] },
  async ({ page }, testInfo) => {
    test.setTimeout(300_000);
    await lease(page, testInfo, "learn-fresh");
    const helper = new ChessBoardHelper(page);
    await page.goto(`/play/legend/${KT}?entry=detail`);
    await page.waitForURL(/\/game\/[^/?]+$/, { timeout: 120_000 });
    await helper.waitForBoard();
    await expect(page.getByTestId("study-ready").first()).toBeVisible({ timeout: 30_000 });
    for (const size of SIZES) {
      await page.setViewportSize(size);
      await expectOneViewport(page, `study ${size.name}`);
      await shot(page, `kt-study-${size.name}`);
    }
    await page.setViewportSize(SIZES[0]);
    await page.getByTestId("study-ready").first().click();
    await helper.waitForTurn("w", 30_000);
    for (const size of SIZES) {
      await page.setViewportSize(size);
      await expectOneViewport(page, `your_move ${size.name}`);
      await shot(page, `kt-your-move-${size.name}`);
    }
    await page.setViewportSize(SIZES[0]);
    await helper.makeMove("d1", "d4");
    await helper.waitForTurn("w", 60_000);
    await helper.resign();
    await expect(page.getByTestId("legend-teaser-head")).toHaveText("You found 24.Rxd4, the move Kasparov played.", { timeout: 60_000 });
    for (const size of SIZES) {
      await page.setViewportSize(size);
      await expectOneViewport(page, `over ${size.name}`);
      await shot(page, `kt-over-${size.name}`);
    }
  },
);

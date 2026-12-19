// fix-r12 item A (staging 7428ca70, legend game cmxtp3qmspdn84884ony43a5a): an in-game Restart answered 429, the game
// resigned, the result card's countdown ran out, and Restart then sent no request at all (two presses); Rematch on the
// same card worked. The real limiter's window is filled with a short reset (a few seconds), so the countdown really
// expires; then Restart AND Rematch must each send POST /api/games and open the new game.
// Where the refusal shows (the design, checked by the cases at the end of this file):
//   - result cards (bot and legend, every width): the standard row under the buttons, "Too many requests. Try again in
//     m:ss" (RetryCountdown, data-testid create-game-429), counting the wait left since the 429 arrived;
//   - in a legend game in progress (side panel at 1280/768, the phone's bottom bar at 360): a toast from the shell's
//     toaster (top right on desktop, above the bottom bars on phones), never inside the toolbar: the toolbar keeps its
//     size and nothing covers its buttons.
// Item A was not reproduced locally (8 s and, with the page clock fast-forwarded, 8 min waits); these cases keep it
// covered. E2E_EXPIRY_LONG=1 uses an 8-minute window and the page clock.
// Data: the leased `learn-fresh` persona; the create-game window of its user is set on the local database.
import { randomUUID } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { refreshSessionClaims, signIn, test } from "../../fixtures/auth";
import { ChessBoardHelper } from "../../fixtures/chess-board";
import { dbFixtureUnavailable, withE2eDb } from "../../fixtures/db";
import { leasePersona } from "../../fixtures/lease";
import { poolEmail, poolSlot } from "../../fixtures/users";

test.describe.configure({ mode: "serial" });
const gameRef = (page: Page) => new URL(page.url()).pathname.split("/")[2]!;
const isCreate = (r: import("@playwright/test").Request) => r.method() === "POST" && new URL(r.url()).pathname === "/api/games";

async function window(email: string, resetInSec: number | null) {
  await withE2eDb(async (db) => {
    const [u] = await db.$queryRaw<{ id: string }[]>`SELECT "googleId" AS id FROM users WHERE email = ${email}`;
    const key = `rl:create-game:c:${u!.id}`;
    if (resetInSec === null) await db.$executeRaw`DELETE FROM rate_limit_windows WHERE key = ${key}`;
    else
      await db.$executeRaw`INSERT INTO rate_limit_windows (key, count, "resetAt") VALUES (${key}, 999, now() + make_interval(secs => ${resetInSec}))
                           ON CONFLICT (key) DO UPDATE SET count = 999, "resetAt" = now() + make_interval(secs => ${resetInSec})`;
  });
}

// E2E_EXPIRY_LONG=1: the tester's 8-minute wait (the page's clock fast-forwarded past it; the server's window emptied).
const LONG = process.env.E2E_EXPIRY_LONG === "1";
for (const press of ["restart", "rematch"] as const) {
  test(`legend: in-game Restart answered 429, resign, the card's countdown runs out, then ${press} starts the game`, { tag: ["@p8", "@local-only"] }, async ({ page }, testInfo) => {
    if (LONG) await page.clock.install();
    test.skip(!!dbFixtureUnavailable(), "needs the local database");
    test.setTimeout(240_000);
    const email = poolEmail(poolSlot(testInfo.parallelIndex, 0));
    await signIn(page, email, "");
    await leasePersona("learn-fresh", testInfo);
    await refreshSessionClaims(page);
    await window(email, null);
    const creates: string[] = [];
    page.on("request", (r) => {
      if (isCreate(r)) creates.push(String(r.postData()).slice(0, 160));
    });
    page.on("response", (r) => {
      if (isCreate(r.request())) console.log(`CREATE ${r.status()}`);
    });
    await page.goto("/play/legend/opera-game?entry=legend");
    await page.waitForURL(/\/game\/[^/?]+$/, { timeout: 120_000, waitUntil: "commit" });
    const ref = gameRef(page);
    await page.getByTestId("study-ready").click({ timeout: 60_000 });
    const board = new ChessBoardHelper(page);
    await board.waitForBoard();

    // In game: Restart answered 429 by the real limiter (a window that resets in 8 s).
    await window(email, LONG ? 490 : 8);
    const before = creates.length;
    await page.locator('[data-testid^="legend-restart"]:visible').first().click();
    await expect.poll(() => creates.length, { timeout: 15_000 }).toBe(before + 1);
    await page.waitForTimeout(1_000);
    await board.resign();
    const card = page.getByTestId("legend-result-actions").filter({ visible: true }).first();
    await expect(card).toBeVisible({ timeout: 30_000 });
    // The countdown runs out (the row goes); the window is over on the server too.
    if (LONG) {
      await expect(page.getByTestId("create-game-429").filter({ visible: true })).toHaveCount(1, { timeout: 10_000 });
      await page.clock.fastForward("09:00");
    }
    await expect(page.getByTestId("create-game-429")).toHaveCount(0, { timeout: 30_000 });
    await window(email, null);
    const sent = creates.length;
    const target = card.getByTestId(press === "restart" ? "legend-restart-over" : "legend-rematch");
    await expect(target).toBeEnabled();
    await target.click();
    await expect.poll(() => creates.length, { timeout: 15_000, message: `${press} after the countdown sent POST /api/games` }).toBe(sent + 1);
    await page.waitForURL((u) => /^\/game\/[^/]+$/.test(u.pathname) && !u.pathname.endsWith(ref), { timeout: 60_000 });
    console.log(`CREATES ${creates.length}: ${creates.join(" | ")}`);
  });
}

const WINDOW_S = LONG ? 490 : 8;
type Where = "legend-card" | "bot-card" | "legend-panel";
const CASES: { where: Where; press: "restart" | "rematch"; vp: { width: number; height: number } }[] = [
  { where: "legend-card", press: "restart", vp: { width: 1280, height: 800 } },
  { where: "legend-card", press: "rematch", vp: { width: 1280, height: 800 } },
  { where: "legend-card", press: "restart", vp: { width: 360, height: 740 } },
  { where: "bot-card", press: "restart", vp: { width: 1280, height: 800 } },
  { where: "bot-card", press: "rematch", vp: { width: 360, height: 740 } },
  { where: "legend-panel", press: "restart", vp: { width: 1280, height: 800 } },
  { where: "legend-panel", press: "restart", vp: { width: 768, height: 1024 } },
  { where: "legend-panel", press: "restart", vp: { width: 360, height: 740 } },
];

for (const c of CASES) {
  test(`${c.where} at ${c.vp.width}: a 429, the wait runs out, then ${c.press} starts the game`, { tag: ["@p8", "@local-only"] }, async ({ page }, testInfo) => {
    test.skip(!!dbFixtureUnavailable(), "needs the local database");
    test.setTimeout(240_000);
    if (LONG) await page.clock.install();
    await page.setViewportSize(c.vp);
    const email = poolEmail(poolSlot(testInfo.parallelIndex, 0));
    await signIn(page, email, "");
    await leasePersona("learn-fresh", testInfo);
    await refreshSessionClaims(page);
    await window(email, null);
    let creates = 0;
    page.on("request", (r) => {
      if (isCreate(r)) creates++;
    });
    page.on("response", (r) => {
      if (isCreate(r.request())) console.log(`CREATE ${c.where} ${r.status()}`);
    });

    if (c.where === "bot-card") {
      const res = await page.request.post("/api/games", {
        data: { mode: "BOT", start: { kind: "initial" }, color: "w", botElo: 800, tc: { initialSeconds: 300, incrementSeconds: 0 } },
        headers: { "Idempotency-Key": randomUUID() },
      });
      expect(res.status(), await res.text()).toBe(201);
      await page.goto(`/game/${((await res.json()) as { data: { game: { ref: string } } }).data.game.ref}`);
    } else {
      await page.goto("/play/legend/opera-game?entry=legend");
      await page.waitForURL(/\/game\/[^/?]+$/, { timeout: 120_000, waitUntil: "commit" });
      await page.getByTestId("study-ready").click({ timeout: 60_000 });
    }
    const ref = gameRef(page);
    const board = new ChessBoardHelper(page);
    await board.waitForBoard();

    const button = () => {
      if (c.where === "legend-panel") return page.locator('[data-testid^="legend-restart"]:not([data-testid="legend-restart-over"]):visible').first();
      if (c.where === "legend-card") return page.getByTestId(c.press === "restart" ? "legend-restart-over" : "legend-rematch").filter({ visible: true }).first();
      return page.getByTestId(c.press === "restart" ? "bot-restart" : "bot-rematch").filter({ visible: true }).first();
    };
    if (c.where !== "legend-panel") {
      await board.resign();
      await expect(button()).toBeVisible({ timeout: 30_000 });
      // fix-r12 item D: resigned before any move of this game (the bot game from the start, the legend game from move
      // 10): no move number ("move 1", "move 9" before).
      await expect(page.getByText("Resignation · before the first move").filter({ visible: true }).first()).toBeVisible();
    }
    const box = c.where === "legend-panel" ? await button().boundingBox() : null;

    // The refusal.
    await window(email, WINDOW_S);
    let before = creates;
    await button().click();
    await expect.poll(() => creates, { timeout: 15_000 }).toBe(before + 1);
    if (c.where === "legend-panel") {
      // A toast, never inside the toolbar: Restart keeps its size, and the centre of every toolbar button is its own.
      await expect(page.locator("[data-sonner-toast]").filter({ hasText: /Too many requests\. Try again in \d+:\d\d/ })).toBeVisible({ timeout: 10_000 });
      await expect(page.getByTestId("create-game-429")).toHaveCount(0);
      const after = await button().boundingBox();
      expect(Math.round(after!.width), "Restart keeps its width").toBe(Math.round(box!.width));
      const covered = await page.evaluate(() =>
        [...document.querySelectorAll<HTMLElement>('[data-testid^="legend-restart"], [data-testid^="hint-button"], [data-testid^="legend-assists"]')]
          .filter((b) => b.offsetParent !== null)
          .filter((b) => {
            const r = b.getBoundingClientRect();
            const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            return !at || !b.contains(at);
          })
          .map((b) => b.dataset.testid),
      );
      expect(covered, "toolbar buttons covered").toEqual([]);
    } else {
      const row = page.getByTestId("create-game-429").filter({ visible: true }).first();
      await expect(row).toContainText(/Too many requests\. Try again in \d+:\d\d/, { timeout: 10_000 });
      // Nothing cut off: the row lies within the viewport's width.
      const r = await row.boundingBox();
      expect(r!.x).toBeGreaterThanOrEqual(0);
      expect(r!.x + r!.width).toBeLessThanOrEqual(c.vp.width + 0.5);
    }
    await page.screenshot({ path: testInfo.outputPath(`${c.where}-${c.vp.width}-429.png`) });

    // The wait runs out (the row goes), and the server's window is over.
    if (LONG) await page.clock.fastForward("09:00");
    else await page.waitForTimeout((WINDOW_S + 1) * 1000);
    await expect(page.getByTestId("create-game-429")).toHaveCount(0, { timeout: 30_000 });
    await window(email, null);

    // The press after the wait sends and opens the new game.
    before = creates;
    await expect(button()).toBeEnabled();
    await button().click();
    await expect.poll(() => creates, { timeout: 15_000, message: `${c.press} after the wait sent POST /api/games` }).toBe(before + 1);
    await page.waitForURL((u) => /^\/game\/[^/]+$/.test(u.pathname) && !u.pathname.endsWith(ref), { timeout: 60_000 });
  });
}

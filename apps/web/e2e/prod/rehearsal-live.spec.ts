// Rehearsal: a live game between two real accounts on the protocol-v2 socket of the rehearsal stack (phase-13 plan
// §12.3 `rehearsal-live.spec.ts`, §8.9). @rehearsal only, against next.playchess.tech whose build points at
// wss://ws-next.playchess.tech. Two browser contexts: the owner (PROD_OWNER_STORAGE_STATE) and the smoke account
// (PROD_SMOKE_STORAGE_STATE), both saved by MANUAL sign-ins with scripts/launch/save-session.ts.
//
// challenge → accept → 10 moves each → a draw offer declined → resign → rematch with the colours swapped.
// The game is casual (rated: false) so a rehearsal never moves a real rating.
import type { Browser, Page } from "@playwright/test";
import { ChessBoardHelper } from "../fixtures/chess-board";
import { baseUrl, expect, test } from "./lib/target";

const OWNER = process.env.PROD_OWNER_STORAGE_STATE;
const SMOKE = process.env.PROD_SMOKE_STORAGE_STATE;

async function seat(browser: Browser, state: string): Promise<{ page: Page; board: ChessBoardHelper; close: () => Promise<void> }> {
  const context = await browser.newContext({ storageState: state, baseURL: baseUrl(), viewport: { width: 1440, height: 900 } });
  await context.route("**/ingest/**", (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  const page = await context.newPage();
  return { page, board: new ChessBoardHelper(page), close: () => context.close() };
}

test.describe("rehearsal: a live game on the v2 socket", { tag: ["@rehearsal", "@smoke-play"] }, () => {
  test("challenge, accept, 20 plies, draw declined, resign, rematch with colours swapped", async ({ browser }) => {
    test.setTimeout(600_000);
    if (!OWNER || !SMOKE) throw new Error("PROD_OWNER_STORAGE_STATE and PROD_SMOKE_STORAGE_STATE are required (save-session.ts)");
    const a = await seat(browser, OWNER);
    const b = await seat(browser, SMOKE);
    try {
      await a.page.goto("/play", { waitUntil: "domcontentloaded" });
      const created = await a.page.request.post("/api/challenges", {
        headers: { "content-type": "application/json", origin: baseUrl(), "Idempotency-Key": crypto.randomUUID() },
        data: JSON.stringify({ startFrom: "start", tc: "10+5", color: "white", rated: false }),
      });
      expect(created.status(), await created.text()).toBe(201);
      const { data } = (await created.json()) as { data: { code: string; url: string } };
      await b.page.goto(new URL(data.url).pathname, { waitUntil: "domcontentloaded" });
      await expect(b.page.getByTestId("challenge-accept")).toBeVisible({ timeout: 60_000 });
      await b.page.getByTestId("challenge-accept").click();
      await a.page.waitForURL(/\/game\//, { timeout: 60_000 });
      await b.page.waitForURL(/\/game\//, { timeout: 60_000 });

      await Promise.all([a.board.waitForGameStarted(90_000), b.board.waitForGameStarted(90_000)]);
      const ca = await a.board.detectPlayerColor();
      expect(await b.board.detectPlayerColor()).not.toBe(ca);
      const byColor = ca === "w" ? { w: a, b } : { w: b, b: a };
      for (let i = 0; i < 20; i++) {
        const side = i % 2 === 0 ? "w" : "b";
        await byColor[side].board.waitForTurn(side, 60_000);
        await byColor[side].board.playValidMove(side);
      }

      // A draw offer, declined: the game goes on.
      await a.page.getByTestId("game-menu-button").click();
      await a.page.getByTestId("offer-draw-menu-item").click();
      await expect(b.page.getByTestId("draw-offer-bar")).toBeVisible({ timeout: 15_000 });
      await b.page.getByTestId("decline-draw").click();
      await expect(b.page.getByTestId("draw-offer-bar")).toBeHidden();

      await b.board.resign();
      await expect(a.board.gameResult()).toBeVisible({ timeout: 15_000 });
      await expect(b.board.gameResult()).toBeVisible({ timeout: 15_000 });

      // Rematch: the new game has the colours swapped.
      const firstGame = a.page.url();
      await a.page.getByTestId("rematch-button").click();
      await expect(b.page.getByTestId("rematch-offer-bar")).toBeVisible({ timeout: 15_000 });
      await b.page.getByTestId("accept-rematch").click();
      await a.page.waitForURL((u) => u.href !== firstGame && /\/game\//.test(u.pathname), { timeout: 60_000 });
      await a.board.waitForGameStarted(90_000);
      expect(await a.board.detectPlayerColor(), "colours swapped in the rematch").not.toBe(ca);
      // Leave nothing live behind.
      await a.board.resign();
      await expect(b.board.gameResult()).toBeVisible({ timeout: 15_000 });
    } finally {
      await a.close();
      await b.close();
    }
  });
});

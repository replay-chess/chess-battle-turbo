// The rematch "accepted" note and the pair-cap note together (fix-r5 F6; staging 2026-12-16 m11: on 25cc9be2 the
// offerer never saw "… accepted. Colours swapped: you play Black." on two rematches, both directions; every A–B game
// was casual by the pair cap, and round 4's in-game pair-cap note held the game's toast slot for 12 s from the join).
// Two pool members leased as `ratings-fresh`: three rated friend games (agreed draws) put the pair at the cap; the
// fourth (casual) game is drawn too; then
//   - A offers the rematch, B accepts: A sees the accepted note, B (who accepted) the pair-cap note; after the first
//     move A sees the pair-cap note in its turn (the two queue, neither is lost);
//   - that game drawn, B offers, A accepts: B sees the accepted note (the other direction).
// Data: the run's database; the pool rows are reset by the persona lease; games through the real CHL-1/CHL-3 routes and
// the e2e socket server.
import type { Page } from "@playwright/test";
import { signIn } from "../../fixtures/auth";
import { ChessBoardHelper } from "../../fixtures/chess-board";
import { dbFixtureUnavailable, endStaleLiveGames } from "../../fixtures/db";
import { leasePersona } from "../../fixtures/lease";
import { poolEmail, poolSlot } from "../../fixtures/users";
import { createChallenge, expect, gotoOk, pageFetch, test } from "./_lib/challenge";

test.describe.configure({ mode: "serial" });

const CAP_NOTE = "Casual: you’ve played 3 rated games with them today.";
const toastOf = (p: Page, code: string) => p.locator(`[data-testid="game-toast"][data-code="${code}"]:visible`).first();

/** The side `p` plays in the current game ("w" | "b"). */
async function colorOf(p: Page): Promise<"w" | "b"> {
  const c = await p.locator('[data-testid="game-board-container"]:visible').first().getAttribute("data-player-color", { timeout: 30_000 });
  return c === "b" ? "b" : "w";
}

/** One move each (White first), then White offers a draw and Black accepts: a finished game. */
async function moveEachAndDraw(a: Page, b: Page): Promise<void> {
  const [ba, bb] = [new ChessBoardHelper(a), new ChessBoardHelper(b)];
  await Promise.all([ba.waitForBoard().then(() => ba.waitForGameStarted(90_000)), bb.waitForBoard().then(() => bb.waitForGameStarted(90_000))]);
  const [ca, cb] = await Promise.all([colorOf(a), colorOf(b)]);
  const white = ca === "w" ? { p: a, h: ba } : { p: b, h: bb };
  const black = cb === "b" ? { p: b, h: bb } : { p: a, h: ba };
  await white.h.waitForTurn("w", 60_000);
  await white.h.playValidMove("w");
  await black.h.waitForTurn("b", 30_000);
  await black.h.playValidMove("b");
  await white.h.waitForTurn("w", 30_000);
  const offer = white.p.locator('[data-testid="offer-draw-button"]:visible').first();
  if (await offer.isVisible().catch(() => false)) await offer.click();
  else {
    await white.p.locator('[data-testid="game-menu-button"]:visible, [data-testid="game-menu-button-bar"]:visible').first().click();
    await white.p.getByTestId("offer-draw-menu-item").click();
  }
  await black.p.locator('[data-testid="accept-draw"]:visible').first().click({ timeout: 30_000 });
  for (const p of [a, b]) await expect(p.locator('[data-testid="game-result"]:visible').first()).toBeVisible({ timeout: 30_000 });
}

/** `offerer` offers the rematch, `accepter` accepts; both land on the new game. Returns its ref. */
async function rematch(offerer: Page, accepter: Page, old: string): Promise<string> {
  await offerer.locator('[data-testid="rematch-button"]:visible').first().click();
  await accepter.locator('[data-testid="accept-rematch"]:visible').first().click({ timeout: 30_000 });
  for (const p of [offerer, accepter]) await p.waitForURL((u) => u.pathname.startsWith("/game/") && !u.pathname.endsWith(old), { timeout: 60_000 });
  return offerer.url().split("/").pop()!;
}

test.describe("rematch notes at the pair cap @p9", () => {
  test("the offerer is told the colours swapped (both directions) and the pair-cap note still shows, queued", async ({ browser }, testInfo) => {
    testInfo.setTimeout(720_000);
    expect(dbFixtureUnavailable(), "the spec needs the run's database (persona leases)").toBeNull();
    const emailA = poolEmail(poolSlot(testInfo.parallelIndex, 0)).toLowerCase();
    const emailB = poolEmail(poolSlot(testInfo.parallelIndex, 1)).toLowerCase();
    const ctxA = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const ctxB = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    try {
      const A = await ctxA.newPage();
      const B = await ctxB.newPage();
      await signIn(A, emailA, "");
      await signIn(B, emailB, "");
      expect((await leasePersona("ratings-fresh", testInfo, 0)).email.toLowerCase()).toBe(emailA);
      expect((await leasePersona("ratings-fresh", testInfo, 1)).email.toLowerCase()).toBe(emailB);
      await endStaleLiveGames([emailA, emailB]);

      // Three rated games and a fourth (casual by the cap), all finished.
      let last = "";
      for (let round = 0; round < 4; round++) {
        const link = await createChallenge(A, { startFrom: "start", tc: "5+3", color: "white", rated: true });
        const acc = await pageFetch<{ data: { gameRef: string; rated: boolean } }>(B, `/api/challenges/${link.code}/accept`, { method: "POST", body: {} });
        expect(acc.status, JSON.stringify(acc.body)).toBe(200);
        expect(acc.body.data.rated, `game ${round + 1}`).toBe(round < 3);
        last = acc.body.data.gameRef;
        await Promise.all([gotoOk(A, `/game/${last}`), gotoOk(B, `/game/${last}`)]);
        await moveEachAndDraw(A, B);
      }

      // A offers, B accepts: A is told, B is not; B sees the cap note at once.
      const g1 = await rematch(A, B, last);
      await expect(toastOf(A, "rematch_accepted")).toContainText(/accepted\. Colours swapped: you play Black\./, { timeout: 30_000 });
      await expect(B.locator('[data-testid="game-toast"]').filter({ hasText: /Colours swapped/ })).toHaveCount(0);
      await expect(toastOf(B, "pair_cap")).toHaveText(CAP_NOTE, { timeout: 30_000 });
      // The first move (B is White now) ends A's note; the cap note then shows for A in its turn (it waited, not dropped).
      const bb = new ChessBoardHelper(B);
      await bb.waitForBoard();
      await bb.waitForTurn("w", 60_000);
      await bb.playValidMove("w");
      await expect(toastOf(A, "rematch_accepted")).toHaveCount(0, { timeout: 15_000 });
      await expect(toastOf(A, "pair_cap")).toHaveText(CAP_NOTE, { timeout: 15_000 });
      const ba = new ChessBoardHelper(A);
      await ba.waitForTurn("b", 30_000);
      await ba.playValidMove("b");
      await bb.waitForTurn("w", 30_000);
      const offer = B.locator('[data-testid="offer-draw-button"]:visible').first();
      if (await offer.isVisible().catch(() => false)) await offer.click();
      else {
        await B.locator('[data-testid="game-menu-button"]:visible, [data-testid="game-menu-button-bar"]:visible').first().click();
        await B.getByTestId("offer-draw-menu-item").click();
      }
      await A.locator('[data-testid="accept-draw"]:visible').first().click({ timeout: 30_000 });
      for (const p of [A, B]) await expect(p.locator('[data-testid="game-result"]:visible').first()).toBeVisible({ timeout: 30_000 });

      // The other direction: B offers, A accepts: B is told.
      await rematch(B, A, g1);
      await expect(toastOf(B, "rematch_accepted")).toContainText(/accepted\. Colours swapped: you play /, { timeout: 30_000 });
      await expect(A.locator('[data-testid="game-toast"]').filter({ hasText: /Colours swapped/ })).toHaveCount(0);
      await expect(toastOf(A, "pair_cap")).toHaveText(CAP_NOTE, { timeout: 30_000 });
      await moveEachAndDraw(A, B);
    } finally {
      await ctxA.close();
      await ctxB.close();
    }
  });
});

// The pair cap, told on friend challenges (fix-r3, staging 2026-12-04: the challenge card said "CHALLENGE · BLITZ 5+3 ·
// RATED" and the game came out casual, because the pair had already finished PAIR_RATED_CAP (3) rated games in 24 h;
// the queue's match-found card already said so). Two pool members leased as `ratings-fresh` (no ratings, no games, the
// pair cap at 0; shared letters' ratings are never moved, which would push them out of each other's queue window):
//   - three rated links from A, each accepted by B: the card reads "rated" with no note, the game is rated; one move each
//     and an agreed draw (a finished rated game: it counts; the two ratings stay together for the queue below);
//   - the fourth link: B's card reads "casual" with "Casual: you've played 3 rated games with them today.", the accept
//     answers a casual game, and BOTH game screens show the same note in the game's own toast area (follow-up: the
//     global toast of round 3 was never seen in the game). The game ends by Abort;
//   - the queue: both search 5+3 from the start, are paired into a casual game, and both game screens show the note.
// Data: the run's database; the pool rows are reset by the persona lease; games through the real CHL-1/CHL-3 routes and
// the e2e socket server.
import { signIn } from "../../fixtures/auth";
import { dbFixtureUnavailable, endStaleLiveGames } from "../../fixtures/db";
import { leasePersona } from "../../fixtures/lease";
import { poolEmail, poolSlot } from "../../fixtures/users";
import type { Page } from "@playwright/test";
import { ChessBoardHelper } from "../../fixtures/chess-board";
import { abortAtFirstMove, clickReady, createChallenge, expect, gotoOk, pageFetch, test } from "./_lib/challenge";
import { queueUrl } from "./_lib/queue";

test.describe.configure({ mode: "serial" });

const NOTE = "Casual: you’ve played 3 rated games with them today.";

/** The note in the game's own toast area (never over the board or the clocks). */
async function expectInGameNote(p: Page): Promise<void> {
  const toast = p.locator('[data-testid="game-toast"][data-code="pair_cap"]:visible').first();
  await expect(toast).toBeVisible({ timeout: 30_000 });
  await expect(toast).toHaveText(NOTE);
  // Still there a few seconds later (long enough to read), and outside the board.
  await p.waitForTimeout(4_000);
  await expect(toast).toBeVisible();
  const [t, board] = await Promise.all([toast.boundingBox(), p.locator('[data-testid="game-board-container"]:visible').first().boundingBox()]);
  if (t && board) {
    const overlaps = t.x < board.x + board.width && t.x + t.width > board.x && t.y < board.y + board.height && t.y + t.height > board.y;
    expect(overlaps, "the note does not cover the board").toBe(false);
  }
}

/** One move each, then an agreed draw (a finished game that keeps both ratings level). */
async function playOutDraw(a: Page, b: Page): Promise<void> {
  const [ba, bb] = [new ChessBoardHelper(a), new ChessBoardHelper(b)];
  await Promise.all([ba.waitForBoard().then(() => ba.waitForGameStarted(90_000)), bb.waitForBoard().then(() => bb.waitForGameStarted(90_000))]);
  await ba.waitForTurn("w", 60_000);
  await ba.playValidMove("w");
  await bb.waitForTurn("b", 30_000);
  await bb.playValidMove("b");
  await ba.waitForTurn("w", 30_000);
  const offer = a.locator('[data-testid="offer-draw-button"]:visible').first();
  if (await offer.isVisible().catch(() => false)) await offer.click();
  else {
    await a.locator('[data-testid="game-menu-button"]:visible, [data-testid="game-menu-button-bar"]:visible').first().click();
    await a.getByTestId("offer-draw-menu-item").click();
  }
  await b.locator('[data-testid="accept-draw"]:visible').first().click({ timeout: 30_000 });
  for (const p of [a, b]) await expect(p.locator('[data-testid="game-result"]:visible').first()).toBeVisible({ timeout: 30_000 });
}

test.describe("friend challenges and the pair cap @p9", () => {
  test("the accept card and both game screens say when the cap makes a rated link casual", async ({ browser }, testInfo) => {
    testInfo.setTimeout(600_000);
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

      for (let round = 0; round < 3; round++) {
        const link = await createChallenge(A, { startFrom: "start", tc: "5+3", color: "white", rated: true });
        await gotoOk(B, `/join/${link.code}`);
        await expect(B.getByTestId("challenge-accept-page")).toHaveAttribute("data-state", "default");
        await expect(B.getByTestId("challenge-eyebrow")).toHaveText(/· rated$/);
        await expect(B.getByTestId("challenge-pair-cap")).toHaveCount(0);
        const acc = await pageFetch<{ data: { gameRef: string; rated: boolean } }>(B, `/api/challenges/${link.code}/accept`, { method: "POST", body: {} });
        expect(acc.status, JSON.stringify(acc.body)).toBe(200);
        expect(acc.body.data.rated, `game ${round + 1} is rated`).toBe(true);
        await Promise.all([gotoOk(A, `/game/${acc.body.data.gameRef}`), gotoOk(B, `/game/${acc.body.data.gameRef}`)]);
        await playOutDraw(A, B);
        await expect(A.locator('[data-testid="game-toast"][data-code="pair_cap"]')).toHaveCount(0);
      }

      // At the cap: the card says so before the click.
      const link = await createChallenge(A, { startFrom: "start", tc: "5+3", color: "white", rated: true });
      await gotoOk(B, `/join/${link.code}`);
      await expect(B.getByTestId("challenge-accept-page")).toHaveAttribute("data-state", "default");
      await expect(B.getByTestId("challenge-eyebrow")).toHaveText(/· casual$/);
      await expect(B.getByTestId("challenge-pair-cap")).toHaveText(NOTE);
      await clickReady(B, "challenge-accept");
      await B.waitForURL(/\/game\/c[a-z0-9]+$/, { timeout: 60_000 });
      const gameRef = B.url().split("/").pop()!;
      const snap = await pageFetch<{ data: { snapshot: { rated: boolean } } }>(B, `/api/games/${gameRef}`);
      expect(snap.body.data.snapshot.rated).toBe(false);
      await gotoOk(A, `/game/${gameRef}`);
      // Both players' game screens say why it is casual.
      await Promise.all([expectInGameNote(A), expectInGameNote(B)]);
      await abortAtFirstMove(A, B);

      // The queue path: the pair is matched into a casual game and both screens say why.
      const url = queueUrl("5+3", "start", "random");
      await A.goto(url, { timeout: 120_000 });
      await expect(A.getByTestId("queue-screen")).toHaveAttribute("data-state", /^(searching|widened)$/, { timeout: 90_000 });
      await B.goto(url, { timeout: 120_000 });
      await Promise.all([A.waitForURL(/\/game\//, { timeout: 90_000 }), B.waitForURL(/\/game\//, { timeout: 90_000 })]);
      const queued = A.url().split("/").pop()!;
      expect(B.url().split("/").pop()).toBe(queued);
      const qsnap = await pageFetch<{ data: { snapshot: { rated: boolean } } }>(A, `/api/games/${queued}`);
      expect(qsnap.body.data.snapshot.rated, "the queue pairing is casual by the cap").toBe(false);
      await Promise.all([expectInGameNote(A), expectInGameNote(B)]);
      // Nobody moves: the queue game ends by the first-move window (30 s) unless Abort is pressed first; either way it
      // changes nothing.
      const abort = A.locator('[data-testid="abort-button"]:visible, [data-testid="abort-button-bar"]:visible').first();
      if (await abort.isVisible().catch(() => false)) await abort.click().catch(() => undefined);
      for (const p of [A, B]) {
        await expect(p.locator('[data-testid="game-result-title"]:visible').first()).toHaveText("Game aborted", { timeout: 60_000 });
      }
    } finally {
      await ctxA.close();
      await ctxB.close();
    }
  });
});

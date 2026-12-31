// The live-game guard right after a game ends by abandonment (fix-r3, staging 2026-12-04 N1: for ~30 s after A's friend
// game ended because A left, A's `/play?tab=friend` said "You have a game in progress · Return to Game" pointing at an
// older, COMPLETED game, and POST /api/challenges answered 409 already_in_game; ~10 s later it was accepted).
// D (here "L") and E ("M") play a casual friend game (L's link, accepted by M through the real CHL-3), one move each; L closes the tab and
// does not come back. As soon as M's screen says L left (the server's abandonment, real 30 s grace), L opens the Friend
// tab: no banner, Create Challenge Link enabled, and the create answers 201 (no 409 naming any game). Data: the run's
// database (users L, M); the new link is cancelled at the end.
import { ChessBoardHelper } from "../../fixtures/chess-board";
import { clearLiveGames } from "./_lib/queue";
import { createChallenge, expect, gotoOk, pageFetch, test } from "./_lib/challenge";

// The tests share their two members: one after the other (the chromium project runs files fully parallel).
test.describe.configure({ mode: "serial" });

test.describe("live-game guard after an abandonment @p9", () => {
  test.beforeEach(async () => {
    await clearLiveGames(["D", "E"]);
  });
  test.afterEach(async () => {
    await clearLiveGames(["D", "E"]);
  });

  test("the guard is clear the moment the abandoned game ends", async ({ playerD, playerE }, testInfo) => {
    testInfo.setTimeout(240_000);
    const L = playerD.page;
    const M = playerE.page;
    await gotoOk(L, "/home");
    await gotoOk(M, "/home");

    const link = await createChallenge(L, { startFrom: "start", tc: "10+0", color: "white", rated: false });
    const acc = await pageFetch<{ data: { gameRef: string } }>(M, `/api/challenges/${link.code}/accept`, { method: "POST", body: {} });
    expect(acc.status, JSON.stringify(acc.body)).toBe(200);
    const gameRef = acc.body.data.gameRef;
    await Promise.all([gotoOk(L, `/game/${gameRef}`), gotoOk(M, `/game/${gameRef}`)]);

    const [bl, bm] = [new ChessBoardHelper(L), new ChessBoardHelper(M)];
    await Promise.all([bl.waitForBoard().then(() => bl.waitForGameStarted(90_000)), bm.waitForBoard().then(() => bm.waitForGameStarted(90_000))]);
    await bl.waitForTurn("w", 60_000);
    await bl.playValidMove("w");
    await bm.waitForTurn("b", 30_000);
    await bm.playValidMove("b");
    await bl.waitForTurn("w", 30_000);

    // L leaves for good (the tab closes; the context and its session stay).
    const contextL = L.context();
    await L.close();
    await expect(bm.gameResult()).toBeVisible({ timeout: 90_000 });
    await expect(M.locator('[data-testid="game-result"]:visible').first()).toContainText(/left the game/i);

    // At once: L's Friend tab is free and a new link is made.
    const L2 = await contextL.newPage();
    await gotoOk(L2, "/play?tab=friend");
    await expect(L2.locator('[data-testid="play-hub"][data-ready]')).toHaveCount(1, { timeout: 90_000 });
    await expect(L2.getByTestId("hub-live-game")).toHaveCount(0);
    await expect(L2.getByTestId("hub-cta")).toBeEnabled();
    const created = await pageFetch<{ data?: { code: string }; error?: { code: string; details?: unknown } }>(L2, "/api/challenges", {
      method: "POST",
      headers: { "Idempotency-Key": crypto.randomUUID() },
      body: { startFrom: "start", tc: "10+0", color: "random", rated: false },
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const del = await pageFetch(L2, `/api/challenges/${created.body.data!.code}`, { method: "DELETE" });
    expect(del.status).toBe(204);
  });

  // The stale source: a hub page rendered while the game was live, shown again after the game ended without a new
  // server render (Back restores the router's cached payload; a bfcache restore or a saved copy does the same). It must
  // not offer the finished game back: the banner is checked against the game's real state.
  test("a hub page shown again after the game ended does not name the finished game", async ({ playerD, playerE }, testInfo) => {
    testInfo.setTimeout(180_000);
    const L = playerD.page;
    const M = playerE.page;
    await gotoOk(L, "/home");
    await gotoOk(M, "/home");
    const link = await createChallenge(L, { startFrom: "start", tc: "10+0", color: "white", rated: false });
    const acc = await pageFetch<{ data: { gameRef: string } }>(M, `/api/challenges/${link.code}/accept`, { method: "POST", body: {} });
    expect(acc.status, JSON.stringify(acc.body)).toBe(200);
    const gameRef = acc.body.data.gameRef;

    await gotoOk(L, "/play?tab=friend");
    await expect(L.locator('[data-testid="play-hub"][data-ready]')).toHaveCount(1, { timeout: 90_000 });
    await expect(L.getByTestId("hub-live-game-return")).toHaveAttribute("href", `/game/${gameRef}`);
    // An in-app move away, then the game ends (as an abandonment or any other end would).
    await L.locator('[data-testid="nav-item-home"]:visible').first().click();
    await L.waitForURL((u) => u.pathname === "/home", { timeout: 60_000 });
    await clearLiveGames(["D", "E"]);
    await L.goBack();
    await L.waitForURL((u) => u.pathname === "/play", { timeout: 60_000 });
    await expect(L.locator('[data-testid="play-hub"][data-ready]')).toHaveCount(1, { timeout: 90_000 });
    await expect(L.getByTestId("hub-live-game")).toHaveCount(0, { timeout: 15_000 });
    await expect(L.getByTestId("hub-cta")).toBeEnabled();
  });
});

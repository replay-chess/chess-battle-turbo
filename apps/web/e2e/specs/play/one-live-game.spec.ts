// One live game per player (phase-09 plan §4.1 "Game in progress" banner, §8.9 accept, FIX-3 "a player is never in two
// live games"; regression: staging pass 8-9-11 M7). L and M play a friend game (L's link, accepted by M through the
// real CHL-3); L's hub shows "You have a game in progress" with Return to Game and Online is disabled; /play/online
// sends L to the game; L's second, casual link (made before the game) accepted by N is refused (409 already_in_game: N
// sees that L is in another game) and nothing is written; once L's game ends the same link is accepted. Bot games stay
// unlimited (plan: "Unlimited bot games"), so L's Play the Bot still answers 201. Data: the run's database (users L, M, N).
// fix-r2 (staging 2026-12-04 F1): a NEW link while L plays is refused too — the Friend tab shows the banner with Create
// Challenge Link disabled, CHL-1 answers 409 already_in_game + the game, and a hub page rendered before the game started
// turns into the banner on its first click (no link, no 10 s "Creating game…").
import { clearLiveGames } from "./_lib/queue";
import { clickReady, createChallenge, expect, gotoOk, pageFetch, test } from "./_lib/challenge";

test.describe("one live game per player @p9", () => {
  test.beforeEach(async () => {
    await clearLiveGames(["L", "M", "N"]);
  });
  test.afterEach(async () => {
    await clearLiveGames(["L", "M", "N"]);
  });

  test("the hub offers the game back, Online and a second human game are refused, bot games stay open", async ({ playerL, playerM, playerN }, testInfo) => {
    testInfo.setTimeout(240_000);
    const L = playerL.page;
    const M = playerM.page;
    const N = playerN.page;
    await gotoOk(L, "/home");
    await gotoOk(M, "/home");

    const first = await createChallenge(L, { startFrom: "start", tc: "10+0", color: "white", rated: false });
    // L's second (casual) link and a Friend-tab hub page, both made before the game starts.
    const second = await createChallenge(L, { startFrom: "start", tc: "10+0", color: "random", rated: false });
    const staleHub = await L.context().newPage();
    await gotoOk(staleHub, "/play?tab=friend");
    await expect(staleHub.locator('[data-testid="play-hub"][data-ready]')).toHaveCount(1, { timeout: 90_000 });
    await expect(staleHub.getByTestId("hub-live-game")).toHaveCount(0);
    await expect(staleHub.getByTestId("hub-cta")).toBeEnabled();
    const acc = await pageFetch<{ data: { gameRef: string } }>(M, `/api/challenges/${first.code}/accept`, { method: "POST", body: {} });
    expect(acc.status, JSON.stringify(acc.body)).toBe(200);
    const gameRef = acc.body.data.gameRef;

    // The hub: the banner with Return to Game; Find Opponent disabled with the note.
    await gotoOk(L, "/play?tab=online");
    await expect(L.locator('[data-testid="play-hub"][data-ready]')).toHaveCount(1, { timeout: 90_000 });
    const banner = L.getByTestId("hub-live-game");
    await expect(banner).toBeVisible();
    await expect(banner).toContainText("game in progress");
    await expect(L.getByTestId("hub-live-game-return")).toHaveAttribute("href", `/game/${gameRef}`);
    await expect(L.getByTestId("hub-cta")).toBeDisabled();

    // F1: the Friend tab is blocked the same way (banner, Create Challenge Link disabled with the note).
    await gotoOk(L, "/play?tab=friend");
    await expect(L.locator('[data-testid="play-hub"][data-ready]')).toHaveCount(1, { timeout: 90_000 });
    await expect(L.getByTestId("hub-live-game")).toBeVisible();
    await expect(L.getByTestId("hub-cta")).toBeDisabled();
    await expect(L.getByTestId("hub-cta-note")).toHaveText("Finish your current game first.");
    // F1: CHL-1 itself refuses (409 already_in_game + the game); nothing is written (challenges.contract.int.test.ts).
    const refusedCreate = await pageFetch<{ error: { code: string; message: string; details: Record<string, unknown> } }>(L, "/api/challenges", {
      method: "POST",
      headers: { "Idempotency-Key": crypto.randomUUID() },
      body: { startFrom: "start", tc: "10+0", color: "random", rated: false },
    });
    expect(refusedCreate.status, JSON.stringify(refusedCreate.body)).toBe(409);
    expect(refusedCreate.body.error.details).toEqual({ reason: "already_in_game", gameRef });
    expect(refusedCreate.body.error.message).toBe("Finish your current game first.");
    // F1 / fix-r3 follow-up: the hub page rendered before the game shows the banner by itself (challenge:accepted on the
    // creator's user room), with no click and no navigation; Create Challenge Link is blocked.
    await expect(staleHub.getByTestId("hub-live-game")).toBeVisible({ timeout: 10_000 });
    await expect(staleHub.getByTestId("hub-live-game-return")).toHaveAttribute("href", `/game/${gameRef}`);
    await expect(staleHub.getByTestId("hub-cta")).toBeDisabled();
    await expect(staleHub).toHaveURL(/\/play(\?|$)/);
    await staleHub.close();

    // fix-r6 (staging 6065f6db M1; owner undecided whether to block): Play the Bot stays enabled but says what the live
    // game is doing, with the banner's Return to Game still there.
    await gotoOk(L, "/play?tab=bot");
    await expect(L.locator('[data-testid="play-hub"][data-ready]')).toHaveCount(1, { timeout: 90_000 });
    await expect(L.getByTestId("hub-cta")).toBeEnabled();
    await expect(L.getByTestId("hub-cta-note")).toHaveText(/^You’re still in a game against .+: its clock keeps running\.$/);
    await expect(L.getByTestId("hub-cta-note")).toBeVisible();
    await expect(L.getByTestId("hub-live-game-return")).toBeVisible();
    await expect(L.getByTestId("hub-live-game-return")).toHaveAttribute("href", `/game/${gameRef}`);

    // The queue page sends a busy member to the game.
    await L.goto("/play/online?tc=5%2B3&pos=start&color=random", { timeout: 120_000 });
    await L.waitForURL((u) => u.pathname === `/game/${gameRef}`, { timeout: 60_000 });

    // The second (casual) link of L, accepted by N while L plays: refused, nothing written.
    await gotoOk(N, `/join/${second.code}`);
    await expect(N.getByTestId("challenge-accept-page")).toHaveAttribute("data-state", "default");
    await clickReady(N, "challenge-accept");
    const refused = N.getByTestId("challenge-in-game");
    await expect(refused).toBeVisible({ timeout: 30_000 });
    await expect(refused).toContainText("is in another game right now");
    await expect(N).toHaveURL(new RegExp(`/join/${second.code}$`));
    const pub = await pageFetch<{ data: { status: string } }>(N, `/api/challenges/${second.code}`);
    expect(pub.body.data.status).toBe("open");

    // Bot games never block (plan §4.1 Bot tab: "Unlimited bot games").
    const bot = await pageFetch(L, "/api/games", {
      method: "POST",
      headers: { "Idempotency-Key": crypto.randomUUID() },
      body: { mode: "BOT", color: "w", botElo: 1200, tc: { initialSeconds: 600, incrementSeconds: 0 } },
    });
    expect(bot.status, JSON.stringify(bot.body)).toBe(201);

    // L's game ends: the same link is accepted.
    await clearLiveGames(["L", "M"]);
    const ok = await pageFetch<{ data: { gameRef: string } }>(N, `/api/challenges/${second.code}/accept`, { method: "POST", body: {} });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
  });
});

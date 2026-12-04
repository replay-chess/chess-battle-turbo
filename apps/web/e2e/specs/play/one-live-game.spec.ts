// One live game per player (phase-09 plan §4.1 "Game in progress" banner, §8.9 accept, FIX-3 "a player is never in two
// live games"; regression: staging pass 8-9-11 M7). L and M play a friend game (L's link, accepted by M through the
// real CHL-3); L's hub shows "You have a game in progress" with Return to Game and Online is disabled; /play/online
// sends L to the game; L's second, casual link accepted by N is refused (409 already_in_game: N sees that L is in
// another game) and nothing is written; once L's game ends the same link is accepted. Bot games stay unlimited (plan:
// "Unlimited bot games"), so L's Play the Bot still answers 201. Data: the run's database (users L, M, N).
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

    // The queue page sends a busy member to the game.
    await L.goto("/play/online?tc=5%2B3&pos=start&color=random", { timeout: 120_000 });
    await L.waitForURL((u) => u.pathname === `/game/${gameRef}`, { timeout: 60_000 });

    // A second (casual) link of L, accepted by N while L plays: refused, nothing written.
    const second = await createChallenge(L, { startFrom: "start", tc: "10+0", color: "random", rated: false });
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

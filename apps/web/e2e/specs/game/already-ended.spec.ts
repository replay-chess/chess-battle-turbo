// already_ended (phase-02 plan 4.3, 12.6): a finished game (G-ENDED, the main line to mate with a stored PGN) opens on
// the result with the "already ended" note and an Analyse link (the review with review-v3 on); the PGN route serves it to a player, `no-store`.
import { expect, test } from "../../fixtures/games";
import { gameTags, p2 } from "./tags";

test.describe("already ended", { tag: p2("@local-only") }, () => {
  test("opening a finished game", { tag: gameTags("state", ["already_ended"]) }, async ({ seat, seedGame }) => {
    const a = await seat("F");
    const b = await seat("G");
    // Ended ten minutes ago: older than ALREADY_ENDED_AFTER_MS (2 min), so the screen says it ended earlier.
    const g = await seedGame("G-ENDED", a, b, { endedMinutesAgo: 10 });
    await a.open(g.ref);
    await a.waitPhase("already_ended");
    await expect(a.page.getByTestId("zone-ended")).toBeVisible();
    // regression: already-ended-review-link — with review-v3 on (the e2e default) Analyse opens the P3 review, not
    // the legacy /analysis page, and names its source for review_opened.
    await expect(a.page.getByTestId("ended-review").filter({ visible: true })).toHaveAttribute("href", `/review/${g.ref}?from=game_over`);

    // fix-r6 (coach run 8: after a reload "This game has already ended" had no way to play again): a friend game opened
    // later offers a new challenge with the same settings, colours swapped (never a Rematch the server would refuse).
    const again = a.page.getByTestId("ended-new-challenge").filter({ visible: true });
    await expect(again).toBeVisible();
    await expect(again).toHaveText(/New Challenge with .+/);
    await expect(a.page.getByTestId("rematch-button")).toHaveCount(0);
    // fix-r8 A5: with play-hub-v3 off there is no challenge API (CHL-1 answers 404), so the button is the legacy /play
    // link (its friend game), never a create that can only fail with "Couldn't create the challenge".
    const hubOn = /(?:^|,)\s*play-hub-v3:on\b/.test(process.env.FLAGS_OVERRIDE ?? "") || process.env.E2E_PLAY_HUB_V3 === "on";
    if (!hubOn) {
      const creates: string[] = [];
      a.page.on("request", (r) => {
        if (r.method() === "POST" && new URL(r.url()).pathname === "/api/challenges") creates.push(r.url());
      });
      await expect(again).toHaveAttribute("href", "/play");
      await again.click();
      await expect(a.page).toHaveURL(/\/play(\?|$)/, { timeout: 60_000 });
      await expect(a.page.getByTestId("ended-new-challenge-error")).toHaveCount(0);
      expect(creates, "no challenge create with the hub off").toEqual([]);
      await a.open(g.ref);
      await a.waitPhase("already_ended");
    }

    const pgn = await a.page.request.get(`/api/games/${g.ref}/pgn`);
    expect(pgn.status()).toBe(200);
    expect(pgn.headers()["cache-control"]).toContain("no-store");
    expect(await pgn.text()).toContain("%clk");
  });
});

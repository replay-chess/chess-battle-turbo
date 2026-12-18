// A Rematch pressed after the offer window (fix-r6; coach run 8 "Rated play": pressed 3.5 minutes after the end, the
// button said "Rematch offered" and the opponent got nothing; after a reload "This game has already ended" with no
// way to play again). On the fast fixture socket the window (the ended session's retention) is 5 s:
//   - pressed after it, the server answers `expired`: the offerer's card says the window has closed and offers
//     "New Challenge with <name>" instead; the opponent hears nothing;
//   - that button creates a friend challenge with the same clock, the colours swapped, and opens its share page.
// Also (fix-r6 item 2): a rematch prompt's countdown never shows a number above the offer's real time left (it showed
// "1:12" for one frame before "0:30": the first render used the page-load snapshot time).
import { byColor, startSeeded, test, expect, type Seat } from "../../fixtures/games";
import { clearLiveGames } from "../play/_lib/queue";
import { pageFetch } from "../play/_lib/challenge";
import { gameTags, p2 } from "./tags";

test.use({ socketKind: "fast" });

async function finishedGame(seat: (l: string) => Promise<Seat>, seedGame: (n: "G-THREEFOLD", w: Seat, b: Seat) => Promise<{ ref: string }>) {
  const a = await seat("K");
  const b = await seat("L");
  const g = await seedGame("G-THREEFOLD", a, b);
  await startSeeded(a, b, g.ref);
  const s = await byColor(a, b);
  await s.w.move("e2e4");
  await s.b.move("e7e5");
  await s.w.waitPly(2);
  await s.b.board.resign();
  await s.w.waitPhase("over_resign_win");
  return { s, ref: g.ref };
}

// @p9: "New Challenge with <name>" creates through CHL-1 (POST /api/challenges), which exists only with play-hub-v3 on; with
// the flag off the button is the legacy /play link (fix-r8 A5, already-ended.spec.ts).
test.describe("rematch after the window", { tag: p2("@local-only", "@p9") }, () => {
  test.beforeEach(async () => {
    await clearLiveGames(["K", "L"]);
  });
  test.afterEach(async () => {
    await clearLiveGames(["K", "L"]);
  });

  test("a late Rematch is refused with a reason and becomes a new challenge, colours swapped", { tag: gameTags("state", ["over_rematch_expired"]) }, async ({ seat, seedGame }) => {
    test.setTimeout(180_000);
    const { s } = await finishedGame(seat, seedGame);
    await s.b.page.evaluate(() => {
      (window as unknown as { __offerBars: number }).__offerBars = 0;
      new MutationObserver(() => {
        if (document.querySelector("[data-testid='rematch-offer-bar']")) (window as unknown as { __offerBars: number }).__offerBars++;
      }).observe(document.body, { childList: true, subtree: true });
    });
    // Past the fast profile's 5 s window (the session is evicted on the next 1 s sweep).
    await s.w.page.waitForTimeout(7_000);
    const rematch = s.w.page.getByTestId("rematch-button");
    // The client cannot see the server's eviction: Rematch is still offered, and the server's answer decides.
    await expect(rematch).toBeVisible();
    await rematch.click();
    await expect(s.w.page.getByTestId("game-toast")).toContainText(/The rematch window has closed\. Start a new challenge with .+ instead\./);
    // Never a false "offered", and the card offers the new challenge.
    await expect(s.w.page.getByTestId("rematch-sent-bar")).toHaveCount(0);
    const fresh = s.w.page.getByTestId("new-challenge").filter({ visible: true }).first();
    await expect(fresh).toBeVisible();
    await expect(fresh).toHaveText(/New Challenge with .+/);
    await expect(s.w.page.getByTestId("rematch-button")).toHaveCount(0);
    expect(await s.b.page.evaluate(() => (window as unknown as { __offerBars: number }).__offerBars), "the opponent got no offer").toBe(0);

    await fresh.click();
    await s.w.page.waitForURL(/\/play\/friend\/[A-Z0-9]+/, { timeout: 60_000 });
    const code = new URL(s.w.page.url()).pathname.split("/").pop()!;
    const chl = await pageFetch<{ data: { creatorColor: string; tc: { preset: string }; startFrom: string } }>(s.w.page, `/api/challenges/${code}`);
    expect(chl.status, JSON.stringify(chl.body)).toBe(200);
    // White before, so the new challenge has its creator on Black; the seeded G-THREEFOLD clock, the standard start.
    expect(chl.body.data.creatorColor).toBe("black");
    expect(chl.body.data.startFrom).toBe("start");
    await pageFetch(s.w.page, `/api/challenges/${code}`, { method: "DELETE" });
  });

  test("the rematch prompt's countdown never starts above the offer's time left", { tag: gameTags("state", ["over_rematch_received"]) }, async ({ seat, seedGame }) => {
    test.setTimeout(120_000);
    const { s } = await finishedGame(seat, seedGame);
    await s.b.page.evaluate(() => {
      const seen: string[] = [];
      (window as unknown as { __cd: string[] }).__cd = seen;
      new MutationObserver(() => {
        const t = document.querySelector("[data-testid='rematch-offer-bar'] .g-mono")?.textContent;
        if (t) seen.push(t);
      }).observe(document.body, { childList: true, subtree: true, characterData: true });
    });
    await s.w.page.getByTestId("rematch-button").click();
    await s.b.waitPhase("over_rematch_received");
    const seen = await s.b.page.evaluate(() => (window as unknown as { __cd: string[] }).__cd);
    const secs = seen.map((t) => {
      const m = /(\d+):(\d{2})/.exec(t);
      return m ? Number(m[1]) * 60 + Number(m[2]) : -1;
    });
    expect(secs.length).toBeGreaterThan(0);
    // The fast socket's offer lives 3 s: nothing above it, from the first frame on.
    expect(Math.max(...secs), JSON.stringify(seen)).toBeLessThanOrEqual(3);
  });
});

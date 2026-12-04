// The pair cap, told on friend challenges (fix-r3, staging 2026-12-04: the challenge card said "CHALLENGE · BLITZ 5+3 ·
// RATED" and the game came out casual, because the pair had already finished PAIR_RATED_CAP (3) rated games in 24 h;
// the queue's match-found card already said so). Two pool members leased as `ratings-fresh` (no ratings, no games, the
// pair cap at 0; shared letters' ratings are never moved, which would push them out of each other's queue window):
//   - three rated links from A, each accepted by B: the card reads "rated" with no note, the game is rated; one move each
//     and A resigns (a finished rated game: it counts);
//   - the fourth link: B's card reads "casual" with "Casual: you've played 3 rated games with them today.", the accept
//     answers a casual game, and BOTH game screens show the same note. The last game ends by Abort.
// Data: the run's database; the pool rows are reset by the persona lease; games through the real CHL-1/CHL-3 routes and
// the e2e socket server.
import { signIn } from "../../fixtures/auth";
import { dbFixtureUnavailable, endStaleLiveGames } from "../../fixtures/db";
import { leasePersona } from "../../fixtures/lease";
import { poolEmail, poolSlot } from "../../fixtures/users";
import { abortAtFirstMove, clickReady, createChallenge, expect, gotoOk, pageFetch, playOutAndResign, test } from "./_lib/challenge";

test.describe.configure({ mode: "serial" });

const NOTE = "Casual: you’ve played 3 rated games with them today.";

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
        await expect(A.getByTestId("game-pair-cap")).toHaveCount(0);
        await playOutAndResign(A, B, "a");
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
      for (const p of [A, B]) {
        await expect(p.getByTestId("game-pair-cap")).toHaveCount(1, { timeout: 60_000 });
        await expect(p.getByText(NOTE).first()).toBeVisible({ timeout: 15_000 });
      }
      await abortAtFirstMove(A, B);
    } finally {
      await ctxA.close();
      await ctxB.close();
    }
  });
});

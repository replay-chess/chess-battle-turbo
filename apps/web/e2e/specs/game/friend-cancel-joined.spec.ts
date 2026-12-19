// fix-r13 item 3 (staging 6707e9a3): the creator's waiting game, the friend joins through the link from a client whose
// socket never connects. "Cancel Challenge" got 409 already_started, yet the page went to /play as if it had worked, and
// the game stayed in progress with the creator nowhere near it. Now a refused cancel stays on the game and says the friend
// joined (the game starts when they connect; the stale sweep ends it if they never do), and a creator who opens the game
// after the friend joined is told so instead of being offered a cancel the server refuses.
// Data: seats A and B; the legacy friend create and join (`POST /api/chess/create-game`, `/api/chess/join`) as the
// tester's clients made them; B never opens a socket.
import { dbFixtureUnavailable, endStaleLiveGames } from "../../fixtures/db";
import { createFriendGame, expect, test } from "../../fixtures/games";
import { p2 } from "./tags";

test.describe("friend game: cancel after the friend joined", { tag: p2("@local-only") }, () => {
  test("a refused Cancel Challenge stays on the game and says the friend joined; reopened, no cancel is offered", async ({ seat }) => {
    test.setTimeout(240_000);
    const a = await seat("A");
    const b = await seat("B");
    // The game this test leaves in progress (B never connects) is ended here before and after.
    if (!dbFixtureUnavailable()) await endStaleLiveGames([process.env.E2E_USER_A_EMAIL!, process.env.E2E_USER_B_EMAIL!]);
    const ref = await createFriendGame(a, { incrementSeconds: 0 });
    test.info().attach("ref", { body: ref });
    await a.open(ref);
    await a.waitPhase("waiting", 120_000);
    await expect(a.byTestId("cancel-challenge")).toBeVisible();

    // B joins through the web only (no socket, as the tester's client that could not connect).
    const joined = await b.page.request.post("/api/chess/join", { data: { gameReferenceId: ref } });
    expect(joined.status(), await joined.text()).toBeLessThan(300);

    const answers: number[] = [];
    a.page.on("response", (r) => {
      if (new URL(r.url()).pathname === "/api/chess/cancel-game") answers.push(r.status());
    });
    await a.byTestId("cancel-challenge").click();
    await expect.poll(() => answers, { timeout: 30_000 }).toEqual([409]);
    await expect(a.page.getByTestId("waiting-joined").filter({ visible: true })).toContainText("has joined");
    await expect(a.page, "a refused cancel stays on the game").toHaveURL(new RegExp(`/game/${ref}$`));
    await a.page.waitForTimeout(1_000);
    await expect(a.page).toHaveURL(new RegExp(`/game/${ref}$`));

    // Reopened (the socket re-reads an empty seat at most every 5 s): the seated creator's join re-reads the seats, so
    // the friend is named and no cancel is offered.
    await a.page.waitForTimeout(5_500);
    await a.open(ref);
    await a.waitPhase("waiting", 60_000);
    await expect(a.page.getByTestId("waiting-joined").filter({ visible: true })).toContainText("has joined", { timeout: 30_000 });
    await expect(a.byTestId("cancel-challenge")).toHaveCount(0);
    if (!dbFixtureUnavailable()) await endStaleLiveGames([process.env.E2E_USER_A_EMAIL!, process.env.E2E_USER_B_EMAIL!]);
  });
});

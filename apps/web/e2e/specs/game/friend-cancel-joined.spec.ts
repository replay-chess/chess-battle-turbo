// fix-r13 item 3 (staging 6707e9a3): the creator's waiting game, the friend joins through the link from a client whose
// socket never connects. "Cancel Challenge" got 409 already_started, yet the page went to /play as if it had worked, and
// the game stayed in progress with the creator nowhere near it.
// fix-r14 item 2 (staging 0492a43f): (a) such a game was still IN_PROGRESS four days later (the stale sweep skipped games
// the socket held, ran at boot only after the restore had put every recent game in memory, and otherwise only after an
// unrelated finish); (b) the creator's screen said "<name> has joined" under "Send this link…", the link, Copy, and "Not
// joined yet" on the friend's bar. Now the open page learns of the join at once and shows one state (joined, waiting for
// them to connect, the automatic cancel time; no link, no cancel), and the game is cancelled at that time if they never
// connect.
// Data: seats A and B; the legacy friend create and join (`POST /api/chess/create-game`, `/api/chess/join`) as the
// tester's clients made them; B never opens a socket.
import { backdateLastMove, dbFixtureUnavailable, endStaleLiveGames, gameStatusOf } from "../../fixtures/db";
import { createFriendGame, expect, test } from "../../fixtures/games";
import { p2 } from "./tags";

const STALE_ABORT_MS = 30 * 60 * 1000;

test.describe("friend game: the friend joined but never connected", { tag: p2("@local-only") }, () => {
  test("the creator's open page shows one joined state with the cancel time; the server refuses a cancel; reopened, the same", async ({ seat }) => {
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
    await expect(a.byTestId("copy-challenge-link")).toBeVisible();

    // B joins through the web only (no socket, as the tester's client that could not connect).
    const joined = await b.page.request.post("/api/chess/join", { data: { gameReferenceId: ref } });
    expect(joined.status(), await joined.text()).toBeLessThan(300);

    // A's open page learns of it by itself: one state.
    const expectJoinedState = async () => {
      const zone = a.page.getByTestId("zone-waiting").filter({ visible: true });
      await expect(zone).toHaveAttribute("data-joined", "true", { timeout: 30_000 });
      await expect(zone).toContainText(/Waiting for .+ to connect/);
      await expect(a.page.getByTestId("waiting-joined").filter({ visible: true })).toContainText(/has joined\. The game starts when they connect\. If they haven't connected by \d{1,2}:\d{2}/);
      await expect(a.byTestId("copy-challenge-link")).toHaveCount(0);
      await expect(a.byTestId("cancel-challenge")).toHaveCount(0);
      await expect(zone).not.toContainText("Send this link");
      await expect(a.page.getByTestId("player-sub-top").filter({ visible: true })).toHaveText("Joined · not connected yet");
      // fix-r15: no game yet, so nothing to offer a draw in.
      await expect(a.page.locator('[data-testid^="offer-draw-button"]')).toHaveCount(0);
    };
    await expectJoinedState();

    // The server refuses a cancel now (409 already_started), and the page stays on the game.
    const refused = await a.page.request.post("/api/chess/cancel-game", { data: { gameReferenceId: ref } });
    expect(refused.status()).toBe(409);
    await expect(a.page, "the creator stays on the game").toHaveURL(new RegExp(`/game/${ref}$`));

    // Reopened: the same state.
    await a.open(ref);
    await a.waitPhase("waiting", 60_000);
    await expectJoinedState();
    if (!dbFixtureUnavailable()) await endStaleLiveGames([process.env.E2E_USER_A_EMAIL!, process.env.E2E_USER_B_EMAIL!]);
  });

  test("a joined friend game nobody connects to is cancelled 30 minutes after the join, by the socket, and the creator sees it end", async ({ seat }) => {
    test.skip(Boolean(dbFixtureUnavailable()), "moves the join time back in the local database");
    test.setTimeout(240_000);
    const a = await seat("A");
    const b = await seat("B");
    await endStaleLiveGames([process.env.E2E_USER_A_EMAIL!, process.env.E2E_USER_B_EMAIL!]);
    const ref = await createFriendGame(a, { incrementSeconds: 0 });
    test.info().attach("ref", { body: ref });
    const joined = await b.page.request.post("/api/chess/join", { data: { gameReferenceId: ref } });
    expect(joined.status(), await joined.text()).toBeLessThan(300);
    // As if B had joined 29 min 40 s ago: 20 s are left before the stale rule cancels it.
    expect(await backdateLastMove(ref, STALE_ABORT_MS - 20_000)).toBe(1);
    await a.open(ref);
    await a.waitPhase("waiting", 60_000);
    await expect(a.page.getByTestId("waiting-joined").filter({ visible: true })).toContainText("If they haven't connected by", { timeout: 30_000 });
    await a.waitPhase(/^(ended|over_)/, 60_000);
    await expect.poll(() => gameStatusOf(ref), { timeout: 30_000 }).toEqual({ status: "ABORTED", abortedBy: "stale" });
    // fix-r15 (staging 179a75a8: "Game aborted · No first move within 30 s · New Game"): the designed Cancelled card with
    // the true reason, live, after a reload, and on the friend's side.
    // fix-r16 item 6 (tester pass 1a2bc824): New Link only for the creator; the friend who joined gets Back to Play.
    const expectCancelled = async (who: typeof a, reason: RegExp, creator = true) => {
      const card = who.page.getByTestId("game-result").filter({ visible: true });
      await expect(card.getByTestId("game-result-title")).toHaveText("Challenge cancelled", { timeout: 30_000 });
      await expect(card.getByTestId("game-result-method")).toHaveText(reason);
      await expect(card).toContainText("Cancelled");
      await expect(card).not.toContainText("No first move");
      if (creator) await expect(card.getByTestId("cancelled-new-link")).toBeVisible();
      else await expect(card.getByTestId("cancelled-new-link")).toHaveCount(0);
      await expect(card.getByTestId("cancelled-back-to-play")).toHaveAttribute("href", /^\/play(\?tab=friend)?$/);
      await expect(card.getByTestId("aborted-new-game")).toHaveCount(0);
    };
    await expectCancelled(a, /joined but never connected, so it was cancelled after 30 minutes · not rated$/);
    await a.page.reload();
    await expectCancelled(a, /joined but never connected, so it was cancelled after 30 minutes · not rated$/);
    await expect(a.page.getByTestId("game-result-method").filter({ visible: true })).not.toHaveText(/^You joined/);
    await b.open(ref);
    await expectCancelled(b, /^You joined but never connected, so it was cancelled after 30 minutes · not rated$/, false);
  });
});

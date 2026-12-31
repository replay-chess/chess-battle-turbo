// Friend challenge, end to end (phase-09 plan §1.3 steps 6–7, §12.4 `challenge.spec.ts`): H creates (start, 3+2, Black,
// rated) → share page; Copy puts the /join link on the clipboard; I opens it → default → Accept; both land on the same
// game and H plays Black; H's share page navigates within 2 s of the accept (socket, no polling); I re-opening the link
// goes to the game; H's own link → own_link; a cancelled link → unavailable for I; I declines a fourth → H's toast,
// the link stays open. Data: the run's database (users H and I, rows written by the real routes, the game by the real
// accept and played on the e2e socket server).
import { abortAtFirstMove, clickReady, createChallenge, expect, gotoOk, test, viewerRef } from "./_lib/challenge";
import { recordClientTelemetry } from "../../fixtures/games";
import { signIn } from "../../fixtures/auth";
import { challengeRow, dbFixtureUnavailable, endStaleLiveGames } from "../../fixtures/db";

test.describe("challenge @smoke @p9", () => {
  // An interrupted earlier run can leave H or I in a live game, and an accept then (rightly) answers already_in_game.
  test.beforeEach(async () => {
    if (!dbFixtureUnavailable()) await endStaleLiveGames([process.env.E2E_USER_H_EMAIL!, process.env.E2E_USER_I_EMAIL!]);
  });

  test(
    "create → copy → accept → both in the game; the creator's page follows within 2 s",
    {
      tag: [
        "@state:V3ChallengeShare.waiting",
        "@state:V3ChallengeShare.copied",
        "@state:V3ChallengeAccept.default",
        "@state:V3ChallengeAccept.joining",
        "@state:V3ChallengeAcceptGuest.already_started",
        "@state:V3ChallengeAccept.already_started",
      ],
    },
    async ({ browser, browserName, page, playerH, playerA, telemetry, _telemetryRecorder }, testInfo) => {
    testInfo.setTimeout(360_000);
    const H = playerH.page;
    // I on the fixture's own page: its context carries the client telemetry sink.
    await signIn(page, process.env.E2E_USER_I_EMAIL!, process.env.E2E_USER_I_PASSWORD!);
    const I = page;
    // WebKit knows only `clipboard-read` (writing needs no grant there); Chromium needs both.
    await playerH.context.grantPermissions(browserName === "chromium" ? ["clipboard-read", "clipboard-write"] : ["clipboard-read"]);
    await playerH.context.addInitScript(() => {
      Object.defineProperty(navigator, "share", { value: async () => undefined, configurable: true });
    });
    // The creator's client events (Copy) go to the test's recorder too, so they are asserted and PII-audited.
    await recordClientTelemetry(playerH.context, [_telemetryRecorder.client]);

    const { code, url } = await createChallenge(H, { startFrom: "start", tc: "3+2", color: "black", rated: true });
    telemetry.forbid(code);
    await gotoOk(H, `/play/friend/${code}`);
    const share = H.getByTestId("challenge-share");
    await expect(share).toHaveAttribute("data-state", "waiting");
    await expect(H.getByTestId("challenge-eyebrow")).toHaveText("Friend game · Blitz 3+2 · rated · from the start");
    await expect(H.getByTestId("challenge-link")).toHaveValue(url);
    // Share… (the OS sheet) renders only where navigator.share exists, with its own test id: the screen's root is
    // `challenge-share` (verify-1 B1: one id on both made the locator ambiguous on WebKit). The OS sheet is an outside
    // party: H's context stands in for it with a navigator.share that resolves (set before the page loaded), so the
    // button renders on every project and its event is asserted (verify-1 plan minor 5).
    await expect(H.getByTestId("challenge-share-native")).toBeVisible();
    await clickReady(H, "challenge-share-native");
    await telemetry.expect("challenge_shared", { method: "native" }, { source: "client", count: 1 });
    // The QR code is drawn after hydration (uqr is imported on mount): the page is interactive from then on.
    await expect(H.getByTestId("challenge-qr")).toHaveAttribute("data-ready", "", { timeout: 30_000 });
    await clickReady(H, "challenge-copy");
    await expect(H.getByTestId("challenge-copied")).toContainText("Link copied");
    await expect(share).toHaveAttribute("data-state", "copied");
    // The copied text itself: Linux WebKit (CI's webkit-iphone) refuses navigator.clipboard.readText() even with the
    // clipboard-read grant (NotAllowedError, CI run 51739328910); the copied state and its event are checked on both.
    if (browserName !== "webkit") expect(await H.evaluate(() => navigator.clipboard.readText())).toBe(url);
    await telemetry.expect("challenge_link_copied", {}, { source: "client", count: 1 });

    await gotoOk(I, `/join/${code}`);
    await expect(I.getByTestId("challenge-accept-page")).toHaveAttribute("data-state", "default");
    await expect(I.getByRole("heading", { level: 1 })).toContainText("challenges you");
    await expect(I.getByText("You play White", { exact: true })).toBeVisible();
    // Opened by address (no referrer): from outside, so focus is on Accept (§4.5; verify-2 UI #8).
    await expect(I.getByTestId("challenge-accept")).toBeFocused();
    // The share page hears the accept over its socket: it is connected and in the user room before I accepts.
    await expect(share).toHaveAttribute("data-socket", "live", { timeout: 60_000 });
    // H's share page records when it flips to `joined` (the socket event; it navigates to the game 1 s later).
    await H.evaluate(() => {
      const el = document.querySelector('[data-testid="challenge-share"]')!;
      new MutationObserver(() => {
        if (el.getAttribute("data-state") === "joined") (window as unknown as { __joinedAt?: number }).__joinedAt ??= Date.now();
      }).observe(el, { attributes: true, attributeFilter: ["data-state"] });
    });
    const answer = I.waitForResponse((r) => r.url().endsWith(`/api/challenges/${code}/accept`) && r.request().method() === "POST");
    await clickReady(I, "challenge-accept");
    expect((await answer).status()).toBe(200);
    const acceptedAt = Date.now();
    await expect.poll(() => H.evaluate(() => (window as unknown as { __joinedAt?: number }).__joinedAt ?? null), { timeout: 5_000 }).not.toBeNull();
    const joinedAt = (await H.evaluate(() => (window as unknown as { __joinedAt?: number }).__joinedAt))!;
    expect(joinedAt - acceptedAt, "the share page flips to joined within 2 s of the accept").toBeLessThan(2_000);
    await I.waitForURL(/\/game\/c[a-z0-9]+/, { timeout: 60_000 });
    await H.waitForURL(/\/game\/c[a-z0-9]+/, { timeout: 60_000 });
    expect(new URL(H.url()).pathname).toBe(new URL(I.url()).pathname);
    if (!dbFixtureUnavailable()) {
      const row = await challengeRow(code);
      expect(row?.status).toBe("ACCEPTED");
      expect(row?.blackEmail?.toLowerCase()).toBe(process.env.E2E_USER_H_EMAIL?.toLowerCase());
    }
    await telemetry.expect("challenge_viewed", { signed_in: true, member: true, state: "default" }, { source: "client" });
    await telemetry.expect("challenge_accept_clicked", {}, { source: "client" });
    // Server events of CHL-3, exactly once, under the accepter's ref (§10.2).
    const iRef = await viewerRef(I);
    await telemetry.expect("challenge_accepted", {}, { source: "server", distinctId: iRef, count: 1 });
    await telemetry.expect("game_created", { mode: "friend", rated: true, pool: "blitz", source: "challenge" }, { source: "server", distinctId: iRef, count: 1 });

    // I re-opens the link → the game.
    const gamePath = new URL(I.url()).pathname;
    await gotoOk(I, `/join/${code}`);
    await I.waitForURL(`**${gamePath}`);
    // Anyone else: "Someone Else Joined First" (a guest gets Sign In instead of Watch the Game).
    const guest = await browser.newContext();
    try {
      const g = await guest.newPage();
      // A segment that is neither a code nor a game link: HTTP 404 with the segment's own card and title, not the
      // site-wide 404 (verify-1 UI #2, #11).
      const bad = await g.goto("/join/nosuch12");
      expect(bad?.status()).toBe(404);
      await expect(g.getByTestId("challenge-unavailable")).toBeVisible();
      await expect(g).toHaveTitle("This Game Doesn’t Exist | ReplayChess");
      // The same screen and chrome as an unknown well-formed code: the guest header, and Find Another Game → `/`
      // (§4.6 guest variant; verify-2 UI #1).
      await expect(g.getByTestId("challenge-accept-page")).toHaveAttribute("data-state", "unavailable");
      await expect(g.getByTestId("marketing-header")).toBeVisible();
      await expect(g.getByRole("link", { name: "Find Another Game" })).toHaveAttribute("href", "/");
      await gotoOk(g, `/join/${code}`);
      await expect(g.getByTestId("challenge-accept-page")).toHaveAttribute("data-state", "already_started");
      await expect(g.getByTestId("challenge-watch")).toHaveCount(0);
    } finally {
      await guest.close();
    }
    // A signed-in member who is neither player: `already_started`, with Watch the Game (FRIEND games are watchable).
    // Its click event is asserted through the sink and audited for the code (verify-1 plan minor 5).
    await recordClientTelemetry(playerA.context, [_telemetryRecorder.client]);
    await gotoOk(playerA.page, `/join/${code}`);
    await expect(playerA.page.getByTestId("challenge-accept-page")).toHaveAttribute("data-state", "already_started");
    await expect(playerA.page.getByTestId("challenge-watch")).toBeVisible();
    await clickReady(playerA.page, "challenge-watch");
    await playerA.page.waitForURL(new RegExp(`/game/`), { timeout: 60_000 });
    await telemetry.expect("challenge_watch_clicked", {}, { source: "client", count: 1 });
    // The game ends by Abort: H and I are shared letters, so their ratings and pair cap stay as they were (§12.4). A
    // rated challenge played to resignation runs on a leased pair in ratings.spec.
    await abortAtFirstMove(I, H);
  },
  );

  test(
    "own link, cancelled link, and a decline that keeps the link open",
    { tag: ["@state:V3ChallengeAccept.own_link", "@state:V3ChallengeAccept.unavailable", "@state:V3ChallengeAcceptGuest.unavailable", "@state:V3ChallengeShare.cancelled"] },
    async ({ browser, playerH, playerI, telemetry, _telemetryRecorder }, testInfo) => {
    testInfo.setTimeout(300_000);
    const H = playerH.page;
    const I = playerI.page;
    await recordClientTelemetry(playerH.context, [_telemetryRecorder.client]);
    await recordClientTelemetry(playerI.context, [_telemetryRecorder.client]);
    const own = await createChallenge(H, { startFrom: "start", tc: "5+3", color: "random", rated: true });
    telemetry.forbid(own.code);
    await gotoOk(H, `/join/${own.code}`);
    await expect(H.getByTestId("challenge-accept-page")).toHaveAttribute("data-state", "own_link");
    await expect(H.getByTestId("challenge-own")).toContainText("Share This Link With a Friend");
    // regression: staging m16 — the creator showed as both players. The other seat is the friend who has not joined.
    await expect(H.getByTestId("challenge-bar-creator")).toContainText("Your friend");
    await expect(H.getByTestId("challenge-bar-creator")).toContainText("joins from your link");
    await expect(H.getByTestId("challenge-bar-you")).not.toContainText("Your friend");

    // Cancelled → unavailable for the invitee.
    await gotoOk(H, `/play/friend/${own.code}`);
    await clickReady(H, "challenge-cancel");
    await expect(H.getByTestId("challenge-share")).toHaveAttribute("data-state", "cancelled", { timeout: 30_000 });
    // fix-r14 item 2c: the design (phase-09 plan, V3ChallengeShare `cancelled`): the creator stays on the share page with
    // the Cancelled card, New Link and Back to Play (to the Friend tab); a cancel does not leave for /play.
    await expect(H).toHaveURL(new RegExp(`/play/friend/${own.code}$`));
    const card = H.getByTestId("challenge-share");
    await expect(card).toContainText("Cancelled");
    await expect(card).toContainText("The link no longer works.");
    await expect(card.getByRole("button", { name: "New Link" })).toBeVisible();
    await expect(card.getByRole("link", { name: "Back to Play" })).toHaveAttribute("href", "/play?tab=friend");
    await telemetry.expect("challenge_cancelled", {}, { source: "client", count: 1 });
    await gotoOk(I, `/join/${own.code}`);
    await expect(I.getByTestId("challenge-accept-page")).toHaveAttribute("data-state", "unavailable");
    await expect(I.getByTestId("challenge-unavailable")).toContainText("This Game Doesn't Exist");
    // fix-r3 (staging 2026-12-04 item 13): the creator's own cancelled link is dead for them too, never "Share This Link".
    await gotoOk(H, `/join/${own.code}`);
    await expect(H.getByTestId("challenge-accept-page")).toHaveAttribute("data-state", "unavailable");
    await expect(H.getByTestId("challenge-own")).toHaveCount(0);
    await expect(H.getByTestId("challenge-unavailable")).toContainText("This Game Doesn't Exist");
    // Signed out, the cancelled link is unavailable too (the guest board, marketing header).
    const guest = await browser.newContext();
    try {
      const g = await guest.newPage();
      await gotoOk(g, `/join/${own.code}`);
      await expect(g.getByTestId("challenge-accept-page")).toHaveAttribute("data-state", "unavailable");
      await expect(g.getByTestId("marketing-header")).toBeVisible();
    } finally {
      await guest.close();
    }

    // A decline: H's open share page shows the toast; the link stays open.
    const fourth = await createChallenge(H, { startFrom: "start", tc: "10+0", color: "white", rated: false });
    telemetry.forbid(fourth.code);
    await gotoOk(H, `/play/friend/${fourth.code}`);
    await expect(H.getByTestId("challenge-share")).toHaveAttribute("data-state", "waiting");
    await expect(H.getByTestId("challenge-share")).toHaveAttribute("data-socket", "live", { timeout: 60_000 });
    await gotoOk(I, `/join/${fourth.code}`);
    await clickReady(I, "challenge-decline");
    await I.waitForURL(/\/play(\?|$)/);
    await telemetry.expect("challenge_declined", {}, { source: "client", count: 1 });
    await expect(H.getByText(/declined\. The link still works for someone else\./)).toBeVisible({ timeout: 10_000 });
    await expect(H.getByTestId("challenge-share")).toHaveAttribute("data-state", "waiting");
    // Clean up: the link is the creator's to cancel.
    await clickReady(H, "challenge-cancel");
    await expect(H.getByTestId("challenge-share")).toHaveAttribute("data-state", "cancelled", { timeout: 30_000 });
  },
  );
});

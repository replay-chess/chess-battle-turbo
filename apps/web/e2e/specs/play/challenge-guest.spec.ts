// A challenge link opened signed out (phase-09 plan §1.3 step 6, §4.6, §12.4 `challenge-guest.spec.ts`): K creates a
// link; a signed-out context sees the marketing header and the `logged_out` card whose two CTAs carry the challenge as
// `redirect_url`; signing in as L comes back to the same card in `default` — never accepted by itself — and Accept
// starts the game for both. Data: users K and L, the link and the game written by the real routes.
import { signIn } from "../../fixtures/auth";
import { dbFixtureUnavailable, endStaleLiveGames } from "../../fixtures/db";
import { recordClientTelemetry } from "../../fixtures/games";
import { CONSENT_BAR_SITE } from "../../fixtures/p11-build";
import { addDefaultConsentCookie } from "../../fixtures/telemetry";
import { abortAtFirstMove, clickReady, createChallenge, expect, gotoOk, test } from "./_lib/challenge";

test.describe("challenge, signed out @p9", () => {
  // An interrupted earlier run can leave K or L in a live game, and an accept then (rightly) answers already_in_game.
  test.beforeEach(async () => {
    if (!dbFixtureUnavailable()) await endStaleLiveGames([process.env.E2E_USER_K_EMAIL!, process.env.E2E_USER_L_EMAIL!]);
  });

  test(
    "logged_out → Sign In → back on the card (not auto-accepted) → Accept → game",
    { tag: ["@state:V3ChallengeAcceptGuest.logged_out", "@state:V3ChallengeAccept.logged_out"] },
    async ({ browser, playerK, telemetry, _telemetryRecorder }, testInfo) => {
    testInfo.setTimeout(240_000);
    const K = playerK.page;
    const { code } = await createChallenge(K, { startFrom: "start", tc: "5+3", color: "white", rated: true });
    const path = `/join/${code}`;

    const guest = await browser.newContext();
    // Phase 11 gates client events on consent (fixtures/telemetry.ts X6): a context the spec makes itself needs the
    // default analytics consent cookie, as the fixture's own contexts have.
    if (CONSENT_BAR_SITE) await addDefaultConsentCookie(guest, testInfo.project.use.baseURL);
    // The guest's client events (the growth loop's first steps, §10.3) go to the test's recorder and the PII audit.
    await recordClientTelemetry(guest, [_telemetryRecorder.client]);
    telemetry.forbid(code);
    const page = await guest.newPage();
    try {
      const res = await page.goto(path);
      expect(res?.status()).toBe(200);
      expect(res?.headers()["x-robots-tag"]).toMatch(/\bnoindex\b/);
      // The code never leaves in a Referer (verify-1 security F1).
      await expect(page.locator('meta[name="referrer"]')).toHaveAttribute("content", "no-referrer");
      await expect(page.getByTestId("marketing-header")).toBeVisible();
      await expect(page.getByTestId("challenge-accept-page")).toHaveAttribute("data-state", "logged_out");
      await expect(page.getByTestId("challenge-bar-you")).toContainText("You");
      await expect(page.getByText("You play Black", { exact: true })).toBeVisible();
      const signInHref = await page.getByTestId("challenge-signin").getAttribute("href");
      const trialHref = await page.getByTestId("challenge-trial").getAttribute("href");
      expect(signInHref).toBe(`/sign-in?redirect_url=${encodeURIComponent(path)}`);
      expect(trialHref).toBe(`/pricing?reason=required&redirect_url=${encodeURIComponent(path)}`);
      await expect(page.getByText("You'll come straight back to this challenge.")).toBeVisible();
      // No accept button for a guest, and the page is not an HTTP redirect to sign-in.
      await expect(page.getByTestId("challenge-accept")).toHaveCount(0);
      await telemetry.expect("challenge_viewed", { signed_in: false, state: "logged_out" }, { source: "client", count: 1 });
      // New Here? Start a 7-Day Free Trial: the pricing page keeps the way back to this link.
      await page.getByTestId("challenge-trial").click();
      await page.waitForURL((u) => u.pathname === "/pricing", { timeout: 60_000 });
      await telemetry.expect("challenge_trial_clicked", {}, { source: "client", count: 1 });
      await page.goBack();
      await expect(page.getByTestId("challenge-accept-page")).toHaveAttribute("data-state", "logged_out");
      // Sign In: the click is an event (verify-1 plan minor 5), and the sign-in page keeps the way back.
      await clickReady(page, "challenge-signin");
      await page.waitForURL((u) => u.pathname.startsWith("/sign-in"), { timeout: 60_000 });
      await telemetry.expect("challenge_signin_clicked", {}, { source: "client", count: 1 });
      await page.goBack();
      await expect(page.getByTestId("challenge-accept-page")).toHaveAttribute("data-state", "logged_out");

      // Sign in as L (Clerk's ticket sign-in, as every e2e user does) and land on the same link.
      await signIn(page, process.env.E2E_USER_L_EMAIL!, process.env.E2E_USER_L_PASSWORD!, { landing: path });
      await gotoOk(page, path);
      await expect(page.getByTestId("challenge-accept-page")).toHaveAttribute("data-state", "default");
      await expect(page.getByTestId("marketing-header")).toHaveCount(0);
      await page.waitForTimeout(1_000);
      expect(new URL(page.url()).pathname, "never accepted on return").toBe(path);
      await clickReady(page, "challenge-accept");
      await page.waitForURL(/\/game\/c[a-z0-9]+/, { timeout: 60_000 });
      await gotoOk(K, new URL(page.url()).pathname);
      // K plays White and aborts at the first move: K and L are shared letters (their ratings and pair cap stay).
      await abortAtFirstMove(K, page);
    } finally {
      await guest.close();
    }
  },
  );
});

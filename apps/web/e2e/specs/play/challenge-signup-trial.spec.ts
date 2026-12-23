// The growth loop (phase-09 plan §1.3 step 6, §5.7 "Signed-out accept", §12.4 `challenge-signup-trial.spec.ts`, @slow,
// nightly): a guest opens A's link → "New Here? Start a 7-Day Free Trial" (→ /pricing with the link as redirect_url) →
// a brand-new Clerk user (P4's fresh-user fixture: created through Clerk's API, ticket sign-in, the `e2e-` prefix P1's
// sweeper removes) → back on the link: `paywalled` with the trial copy → Start Free Trial → /pricing → the hosted
// checkout (the upstream mock's billing fake, P4's fast path) → /checkout/activating → success → back on `/join/<code>` in
// `default` (never accepted by itself) → Accept → the game; the server records `challenge_accepted
// {signed_up_from_link: true}` exactly once.
//
// It creates a user in the shared Clerk development instance, so it runs only where the owner allows that (the nightly
// job sets NIGHTLY=1; locally E2E_ALLOW_SIGNUP=1); everywhere else it skips with that reason.
import { markOnboardedForE2E, refreshSessionClaims } from "../../fixtures/auth";
import { clickReady, createChallenge, playOutAndResign } from "./_lib/challenge";
import { expect, gotoOk, test, waitHydrated } from "../onboarding/_lib/p04";

test.describe("challenge → sign-up → trial → accept @slow @p9 @local-only", () => {
  test.skip(process.env.E2E_ALLOW_SIGNUP !== "1" && process.env.NIGHTLY !== "1", "creates a throwaway user in the shared Clerk dev instance: nightly or E2E_ALLOW_SIGNUP=1 only");

  test("a new member comes back to the challenge and accepts it", async ({ browser, page, playerA, freshUser, upstream, telemetry }, testInfo) => {
    testInfo.setTimeout(480_000);
    const { code } = await createChallenge(playerA.page, { startFrom: "start", tc: "10+0", color: "black", rated: true });
    const path = `/join/${code}`;

    // The guest's card and its trial CTA (the link is the return path).
    const guest = await browser.newContext();
    try {
      const g = await guest.newPage();
      await g.goto(path);
      await expect(g.getByTestId("challenge-accept-page")).toHaveAttribute("data-state", "logged_out");
      await clickReady(g, "challenge-trial");
      await expect(g).toHaveURL((u) => u.pathname === "/pricing" && u.searchParams.get("redirect_url") === path);
    } finally {
      await guest.close();
    }

    // Sign-up: a fresh Clerk user; onboarding's fast path (P4: markOnboardedForE2E), then back on the link.
    const user = await freshUser.create("challenge");
    await freshUser.signIn(page, user);
    await markOnboardedForE2E(user.email);
    await refreshSessionClaims(page);
    await upstream.billingFor(user.email, { webhookDelayMs: 1_000, pendingUntilWebhook: true });
    await gotoOk(page, path);
    await expect(page.getByTestId("challenge-accept-page")).toHaveAttribute("data-state", "paywalled");
    await expect(page.getByTestId("challenge-paywall-line")).toContainText("Start your 7-day free trial");
    await clickReady(page, "renew-primary");

    // The trial checkout, with the link as redirect_url all the way.
    await expect(page).toHaveURL((u) => u.pathname === "/pricing" && u.searchParams.get("redirect_url") === path, { timeout: 60_000 });
    const cta = page.getByTestId("pricing-subscribe").filter({ visible: true }).first();
    await expect(cta).toHaveText(/start 7-day free trial/i, { timeout: 60_000 });
    await waitHydrated(page, '[data-testid="pricing-subscribe"]');
    await cta.click();
    await expect(page).toHaveURL(/\/checkout\/activating\?/, { timeout: 60_000 });
    await expect(page.getByTestId("activation-card")).toHaveAttribute("data-state", "success", { timeout: 90_000 });
    const cont = page.getByTestId("activation-continue").filter({ visible: true }).first();
    expect(await cont.getAttribute("href")).toBe(path);
    await cont.click();

    // Back on the card as a member: confirm, then the game.
    await expect(page).toHaveURL((u) => u.pathname === path, { timeout: 60_000 });
    await expect(page.getByTestId("challenge-accept-page")).toHaveAttribute("data-state", "default");
    await clickReady(page, "challenge-accept");
    await page.waitForURL(/\/game\/c[a-z0-9]+/, { timeout: 30_000 });
    await telemetry.expect("challenge_accepted", { signed_up_from_link: true }, { source: "server", count: 1 });
    await playerA.page.goto(new URL(page.url()).pathname);
    await playOutAndResign(page, playerA.page, "a");
  });
});

// /sign-in (phase-11 plan S11, §8.4, §12.3 `e2e/specs/auth/sign-in.spec.ts`; also in the `auth-prebuilt` project). @p11
//
// Custom flow (auth-v3 on): wrong password → wrong_password copy + aria-invalid; unknown email → unknown_email with
// the email kept in the sign-up link; FAPI 429 (route intercept, Retry-After 5) → countdown 0:05 → controls back;
// Google → oauth_loading, then the redirect to accounts.google.com (aborted); `?oauth=cancelled` banner; the return
// target's board and banner (the seeded Kasparov–Topalov legend position); a real password sign-in of shared member A
// with redirect_url=/train lands on /train; a signed-in visit to /sign-in goes to /home. Layout: one viewport at
// 80–150 % zoom and on the base devices, axe clean, on every board state of the gallery.
// Prebuilt (auth-v3 off): Clerk's <SignIn> inside the AuthShell with the return banner, and a real sign-in through it.
// Data: shared member A (Clerk development instance, `+clerk_test`); an address no user has. Nothing is created.
import type { Page } from "@playwright/test";
import { pendingViewerReads } from "../../fixtures/auth";
import { AUTH_SIGN_IN_LETTER, CLERK_TEST_CODE, KT_RETURN_PATH, authUrl, letterCredentials, unknownEmail } from "../../personas/p11";
import { SIGN_IN_STATES } from "../../../components/auth/states";
import { checkGalleryAxe, checkGalleryStates, clerkLoaded, expect, holdClerkPost, isPrebuilt, openSignedOut, test } from "./_lib/auth";

/**
 * Clerk's Client Trust asks a new browser for an email code after a correct password (status needs_second_factor):
 * the custom flow hands over to the prebuilt /sign-in/factor-two (plan S11), where a `+clerk_test` address takes the
 * development instance's test code. Nothing about the account changes.
 */
async function passSecondFactor(page: Page, done: RegExp = /\/train(\?|$)/): Promise<void> {
  const stepOrDone = await Promise.race([
    page.waitForURL(/\/sign-in\/factor-(one|two)/, { timeout: 45_000 }).then(() => "step" as const),
    page.waitForURL(done, { timeout: 45_000 }).then(() => "done" as const),
  ]);
  if (stepOrDone === "done") return;
  await expect(page.getByTestId("auth-prebuilt-sign-in")).toBeVisible();
  // Clerk focuses its code field (one transparent input under the six boxes) when the step renders.
  await expect(page.locator(".cl-otpCodeField").first()).toBeVisible({ timeout: 45_000 });
  await page.locator("input[autocomplete='one-time-code']").first().focus();
  await page.keyboard.type(CLERK_TEST_CODE);
  // The prebuilt step prepares the email code itself when it renders; a code typed before that request finished is
  // refused with "You need to send a verification code before attempting to verify" (verify-2 plan B1, auth-prebuilt).
  // Then Clerk's own "Resend" prepares it, and the code is typed again. Nothing about the account changes.
  const notPrepared = page.getByText(/send a verification code before attempting to verify/i);
  const outcome = await Promise.race([
    page.waitForURL(done, { timeout: 45_000 }).then(() => "done" as const),
    notPrepared.waitFor({ state: "visible", timeout: 45_000 }).then(() => "unprepared" as const),
  ]);
  if (outcome === "done") return;
  const prepared = page.waitForResponse((r) => /\/prepare_second_factor|\/prepare_first_factor/.test(r.url()) && r.ok(), { timeout: 45_000 });
  await page.getByRole("button", { name: /Resend/i }).click();
  await prepared;
  await page.locator("input[autocomplete='one-time-code']").first().focus();
  await page.keyboard.type(CLERK_TEST_CODE);
}

test.describe("sign in · custom flow @p11 @smoke", () => {
  test.beforeEach(async ({ page }, info) => {
    void page;
    test.skip(isPrebuilt(info), "the auth-prebuilt project runs the prebuilt block");
  });

  test("empty submit names both fields", async ({ page }) => {
    await openSignedOut(page, authUrl("/sign-in"));
    await clerkLoaded(page);
    await page.getByTestId("auth-submit").click();
    await expect(page.getByLabel("Email")).toHaveAttribute("aria-invalid", "true");
    await expect(page.getByText("Enter your email address.")).toBeVisible();
    await expect(page.getByLabel("Password", { exact: true })).toHaveAttribute("aria-invalid", "true");
  });

  test("wrong password → loading while Clerk answers, then wrong_password, the password field invalid @state:V3SignIn.default @state:V3iPhoneSignIn.default @state:V3SignIn.loading @state:V3iPhoneSignIn.loading @state:V3SignIn.wrong_password @state:V3iPhoneSignIn.wrong_password", async ({ page, telemetry }) => {
    const { email } = letterCredentials(AUTH_SIGN_IN_LETTER);
    await openSignedOut(page, authUrl("/sign-in"));
    await clerkLoaded(page);
    // default: the empty form, ready (the button keeps its loading label in the same grid cell, hidden).
    await expect(page.getByTestId("auth-submit")).not.toHaveAttribute("aria-busy", "true");
    await expect(page.getByLabel("Email")).toBeEnabled();
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill("not-the-password-1");
    const held = await holdClerkPost(page, "**/v1/client/sign_ins**");
    await page.getByTestId("auth-submit").click();
    await held.seen;
    // loading: the submit is busy ("Signing in…" shows in its place); the fields wait.
    await expect(page.getByTestId("auth-submit")).toHaveAttribute("aria-busy", "true");
    await expect(page.getByText("Signing in…")).toBeVisible();
    await expect(page.getByLabel("Email")).toBeDisabled();
    held.release();
    await expect(page.getByText("That password isn't right. Try again or reset it.")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByLabel("Password", { exact: true })).toHaveAttribute("aria-invalid", "true");
    await expect(page.getByLabel("Email")).not.toHaveAttribute("aria-invalid", "true");
    await telemetry.expect("auth_signin_viewed", { has_return_target: false, target_kind: "none" }, { source: "client" });
    await telemetry.expect("auth_signin_submitted", { method: "password" }, { source: "client", count: 1 });
    await telemetry.expect("auth_signin_failed", {}, { source: "client", count: 1 });
    telemetry.forbid(email);
  });

  test("Forgot password? opens the reset page with the email kept; auth_reset_clicked", async ({ page, telemetry }) => {
    await openSignedOut(page, authUrl("/sign-in"));
    await clerkLoaded(page);
    await page.getByTestId("auth-forgot").click();
    await expect(page).toHaveURL(/\/reset-password/, { timeout: 45_000 });
    await telemetry.expect("auth_reset_clicked", {}, { source: "client", count: 1 });
  });

  test("unknown email → unknown_email, the sign-up link keeps the email @state:V3SignIn.unknown_email @state:V3iPhoneSignIn.unknown_email", async ({ page }) => {
    const email = unknownEmail("signin");
    await openSignedOut(page, authUrl("/sign-in", { redirect_url: "/train" }));
    await clerkLoaded(page);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill("any-password-1");
    await page.getByTestId("auth-submit").click();
    await expect(page.getByText("No account uses this email.")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByLabel("Email")).toHaveAttribute("aria-invalid", "true");
    const href = await page.getByTestId("auth-error-link").getAttribute("href");
    const u = new URL(href!, "http://x");
    expect(u.pathname).toBe("/sign-up");
    expect(u.searchParams.get("email")).toBe(email);
    expect(u.searchParams.get("redirect_url")).toBe("/train");
  });

  test("FAPI 429 → rate_limited with a 0:05 countdown, then the controls come back @state:V3SignIn.rate_limited @state:V3iPhoneSignIn.rate_limited", async ({ page }) => {
    await openSignedOut(page, authUrl("/sign-in", { redirect_url: "/train" }));
    await clerkLoaded(page);
    await page.route("**/v1/client/sign_ins**", (route) =>
      route.request().method() === "POST"
        ? route.fulfill({
            status: 429,
            headers: {
              "Retry-After": "5",
              "content-type": "application/json",
              // FAPI is cross-origin: the browser lets clerk-js read Retry-After only when it is exposed.
              "access-control-allow-origin": new URL(page.url()).origin,
              "access-control-allow-credentials": "true",
              "access-control-expose-headers": "Retry-After",
            },
            body: JSON.stringify({ errors: [{ code: "too_many_requests", message: "Too many requests.", long_message: "Too many requests." }] }),
          })
        : route.continue(),
    );
    await page.getByLabel("Email").fill(unknownEmail("ratelimit"));
    await page.getByLabel("Password", { exact: true }).fill("any-password-1");
    await page.getByTestId("auth-submit").click();
    const banner = page.getByTestId("auth-rate-limited");
    await expect(banner).toBeVisible({ timeout: 30_000 });
    await expect(banner).toHaveAttribute("role", "alert");
    await expect(page.getByTestId("auth-countdown")).toHaveText(/^0:0[45]$/);
    await expect(page.getByLabel("Email")).toBeDisabled();
    await expect(page.getByTestId("auth-google")).toBeDisabled();
    await expect(page.getByTestId("auth-forgot")).toBeVisible();
    await expect(page.getByTestId("auth-return-banner")).toHaveCount(0);
    await expect(banner).toBeHidden({ timeout: 10_000 });
    await expect(page.getByLabel("Email")).toBeEnabled();
    await expect(page.getByTestId("auth-submit")).toBeEnabled();
  });

  test("Google → oauth_loading, then the redirect to Google (aborted) @state:V3SignIn.oauth_loading @state:V3iPhoneSignIn.oauth_loading", async ({ page, telemetry }) => {
    await openSignedOut(page, authUrl("/sign-in"));
    await clerkLoaded(page);
    await page.route(/accounts\.google\.com/, (route) => route.abort());
    // Hold Clerk's answer for a moment so the oauth_loading state can be read before the full-page redirect.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    await page.route("**/v1/client/sign_ins**", async (route) => {
      if (route.request().method() === "POST") await held;
      await route.continue();
    });
    const toGoogle = page.waitForRequest(/accounts\.google\.com/, { timeout: 45_000 });
    await page.getByTestId("auth-google").click();
    await expect(page.getByTestId("auth-google")).toHaveAttribute("aria-busy", "true");
    await expect(page.getByTestId("auth-submit")).toBeDisabled();
    await expect(page.getByLabel("Email")).toBeDisabled();
    release();
    await toGoogle;
    await telemetry.expect("auth_signin_submitted", { method: "google" }, { source: "client", count: 1 });
  });

  test("?oauth=cancelled shows the neutral banner", async ({ page }) => {
    await openSignedOut(page, authUrl("/sign-in", { oauth: "cancelled" }));
    await expect(page.getByTestId("auth-oauth-cancelled")).toHaveText("Google sign-in was cancelled.");
  });

  test("the return target: banner and the destination's board", async ({ page }) => {
    await openSignedOut(page, authUrl("/sign-in", { redirect_url: KT_RETURN_PATH }));
    const banner = page.getByTestId("auth-return-banner");
    await expect(banner).toHaveAttribute("role", "note");
    await expect(banner).toContainText(/Sign in to play .*Kasparov vs .*Topalov.*\. You'll come back to it after\./);
    if ((page.viewportSize()?.width ?? 0) > 1100) {
      await expect(page.locator(".auth-aside").getByRole("img", { name: /Kasparov vs .*Topalov/ })).toBeVisible();
      await expect(page.getByTestId("auth-caption")).toContainText("White to move after 23…Qd6");
    }
  });

  test("member A signs in with the password form and lands on redirect_url; /sign-in then goes to /home", async ({ page, telemetry }) => {
    const { email, password } = letterCredentials(AUTH_SIGN_IN_LETTER);
    await openSignedOut(page, authUrl("/sign-in", { redirect_url: "/train" }));
    await clerkLoaded(page);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByTestId("auth-submit").click();
    await passSecondFactor(page);
    await expect(page).toHaveURL(/\/train(\?|$)/, { timeout: 120_000 });
    // Completed once, whether the password alone finished it or Clerk's Client Trust step did (SignInCompletion).
    await telemetry.expect("auth_signin_completed", { method: "password" }, { source: "client", count: 1, timeout: 30_000 });
    // Let /train finish its own loads (Clerk's post-sign-in refresh, the viewer read) before leaving it: WebKit reports
    // loads cut by a navigation as page errors (fixtures/auth.ts pendingViewerReads).
    await page.waitForLoadState("load");
    await pendingViewerReads(page).settled();
    await page.goto("/sign-in", { waitUntil: "domcontentloaded" });
    await expect(page).toHaveURL(/\/home(\?|$)/, { timeout: 30_000 });
  });

  // regression: absolute-redirect-url (INTEGRATE-FULL F2). The middleware's redirectToSignIn writes redirect_url as an
  // absolute URL of this host; the return target must survive it (returnPathFromParam), not only a hand-made path.
  test("signed out on a member URL: the middleware's absolute redirect_url keeps the return target through sign-in", async ({ page }) => {
    const { email, password } = letterCredentials(AUTH_SIGN_IN_LETTER);
    await openSignedOut(page, "/train/bank");
    await expect(page).toHaveURL(/\/sign-in\?/, { timeout: 60_000 });
    const raw = new URL(page.url()).searchParams.get("redirect_url") ?? "";
    expect(raw, "the middleware wrote an absolute URL of this host").toMatch(/^https?:\/\/[^/]+\/train\/bank$/);
    await clerkLoaded(page);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByTestId("auth-submit").click();
    await passSecondFactor(page, /\/train\/bank(\?|$)/);
    await expect(page).toHaveURL(/\/train\/bank(\?|$)/, { timeout: 120_000 });
    await page.waitForLoadState("load");
    await pendingViewerReads(page).settled();
  });
});

test.describe("sign in · layout and a11y (gallery) @p11", () => {
  test.beforeEach(async ({ page }, info) => {
    void page;
    test.skip(isPrebuilt(info) || info.project.name !== "chromium", "chromium project only");
  });

  test("one viewport at 80–150 % and on the base devices, board inside the viewport", async ({ page }) => {
    test.setTimeout(240_000);
    await checkGalleryStates(page, "sign-in", SIGN_IN_STATES);
  });

  test("axe: no violations in any board state, light and dark", async ({ page }) => {
    test.setTimeout(180_000);
    await checkGalleryAxe(page, "sign-in", SIGN_IN_STATES);
  });
});

test.describe("sign in · prebuilt (auth-v3 off) @p11", () => {
  test.beforeEach(async ({ page }, info) => {
    void page;
    test.skip(!isPrebuilt(info), "runs in the auth-prebuilt project");
  });

  test("Clerk's <SignIn> renders inside the AuthShell with the return banner", async ({ page }) => {
    await openSignedOut(page, "/sign-in?redirect_url=%2Ftrain");
    await expect(page.getByTestId("auth-shell")).toBeVisible();
    await expect(page.getByTestId("auth-prebuilt-sign-in")).toBeVisible();
    await expect(page.locator(".cl-rootBox").first()).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("auth-return-banner")).toContainText("Sign in to open Today's training. You'll come back to it after.");
    await expect(page.getByTestId("sign-in-form")).toHaveCount(0);
  });

  test("an unknown email gets Clerk's error and the link to /sign-up, never the sign-in-or-up /sign-in/create step", async ({ page }) => {
    // core3-fix B: with a sign-in URL and no provider-level sign-up URL, Clerk's <SignIn> runs sign-in-or-up unless
    // withSignUp={false}: an unknown email went to /sign-in/create ("Create your account"), past our /sign-up page.
    const email = unknownEmail("prebuilt");
    await openSignedOut(page, "/sign-in?redirect_url=%2Ftrain");
    await clerkLoaded(page);
    await page.locator("input[name=identifier]").fill(email);
    await page.locator(".cl-formButtonPrimary").first().click();
    // The field error (Clerk also repeats it in a live region, hence first()).
    await expect(page.getByText(/couldn.t find your account/i).first()).toBeVisible({ timeout: 30_000 });
    expect(new URL(page.url()).pathname).toBe("/sign-in");
    await expect(page.getByRole("heading", { name: "Create your account" })).toHaveCount(0);
    // Clerk's own "Sign up" link points at our /sign-up (lib/clerk-theme.ts hides Clerk's footer in the AuthShell).
    const signUp = page.locator(".cl-footerActionLink").first();
    await expect(signUp).toBeAttached();
    expect(new URL((await signUp.getAttribute("href"))!, "http://x").pathname).toBe("/sign-up");
  });

  test("a real sign-in through the prebuilt component lands on redirect_url", async ({ page }) => {
    const { email, password } = letterCredentials(AUTH_SIGN_IN_LETTER);
    await openSignedOut(page, "/sign-in?redirect_url=%2Ftrain");
    await clerkLoaded(page);
    await page.locator("input[name=identifier]").fill(email);
    await page.locator(".cl-formButtonPrimary").first().click();
    // regression: staging 2026-12-04 — once the credentials were accepted, the empty first step ("Continue to
    // ReplayChess", the identifier field) showed again for ~3 s before the destination loaded. From here on the page
    // reports, from every DOM change until it is replaced, whether that field is visible and whether the pending
    // status shows.
    const seen = { identifierAgain: false, signingIn: false };
    await page.exposeBinding("rcSignInSeen", (_src, kind: "identifier" | "signing") => {
      if (kind === "identifier") seen.identifierAgain = true;
      else seen.signingIn = true;
    });
    await page.locator("input[name=password]").fill(password);
    await page.evaluate(() => {
      const report = (window as unknown as { rcSignInSeen: (k: string) => void }).rcSignInSeen;
      const visible = (el: Element | null) => !!el && (el as HTMLElement).offsetParent !== null;
      const check = () => {
        if (!location.pathname.startsWith("/sign-in")) return;
        if (visible(document.querySelector('[data-testid="auth-signing-in"]'))) report("signing");
        // The first step only: the identifier field with no password or code step on screen.
        const id = document.querySelector("input[name=identifier]");
        if (visible(id) && !document.querySelector("input[name=password]") && !document.querySelector("input[autocomplete='one-time-code']")) report("identifier");
      };
      new MutationObserver(check).observe(document.body, { subtree: true, childList: true, attributes: true });
    });
    await page.locator(".cl-formButtonPrimary").first().click();
    await passSecondFactor(page);
    await expect(page).toHaveURL(/\/train(\?|$)/, { timeout: 120_000 });
    expect(seen.identifierAgain, "the empty first step never shows again after the credentials").toBe(false);
    expect(seen.signingIn, "the page says it is signing in until the destination loads").toBe(true);
  });
});

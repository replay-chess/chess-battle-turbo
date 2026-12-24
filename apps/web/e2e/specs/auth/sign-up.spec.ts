// /sign-up (phase-11 plan S12, §8.4, §12.3 `e2e/specs/auth/sign-up.spec.ts`; also in the `auth-prebuilt` project). @p11
//
// Custom flow: empty → both field errors; a short password → weak_password on blur, never per keystroke; Clerk's
// breached-password check (`password1`) → weak_password; shared member A's email → email_taken with a sign-in link
// that keeps the email; a sign-up attempt address → /sign-up/verify (no user exists until a code is accepted); the
// price line from the billing constants. Stage B only (STAGE_B_ONLY): the stored `unsafeMetadata.signupSource` /
// `planIntent` and exactly one `account_created` for the new account (proved on Postgres by
// lib/auth/account-created.int.test.ts). Prebuilt: Clerk's <SignUp> inside the AuthShell with the return banner.
// Data: shared member A's address (taken); attempt addresses that never become users.
import { AUTH_SIGN_IN_LETTER, CLERK_TEST_CODE, authUrl, authUrlPattern, letterCredentials, signUpAttemptEmail, stageBOnly } from "../../personas/p11";
import { SIGN_UP_STATES } from "../../../components/auth/states";
import { checkGalleryAxe, checkGalleryStates, clerkLoaded, expect, holdClerkPost, isPrebuilt, openSignedOut, test } from "./_lib/auth";

test.describe("sign up · custom flow @p11 @smoke", () => {
  test.beforeEach(async ({ page }, info) => {
    void page;
    test.skip(isPrebuilt(info), "the auth-prebuilt project runs the prebuilt block");
  });

  test("empty → both errors; the price line comes from the billing constants @state:V3SignUp.default @state:V3iPhoneSignUp.default @state:V3SignUp.empty_fields @state:V3iPhoneSignUp.empty_fields", async ({ page }) => {
    await openSignedOut(page, authUrl("/sign-up"));
    await clerkLoaded(page);
    await expect(page.getByTestId("auth-price-line")).toHaveText(
      "7 days free, then $5 a month or $50 a year. A card is needed at checkout; one trial per person.",
    );
    await page.getByTestId("auth-submit").click();
    await expect(page.getByText("Enter your email address.")).toBeVisible();
    await expect(page.getByText("Choose a password.")).toBeVisible();
    await expect(page.getByLabel("Email")).toHaveAttribute("aria-invalid", "true");
  });

  test("a short password is weak on blur, not while typing", async ({ page }) => {
    await openSignedOut(page, authUrl("/sign-up"));
    await clerkLoaded(page);
    const pw = page.getByLabel("Password", { exact: true });
    await pw.fill("short");
    await expect(page.getByText("Use 8 or more characters. Common passwords aren't allowed.")).toHaveCount(0);
    await pw.blur();
    await expect(page.getByText("Use 8 or more characters. Common passwords aren't allowed.")).toBeVisible();
    await expect(pw).toHaveAttribute("aria-invalid", "true");
  });

  test("Clerk refuses a breached password → weak_password @state:V3SignUp.weak_password @state:V3iPhoneSignUp.weak_password", async ({ page }) => {
    await openSignedOut(page, authUrl("/sign-up"));
    await clerkLoaded(page);
    await page.getByLabel("Email").fill(signUpAttemptEmail("weak"));
    await page.getByLabel("Password", { exact: true }).fill("password1");
    await page.getByTestId("auth-submit").click();
    await expect(page.getByText("Use 8 or more characters. Common passwords aren't allowed.")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByLabel("Password", { exact: true })).toHaveAttribute("aria-invalid", "true");
  });

  test("an existing email → email_taken with a sign-in link that keeps it @state:V3SignUp.email_taken @state:V3iPhoneSignUp.email_taken", async ({ page, telemetry }) => {
    const { email } = letterCredentials(AUTH_SIGN_IN_LETTER);
    await openSignedOut(page, authUrl("/sign-up", { redirect_url: "/train" }));
    await clerkLoaded(page);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(`Rc-${Date.now()}-strong`);
    await page.getByTestId("auth-submit").click();
    await expect(page.getByText("An account already uses this email.")).toBeVisible({ timeout: 30_000 });
    const href = await page.getByTestId("auth-error-link").getAttribute("href");
    const u = new URL(href!, "http://x");
    expect(u.pathname).toBe("/sign-in");
    expect(u.searchParams.get("email")).toBe(email);
    expect(u.searchParams.get("redirect_url")).toBe("/train");
    await telemetry.expect("auth_signup_viewed", {}, { source: "client" });
    await telemetry.expect("auth_signup_started", { method: "password" }, { source: "client", count: 1 });
    await telemetry.expect("auth_signup_failed", {}, { source: "client", count: 1 });
    telemetry.forbid(email);
  });

  test("a new address: loading while Clerk answers, then /sign-up/verify (no user is created before the code) @state:V3SignUp.loading @state:V3iPhoneSignUp.loading", async ({ page }) => {
    await openSignedOut(page, authUrl("/sign-up", { source: "pricing", plan: "yearly", redirect_url: "/train" }));
    await clerkLoaded(page);
    await page.getByLabel("Email").fill(signUpAttemptEmail("verify"));
    await page.getByLabel("Password", { exact: true }).fill(`Rc-${Date.now()}-strong`);
    const held = await holdClerkPost(page, "**/v1/client/sign_ups**");
    await page.getByTestId("auth-submit").click();
    await held.seen;
    await expect(page.getByTestId("auth-submit")).toHaveAttribute("aria-busy", "true");
    await expect(page.getByText("Creating account…")).toBeVisible();
    held.release();
    await expect(page).toHaveURL(authUrlPattern("/sign-up/verify", ".*redirect_url=%2Ftrain"), { timeout: 45_000 });
  });

  test("source and plan reach Clerk's unsafeMetadata; account_created is counted without the account", async ({ page, telemetry }) => {
    stageBOnly(test, "signUpMetadata");
    stageBOnly(test, "accountCreatedOnce");
    const email = signUpAttemptEmail("stageb");
    await openSignedOut(page, authUrl("/sign-up", { source: "pricing", plan: "yearly" }));
    await clerkLoaded(page);
    await page.getByLabel("Email").fill(email);
    await page.getByLabel("Password", { exact: true }).fill(`Rc-${Date.now()}-strong`);
    await page.getByTestId("auth-submit").click();
    await expect(page).toHaveURL(authUrlPattern("/sign-up/verify"), { timeout: 45_000 });
    await page.getByLabel("Digit 1 of 6").click();
    await page.keyboard.type(CLERK_TEST_CODE);
    await expect(page).toHaveURL(/\/onboarding/, { timeout: 60_000 });
    const me = (await page.evaluate(() => fetch("/api/me", { cache: "no-store" }).then((r) => r.json()))) as { data: { user: { ref: string } } };
    const ref = me.data.user.ref;
    const { createClerkClient } = await import("@clerk/nextjs/server");
    const clerk = createClerkClient({ secretKey: process.env.CLERK_SECRET_KEY! });
    const { data: users } = await clerk.users.getUserList({ emailAddress: [email] });
    try {
      expect(users[0]?.unsafeMetadata).toMatchObject({ signupSource: "pricing", planIntent: "yearly", v: 1 });
      // The webhook and the first /api/me both ran. Nobody was asked yet, so the event is a count without the account
      // (@repo/analytics/service-events); that it is sent once is lib/auth/account-created.int.test.ts's.
      await telemetry.expect("account_created", { method: "password", signup_source: "pricing" }, { source: "server", distinctId: "system:service" });
      expect((await telemetry.events("server")).filter((e) => e.event === "account_created" && e.distinctId === ref)).toEqual([]);
    } finally {
      if (users[0]) await clerk.users.deleteUser(users[0].id);
    }
  });
});

test.describe("sign up · layout and a11y (gallery) @p11", () => {
  test.beforeEach(async ({ page }, info) => {
    void page;
    test.skip(isPrebuilt(info) || info.project.name !== "chromium", "chromium project only");
  });

  test("one viewport at 80–150 % and on the base devices", async ({ page }) => {
    test.setTimeout(240_000);
    await checkGalleryStates(page, "sign-up", SIGN_UP_STATES);
  });

  test("axe: no violations in any board state, light and dark", async ({ page }) => {
    test.setTimeout(180_000);
    await checkGalleryAxe(page, "sign-up", SIGN_UP_STATES);
  });
});

test.describe("sign up · prebuilt (auth-v3 off) @p11", () => {
  test.beforeEach(async ({ page }, info) => {
    void page;
    test.skip(!isPrebuilt(info), "runs in the auth-prebuilt project");
  });

  test("Clerk's <SignUp> renders inside the AuthShell with the return banner", async ({ page }) => {
    await openSignedOut(page, "/sign-up?redirect_url=%2Ftrain");
    await expect(page.getByTestId("auth-shell")).toBeVisible();
    await expect(page.getByTestId("auth-prebuilt-sign-up")).toBeVisible();
    await expect(page.locator(".cl-rootBox").first()).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("auth-return-banner")).toContainText("Today's training");
    await expect(page.getByTestId("sign-up-form")).toHaveCount(0);
  });
});

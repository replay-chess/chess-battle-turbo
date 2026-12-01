// /reset-password (phase-11 plan S14, §11 "Session after reset", §12.3 `e2e/specs/auth/reset.spec.ts`). @p11
//
// Unknown email → unknown_email with a "Create one" link keeping the email; shared member A (a `+clerk_test` address:
// no email is sent) → step 2 with focus on its h1; a wrong code → the inline code error (the password is never
// changed: no correct code is ever submitted for a shared user). Stage B only: the right code + a new password →
// done → Continue signed in on /home, and a second browser context's session signed out.
import { AUTH_SIGN_IN_LETTER, CLERK_TEST_CODE, authUrl, letterCredentials, stageBOnly, unknownEmail } from "../../personas/p11";
import { RESET_STATES } from "../../../components/auth/states";
import { checkGalleryAxe, checkGalleryStates, clerkLoaded, expect, holdClerkPost, openSignedOut, test } from "./_lib/auth";

test.describe("reset password @p11 @smoke", () => {
  test.beforeEach(async ({ page }, info) => {
    void page;
    test.skip(info.project.name === "auth-prebuilt", "custom flow only");
  });

  test("unknown email → sending, then unknown_email, the link keeps the email @state:V3ResetPassword.default @state:V3ResetPassword.sending @state:V3ResetPassword.unknown_email", async ({ page }) => {
    const email = unknownEmail("reset");
    await openSignedOut(page, authUrl("/reset-password"));
    await clerkLoaded(page);
    await page.getByLabel("Email").fill(email);
    const held = await holdClerkPost(page, "**/v1/client/sign_ins**");
    await page.getByTestId("auth-submit").click();
    await held.seen;
    await expect(page.getByTestId("auth-submit")).toHaveAttribute("aria-busy", "true");
    await expect(page.getByText("Sending code…")).toBeVisible();
    held.release();
    await expect(page.getByText("No account uses this email.")).toBeVisible({ timeout: 30_000 });
    const href = await page.getByTestId("auth-error-link").getAttribute("href");
    expect(new URL(href!, "http://x").searchParams.get("email")).toBe(email);
  });

  test("a known address → step 2 (sent) with focus on its heading; saving; a wrong code → the inline error @state:V3ResetPassword.sent @state:V3ResetPassword.saving", async ({ page, telemetry }) => {
    const { email } = letterCredentials(AUTH_SIGN_IN_LETTER);
    await openSignedOut(page, authUrl("/reset-password", { email }));
    await clerkLoaded(page);
    await expect(page.getByLabel("Email")).toHaveValue(email);
    await page.getByTestId("auth-submit").click();
    const h1 = page.getByRole("heading", { name: "Choose a New Password" });
    await expect(h1).toBeVisible({ timeout: 30_000 });
    await expect(h1).toBeFocused();
    await expect(page.getByTestId("auth-resend-status")).toContainText("Send again in");
    await page.getByLabel("Code from the email").fill("000000");
    await page.getByLabel("New password", { exact: true }).fill(`Rc-${Date.now()}-strong`);
    const held = await holdClerkPost(page, /\/v1\/client\/sign_ins\/[^/]+\/attempt_first_factor/);
    await page.getByTestId("auth-submit").click();
    await held.seen;
    await expect(page.getByTestId("auth-submit")).toHaveAttribute("aria-busy", "true");
    await expect(page.getByText("Saving…")).toBeVisible();
    held.release();
    await expect(page.getByText("That code doesn't match. Check the latest email and try again.")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByLabel("Code from the email")).toHaveAttribute("aria-invalid", "true");
    await telemetry.expect("auth_reset_started", {}, { source: "client", count: 1 });
    await telemetry.expect("auth_reset_code_sent", {}, { source: "client", count: 1 });
    await telemetry.expect("auth_reset_failed", {}, { source: "client", count: 1 });
    telemetry.forbid(email);
  });

  test("the right code + a new password → done → Continue signed in; other sessions signed out @state:V3ResetPassword.done", async ({ page, browser, telemetry }) => {
    stageBOnly(test, "resetSuccess");
    stageBOnly(test, "resetOtherSession");
    // Stage B: E2E_AUTH_RESET_LETTER names a disposable user the owner approved (never a shared letter user).
    const letter = process.env.E2E_AUTH_RESET_LETTER;
    test.skip(!letter, "E2E_AUTH_RESET_LETTER (a disposable user) is not set");
    const { email, password } = letterCredentials(letter!);
    const other = await browser.newContext();
    const otherPage = await other.newPage();
    await openSignedOut(otherPage, authUrl("/sign-in"));
    await clerkLoaded(otherPage);
    await otherPage.getByLabel("Email").fill(email);
    await otherPage.getByLabel("Password", { exact: true }).fill(password);
    await otherPage.getByTestId("auth-submit").click();
    await expect(otherPage).toHaveURL(/\/home/, { timeout: 60_000 });

    await openSignedOut(page, authUrl("/reset-password", { email }));
    await clerkLoaded(page);
    await page.getByTestId("auth-submit").click();
    await page.getByLabel("Code from the email").fill(CLERK_TEST_CODE);
    await page.getByLabel("New password", { exact: true }).fill(password);
    await page.getByTestId("auth-submit").click();
    await expect(page.getByRole("heading", { name: "You're all set." })).toBeVisible({ timeout: 30_000 });
    await telemetry.expect("auth_reset_completed", {}, { source: "client", count: 1 });
    await page.getByTestId("auth-continue").click();
    await expect(page).toHaveURL(/\/home/, { timeout: 60_000 });

    await otherPage.reload();
    const status = await otherPage.evaluate(() => fetch("/api/me", { cache: "no-store" }).then((r) => r.status));
    expect(status).toBe(401);
    await other.close();
  });
});

test.describe("reset · layout and a11y (gallery) @p11", () => {
  test.beforeEach(async ({ page }, info) => {
    void page;
    test.skip(info.project.name !== "chromium", "chromium project only");
  });

  test("one viewport at 80–150 % and on the base devices", async ({ page }) => {
    test.setTimeout(240_000);
    await checkGalleryStates(page, "reset", RESET_STATES);
  });

  test("axe: no violations in any board state, light and dark", async ({ page }) => {
    test.setTimeout(180_000);
    await checkGalleryAxe(page, "reset", RESET_STATES);
  });
});

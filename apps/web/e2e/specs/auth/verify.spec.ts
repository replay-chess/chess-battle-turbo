// /sign-up/verify (phase-11 plan S13, §12.3 `e2e/specs/auth/verify.spec.ts`). @p11
//
// A sign-up attempt with a `+clerk_test` address (no email is sent; no user exists until a code is accepted) reaches
// the verify step; then: wrong code 000000 → wrong_code (every box aria-invalid, the alert); Resend → "Resend in 0:5x"
// with the button gone; Backspace and ←/→ move between boxes; opening /sign-up/verify with no sign-up in this browser
// → /sign-up?verify=missing with the explanation. Stage B only: pasting the right code (424242) creates the user and
// lands on /onboarding.
import type { Page } from "@playwright/test";
import { CLERK_TEST_CODE, authUrl, authUrlPattern, signUpAttemptEmail, stageBOnly } from "../../personas/p11";
import { VERIFY_STATES } from "../../../components/auth/states";
import { checkGalleryAxe, checkGalleryStates, clerkLoaded, expect, fapiError, holdClerkPost, openSignedOut, test } from "./_lib/auth";

async function startSignUp(page: Page, label: string): Promise<void> {
  await openSignedOut(page, authUrl("/sign-up", { redirect_url: "/train" }));
  await clerkLoaded(page);
  await page.getByLabel("Email").fill(signUpAttemptEmail(label));
  await page.getByLabel("Password", { exact: true }).fill(`Rc-${Date.now()}-strong`);
  await page.getByTestId("auth-submit").click();
  await expect(page).toHaveURL(authUrlPattern("/sign-up/verify"), { timeout: 45_000 });
  await expect(page.getByRole("heading", { name: "Check Your Email" })).toBeVisible();
}

const box = (page: Page, n: number) => page.getByLabel(`Digit ${n} of 6`);

test.describe("verify email @p11 @smoke", () => {
  test.beforeEach(async ({ page }, info) => {
    void page;
    test.skip(info.project.name === "auth-prebuilt", "custom flow only");
  });

  test("no sign-up in this browser → /sign-up?verify=missing", async ({ page }) => {
    await openSignedOut(page, authUrl("/sign-up/verify"));
    await expect(page).toHaveURL(authUrlPattern("/sign-up", ".*verify=missing"), { timeout: 45_000 });
    await expect(page.getByTestId("auth-verify-missing")).toContainText("Open the link on the device you signed up on, or sign in.");
  });

  test("wrong code → verifying, then wrong_code; Resend → cooldown; boxes move with Backspace and arrows @state:V3VerifyEmail.default @state:V3VerifyEmail.verifying @state:V3VerifyEmail.wrong_code @state:V3VerifyEmail.resend_cooldown", async ({ page, telemetry }) => {
    await startSignUp(page, "wrongcode");
    await expect(page.getByText(/We sent a 6-digit code to e2e-signup-attempt-wrongcode/)).toBeVisible();

    // Keyboard: typing advances, ← / → move, Backspace on an empty box goes back.
    await box(page, 1).click();
    await page.keyboard.type("12");
    await expect(box(page, 3)).toBeFocused();
    await page.keyboard.press("ArrowLeft");
    await expect(box(page, 2)).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect(box(page, 3)).toBeFocused();
    await page.keyboard.press("Backspace");
    await expect(box(page, 2)).toBeFocused();
    await expect(box(page, 2)).toHaveValue("");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("Backspace");
    await expect(box(page, 1)).toHaveValue("");

    // The sixth digit submits; while Clerk checks it the step reads "Verifying…".
    const held = await holdClerkPost(page, /\/v1\/client\/sign_ups\/[^/]+\/attempt_verification/);
    await box(page, 1).click();
    await page.keyboard.type("000000");
    await held.seen;
    await expect(page.getByText("Verifying…").first()).toBeVisible();
    held.release();
    await expect(page.getByTestId("auth-code-error")).toHaveText("That code doesn't match. Check the latest email and try again.", { timeout: 30_000 });
    for (let n = 1; n <= 6; n++) await expect(box(page, n)).toHaveAttribute("aria-invalid", "true");

    await page.getByTestId("auth-resend").click();
    await expect(page.getByTestId("auth-resend-status")).toHaveText(/Code sent\. Resend in 0:5\d/, { timeout: 30_000 });
    await expect(page.getByTestId("auth-resend")).toHaveCount(0);
    await telemetry.expect("auth_verify_viewed", {}, { source: "client", count: 1 });
    await telemetry.expect("auth_verify_failed", {}, { source: "client", count: 1 });
    await telemetry.expect("auth_verify_resent", {}, { source: "client", count: 1 });
  });

  test("an expired code (Clerk's verification_expired) asks for a new one; Resend stays available @state:V3VerifyEmail.expired", async ({ page }) => {
    await startSignUp(page, "expired");
    // Clerk expires a code after 10 minutes; its answer is stood in for (Clerk is an outside party), the form is real.
    const origin = new URL(page.url()).origin;
    await page.route(/\/v1\/client\/sign_ups\/[^/]+\/attempt_verification/, (route) =>
      route.request().method() === "POST"
        ? route.fulfill(fapiError(origin, 422, "verification_expired", "This verification has expired. You must create a new one."))
        : route.continue(),
    );
    await box(page, 1).click();
    await page.keyboard.type("123456");
    await expect(page.getByTestId("auth-code-error")).toHaveText("This code has expired. Send a new one below.", { timeout: 30_000 });
    await expect(page.getByTestId("auth-resend")).toBeVisible();
  });

  test("pasting the right code creates the account and lands on onboarding", async ({ page, telemetry }) => {
    stageBOnly(test, "verifySuccess");
    await startSignUp(page, "success");
    await box(page, 1).click();
    await page.evaluate((code) => {
      const dt = new DataTransfer();
      dt.setData("text", code);
      document.activeElement?.dispatchEvent(new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true }));
    }, CLERK_TEST_CODE);
    await expect(page).toHaveURL(/\/onboarding/, { timeout: 60_000 });
    await telemetry.expect("auth_verify_completed", {}, { source: "client", count: 1 });
    await telemetry.expect("auth_signup_completed", {}, { source: "client", count: 1 });
  });
});

test.describe("verify · layout and a11y (gallery) @p11", () => {
  test.beforeEach(async ({ page }, info) => {
    void page;
    test.skip(info.project.name !== "chromium", "chromium project only");
  });

  test("one viewport at 80–150 % and on the base devices", async ({ page }) => {
    test.setTimeout(240_000);
    await checkGalleryStates(page, "verify", VERIFY_STATES);
  });

  test("axe: no violations in any board state, light and dark", async ({ page }) => {
    test.setTimeout(180_000);
    await checkGalleryAxe(page, "verify", VERIFY_STATES);
  });
});

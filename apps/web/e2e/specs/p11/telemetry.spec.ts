// Phase 11 client events with no other spec to carry them (phase-11 plan §10.1, §15 "Telemetry"; testing X6). @p11
//   - pwa_launch: the installed app opens on the manifest's start_url `/home?source=pwa`; reported once per tab;
//   - auth_oauth_returned: /sso-callback with no Google sign-in in progress (a visitor who came back without finishing
//     at Google) is reported as `cancelled` and lands on /sign-in?oauth=cancelled.
// The rest of §10.1 is asserted where its flow is tested (test/qa/p11-telemetry-coverage.test.ts lists where).
// Data: shared member A (a real row; read-only); signed-out visitor.
import { setupClerkTestingToken } from "@clerk/testing/playwright";
import { allowLocalhostDomainCookies } from "../../fixtures/auth";
import { expect, test } from "../review/_lib/review";

const PWA_V3_OFF = process.env.NEXT_PUBLIC_PWA_V3 === "off" || process.env.E2E_FLAGS_OFF === "1";

test.describe("P11 telemetry @p11", () => {
  test("pwa_launch: once per tab when the app opens on /home?source=pwa", async ({ page, member, telemetry }) => {
    test.skip(PWA_V3_OFF, "the v3 PWA island (AppSwBoot) is compiled with NEXT_PUBLIC_PWA_V3=on only");
    await member("A");
    await page.goto("/home?source=pwa", { waitUntil: "domcontentloaded" });
    await telemetry.expect("pwa_launch", { source: "pwa" }, { source: "client", count: 1, timeout: 30_000 });
    // A reload of the same tab is not a second launch; a plain visit never reports one.
    await page.goto("/home?source=pwa", { waitUntil: "domcontentloaded" });
    await page.goto("/home", { waitUntil: "domcontentloaded" });
    await page.waitForLoadState("load");
    // The island reports on mount: give a late duplicate time to arrive before counting (FIX-1, verify-1 tests m4: the
    // count returned as soon as it first matched 1).
    await page.waitForTimeout(3_000);
    await telemetry.expect("pwa_launch", { source: "pwa" }, { source: "client", count: 1 });
  });

  test("auth_oauth_returned: /sso-callback with no Google sign-in in progress → cancelled, back to sign-in", async ({ page, telemetry }) => {
    await allowLocalhostDomainCookies(page);
    await setupClerkTestingToken({ page });
    await page.goto("/sso-callback?redirect_url=%2Ftrain", { waitUntil: "domcontentloaded", timeout: 90_000 });
    await expect(page).toHaveURL(/\/sign-in\?.*oauth=cancelled/, { timeout: 60_000 });
    await expect(page.getByTestId("auth-oauth-cancelled")).toHaveText("Google sign-in was cancelled.");
    await telemetry.expect("auth_oauth_returned", { provider: "google", outcome: "cancelled" }, { source: "client", count: 1 });
  });
});

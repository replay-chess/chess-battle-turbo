// Checkout activating (phase-04 plan §12.4 `checkout/activating.spec.ts`; §4.9, §7.5, §8.5). @p4 @local-only
//
// The one flow with a brand-new Clerk user (fixtures/fresh-user.ts): signed up, provisioned onboarded (the row's
// onboarding columns and the Clerk claims, as provision-test-users.ts does it; completing onboarding through its API
// needs a membership, which is what this flow buys), not a member, never trialled. From /pricing the checkout
// (`source: "pricing"`) goes to the billing fake's hosted page, which returns to /checkout/activating?source=pricing&…
// &checkout_id=…; the fake's signed webhooks land → success → the countdown pauses while focus is inside the card
// and resumes when it leaves → the member arrives at the destination. Telemetry: `checkout_started`,
// `checkout_activation_succeeded`. Projects: desktop-1440 and iphone (`@smoke`).
// It creates a Clerk user: tagged `@clerk-signup` and skipped in every project unless E2E_ALLOW_SIGNUP=1
// (fixtures/clerk-signup.ts; CI's throwaway e2e jobs set it).
import { CLERK_SIGNUP_SKIP_REASON, CLERK_SIGNUP_TAG, clerkSignupAllowed } from "../../fixtures/clerk-signup";
import { markOnboardedForE2E, refreshSessionClaims } from "../../fixtures/auth";
import { DEVICES, FAMILY_DEVICE, expect, gotoOk, noDocumentScroll, skipOtherEngines, test, waitHydrated } from "../onboarding/_lib/p04";
import { V3_SITE } from "../../fixtures/p11-build";

test.describe.configure({ mode: "serial" });
test.skip(!clerkSignupAllowed(), CLERK_SIGNUP_SKIP_REASON);

for (const family of ["desktop", "iphone"] as const) {
  test.describe(`checkout activating · ${family}`, () => {
    test.use(DEVICES[FAMILY_DEVICE[family]]);

    test(
      `pricing → hosted checkout → activating → success → destination (${family})`,
      { tag: ["@p4", "@local-only", "@smoke", CLERK_SIGNUP_TAG, ...(family === "desktop" ? ["@state:V3CheckoutActivating.polling", "@state:V3CheckoutActivating.success"] : [])] },
      async ({ page, freshUser, upstream, telemetry }, testInfo) => {
        const skip = skipOtherEngines(testInfo, family);
        test.skip(skip !== null, skip ?? "");
        test.setTimeout(240_000);
        const user = await freshUser.create(`checkout-${family}`);
        await freshUser.signIn(page, user);
        await markOnboardedForE2E(user.email);
        await refreshSessionClaims(page);
        // The webhook comes 3 s after the return: `polling` is on screen first.
        await upstream.billingFor(user.email, { webhookDelayMs: 3_000, pendingUntilWebhook: true });

        await gotoOk(page, "/pricing");
        // The v3 pricing page's CTA on NEXT_PUBLIC_PUBLIC_V3 builds (Phase 11, FIX-1), today's PricingCard otherwise.
        const ctaId = V3_SITE ? "pricing-cta" : "pricing-subscribe";
        const cta = page.getByTestId(ctaId).filter({ visible: true }).first();
        await expect(cta).toHaveText(/start 7-day free trial/i, { timeout: 60_000 });
        await waitHydrated(page, `[data-testid="${ctaId}"]`);
        await cta.click();

        await expect(page).toHaveURL(/\/checkout\/activating\?(.*&)?source=pricing/, { timeout: 60_000 });
        // Plan §1 step 25: the return names /pricing as the destination (regression: D15, no redirect_url at all).
        expect(new URL(page.url()).searchParams.get("redirect_url")).toBe("/pricing");
        // The return carries only the provider's checkout id (no status or object ids: DESIGN "Activation").
        expect(new URL(page.url()).searchParams.get("checkout_id")).toMatch(/^[0-9a-f-]{36}$/);
        expect(new URL(page.url()).searchParams.get("status")).toBeNull();
        const card = page.getByTestId("activation-card");
        await expect(card).toHaveAttribute("data-state", "polling");
        await noDocumentScroll(page);
        await expect(card).toHaveAttribute("data-state", "success", { timeout: 60_000 });

        // The destination is where Continue (and the countdown) goes: the return path, here /pricing itself (the user is
        // onboarded).
        const cont = page.getByTestId("activation-continue").filter({ visible: true }).first();
        const destination = (await cont.getAttribute("href"))!;
        expect(destination).toBe("/pricing");
        // Focus inside the card holds the countdown; leaving it lets the countdown run out.
        const line = page.getByTestId("activation-state-line");
        await cont.focus();
        const held = await line.textContent();
        await page.waitForTimeout(2_500);
        await expect(page).toHaveURL(/\/checkout\/activating/);
        expect(await line.textContent(), "the countdown does not move while focus is inside").toBe(held);
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        await expect(page).toHaveURL((url) => `${url.pathname}${url.search}` === destination || url.pathname === destination.split("?")[0], { timeout: 20_000 });

        await telemetry.expect("checkout_started", { source: "pricing", is_trial: true }, { source: "client", count: 1 });
        await telemetry.expect("checkout_activation_succeeded", { source: "pricing", is_trial: true }, { source: "client", count: 1 });
      },
    );
  });
}

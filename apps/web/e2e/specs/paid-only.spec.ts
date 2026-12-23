import { test, expect } from "@playwright/test";
import { BILLING_PROVIDER_INFO } from "../../lib/billing/providers/info";

/**
 * Phase 0 regression: ReplayChess is paid-only. There is no guest demo, no
 * free tier, and every member API refuses signed-out callers.
 *
 * Phase 11 (plan §12.3 `paid-only.spec.ts`; interface check R0.1, R0.2): the main projects serve the v3 public site
 * (NEXT_PUBLIC_PUBLIC_V3 on), the flags-off project today's pages. The landing and footer checks assert whichever page
 * the server renders; the processors check of the privacy page moved to the v3 marketing spec (WP-B) on v3 builds.
 */
const V3_SITE = process.env.E2E_FLAGS_OFF !== "1" && process.env.NEXT_PUBLIC_PUBLIC_V3 !== "off";

test.describe("Paid-only product @public", () => {
  // P8 (phase-08 plan §0, §7.5) retargets `/try` with the public Learn pages: → /legends/positions when
  // LEARN_PUBLIC_V3 is on, → /pricing (as since P0) when it is off. The switch is read from the server under test the
  // way learn-redirects.spec.ts reads it: the public positions catalogue answers 200 only when it is on.
  test("the old guest demo redirects to pricing (to the public legend positions with LEARN_PUBLIC_V3 on)", async ({ page, request }) => {
    test.setTimeout(240_000);
    const catalogue = await request.get("/legends/positions", { maxRedirects: 0, timeout: 120_000 });
    const target = catalogue.status() === 200 ? /\/legends\/positions$/ : /\/pricing$/;
    for (const path of ["/try", "/try/some-position", "/try/game/abc", "/try/analysis/abc"]) {
      const res = await page.goto(path, { timeout: 120_000 });
      expect(res?.status(), path).toBeLessThan(400);
      await expect(page, path).toHaveURL(target);
      // Neither target is the old demo: no guest game is ever created.
      expect(new URL(page.url()).pathname, path).not.toMatch(/^\/try/);
    }
  });

  test("the demo-game API is gone", async ({ request }) => {
    const res = await request.post("/api/chess/create-demo-game", { data: {} });
    expect(res.status()).toBe(404);
  });

  test("landing page sells the trial, not a free sample", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByText(/start (7-day )?free trial/i).filter({ visible: true }).first()).toBeVisible({ timeout: 30_000 });
    const body = await page.locator("body").innerText();
    expect(body).not.toMatch(/no sign-?up/i);
    expect(body).not.toMatch(/try free\b/i);
    await expect(page.locator('a[href="/try"], a[href^="/try/"]')).toHaveCount(0);
  });

  test("footer links to the free trial", async ({ page }) => {
    await page.goto("/");
    if (V3_SITE) {
      // The v3 footer (MarketingFooter) lists Pricing under Product; the trial is the hero's first call to action.
      await expect(page.getByTestId("mkt-footer").getByRole("link", { name: "Pricing" })).toHaveAttribute("href", "/pricing");
      await expect(
        page.locator('[data-landing-cta="hero_trial"]').filter({ visible: true }).first(),
      ).toHaveAttribute("href", /^\/sign-up\?source=landing_hero/);
      return;
    }
    const footerTrial = page.locator("footer").getByRole("link", { name: "Free Trial" });
    await expect(footerTrial).toHaveAttribute("href", "/pricing");
  });

  test("sitemap no longer lists /try", async ({ request }) => {
    const xml = await (await request.get("/sitemap.xml")).text();
    expect(xml).not.toContain("/try");
  });

  test("member APIs refuse signed-out callers", async ({ request }) => {
    const analysis = await request.get("/api/analysis/does-not-exist");
    expect([401, 403]).toContain(analysis.status());
    // P3 (phase-03 plan §12.5): the review API is the paywalled read now; the legacy route above goes at H4.
    const review = await request.get("/api/review/cnotarealgameref00000000aa");
    expect(review.status()).toBe(401);
    const games = await request.get("/api/me/games");
    expect(games.status()).toBe(401);
    const checkout = await request.post("/api/checkout", { data: { plan: "monthly" } });
    expect([401, 403]).toContain(checkout.status());
  });

  test("privacy page lists the real processors", async ({ page }) => {
    test.skip(V3_SITE, "v3 legal pages: e2e/specs/public/marketing.spec.ts (WP-B) checks the processor list (plan §12.3)");
    await page.goto("/privacy");
    const body = await page.locator("body").innerText();
    for (const name of [BILLING_PROVIDER_INFO.displayName, "PostHog", "Sentry", "Clerk"]) expect(body).toContain(name);
    // Stripe appears only as the payment provider's own card processor (we never integrate it directly).
    expect(body).not.toMatch(/Stripe (?!to process)/);
  });
});

// The v3 landing (phase-11 plan S1, §12.3 `landing.spec.ts`, §9.1 `/` budget; boards V3Landing, V3iPhoneLanding,
// V3iPadLanding). Runs on an on-build (NEXT_PUBLIC_PUBLIC_V3=on, the Playwright config's default); the switch-off page is
// flags-off.spec.ts's. Signed out it is a static page: no Clerk, no TanStack Query, no analytics script before consent.
// Signed in (member A, a real Clerk session) the cookie hint swaps the CTAs. Data: the static page, member A's real
// session on rc-p11 (no write). @p11 @public
import AxeBuilder from "@axe-core/playwright";
import { mergeTests, type Page } from "@playwright/test";
import { test as authTest } from "../../fixtures/auth";
import { expect, test as telemetryTest } from "../../fixtures/telemetry";
import { publicOrigin } from "../../../lib/public-origin";
import { signInViaPricing as signIn } from "./_lib/sign-in";

const test = mergeTests(authTest, telemetryTest);
// Every page here is served by a shared `next dev` while other packages build: triple the per-test budget (Playwright's
// test.slow), never the assertions' own expectations.
test.beforeEach(() => test.slow());

/**
 * Requests a signed-out landing must never make (plan §12.3; D2, D6): PostHog, GA, Clerk. Document navigations are not
 * the page's own requests: `/` keeps Clerk's middleware (interface check R0.6, P5's landing rule), and on the Clerk
 * DEVELOPMENT instance a first visit is bounced through the dev-browser handshake (`…clerk.accounts.dev/v1/client/
 * handshake`, a 307 document redirect that production instances do not make). No script, XHR or image may reach them.
 */
function forbiddenRequests(page: Page): string[] {
  const hits: string[] = [];
  page.on("request", (r) => {
    if (r.resourceType() === "document") return;
    const url = r.url();
    if (/\/ingest\//.test(url) || /googletagmanager|google-analytics/.test(url) || /clerk\./.test(new URL(url).hostname)) hits.push(url);
  });
  return hits;
}

async function jsonLd(page: Page): Promise<unknown[]> {
  const texts = await page.locator('script[type="application/ld+json"]').allTextContents();
  return texts.map((t) => JSON.parse(t) as unknown);
}

test.describe("landing v3 signed out @p11 @public @smoke", () => {
  test("hero, CTAs with their sources, anchors, trial date after hydration, price cards @state:V3Landing.default @state:V3iPhoneLanding.default", async ({ page, isMobile }) => {
    const hits = forbiddenRequests(page);
    const scripts: string[] = [];
    const scriptUrls: string[] = [];
    page.on("response", async (r) => {
      if (r.url().includes("/_next/static/") && r.url().endsWith(".js")) {
        const text = await r.text().catch(() => "");
        scripts.push(text);
        if (text.includes("Missing queryFn")) scriptUrls.push(`${new URL(r.url()).pathname} (initiator ${r.request().frame()?.url() ?? "?"}, ${r.request().resourceType()})`);
      }
    });
    await page.goto("/", { waitUntil: "load" });
    await expect(page.getByTestId("landing-v3")).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(/Stop Repeating\s*The Same Mistakes/);
    await expect(page.getByTestId("marketing-navbar")).toHaveCount(0);

    const layout = isMobile ? "phone" : "row";
    const actions = page.getByTestId(`hero-actions-${layout}`);
    await expect(actions.getByRole("link", { name: /Start 7-day free trial/ })).toHaveAttribute("href", /\/sign-up\?source=landing_hero$/);
    await expect(actions.getByRole("link", { name: "See Pricing" })).toHaveAttribute("href", "/pricing");

    // The hero board is the curated example (a server-rendered SVG, no chess.js).
    await expect(page.getByRole("img", { name: /pawnstorm22, move 19/ })).toBeVisible();

    // The trial line: date-free in the HTML, the visitor's own date after hydration.
    const terms = page.locator('[data-testid^="landing-trial-terms-"]').filter({ visible: true }).first();
    await expect(terms).toHaveText(/^Then \$5\/month\. Cancel before \d{1,2} [A-Z][a-z]{2} and you won't be charged\.$/);

    // #how is deep-linkable.
    await page.goto("/#how");
    await expect(page.locator("#how")).toBeInViewport();
    await expect(page.locator("#how li")).toHaveCount(4);

    if (!isMobile) {
      // Price cards (desktop and iPad landscape): prices from the catalog, −17 %, sign-up with plan and source.
      await page.goto("/#pricing");
      const monthly = page.getByTestId("landing-price-monthly");
      const yearly = page.getByTestId("landing-price-yearly");
      await expect(monthly).toContainText("$5");
      await expect(yearly).toContainText("$50");
      await expect(yearly).toContainText("−17%");
      await expect(yearly).toContainText("About $4.17 a month, billed once a year.");
      await expect(monthly.getByRole("link", { name: "Start 7-day free trial" })).toHaveAttribute("href", "/sign-up?plan=monthly&source=landing_price_monthly");
      await expect(yearly.getByRole("link", { name: "Start 7-day free trial" })).toHaveAttribute("href", "/sign-up?plan=yearly&source=landing_price_yearly");
      // The coach is never "unlimited" on the landing (fair use, D22); the grade line comes from the thresholds.
      await expect(page.getByTestId("landing-coach-card")).toContainText("Mistake · loses about 10 win% points");
    }
    await expect(page.locator("main")).not.toContainText(/unlimited/i);

    expect(hits, "no PostHog, GA or Clerk request before consent on a static page").toEqual([]);
    expect(scriptUrls, "no TanStack Query chunk").toEqual([]);
    expect(scripts.some((t) => /@clerk\/(?:clerk-react|react|nextjs|shared)/.test(t)), "no Clerk chunk").toBe(false);
  });

  test("?plan=yearly is forwarded to the hero's sign-up link", async ({ page, isMobile }) => {
    await page.goto("/?plan=yearly");
    const actions = page.getByTestId(`hero-actions-${isMobile ? "phone" : "row"}`);
    await expect(actions.getByRole("link", { name: /Start 7-day free trial/ })).toHaveAttribute("href", "/sign-up?source=landing_hero&plan=yearly");
  });

  test("JSON-LD: SoftwareApplication with the Coaching offers and the trial", async ({ page }) => {
    await page.goto("/");
    const app = (await jsonLd(page)).find((d) => (d as { "@type"?: string })["@type"] === "SoftwareApplication") as
      | { applicationCategory: string; description: string; offers: { name: string; price: string }[] }
      | undefined;
    expect(app, "SoftwareApplication JSON-LD").toBeTruthy();
    expect(app!.applicationCategory).toBe("EducationalApplication");
    expect(app!.description).toMatch(/7-day free trial/);
    expect(app!.offers.map((o) => [o.name, o.price])).toEqual([
      ["Coaching Monthly", "5.00"],
      ["Coaching Yearly", "50.00"],
      ["Coaching Lifetime", "200.00"],
    ]);
    // seo-r1: the WebSite node, linked to the root Organization. Both on the deployment's public origin (fix-r22 B:
    // NEXT_PUBLIC_SITE_URL, lib/public-origin.ts), which is this server in an e2e run and the production site in production.
    const site = (await jsonLd(page)).find((d) => (d as { "@type"?: string })["@type"] === "WebSite") as { url: string; publisher: { "@id": string } } | undefined;
    expect(site?.url).toBe(publicOrigin());
    expect(site?.publisher["@id"]).toBe(`${publicOrigin()}/#organization`);
  });

  test("axe: no serious or critical violation on the landing", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByTestId("landing-v3")).toBeVisible();
    const res = await new AxeBuilder({ page }).include("main").analyze();
    const bad = res.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
    expect(bad.map((v) => `${v.id}: ${v.nodes.length}`)).toEqual([]);
  });

  test("landing_cta_clicked with the CTA's id; landing_section_viewed once per section", async ({ page, telemetry, isMobile }) => {
    await page.goto("/", { waitUntil: "load" });
    for (const id of ["how", "pricing"]) {
      const section = page.locator(`#${id}`);
      if (!(await section.isVisible())) continue;
      await section.scrollIntoViewIfNeeded();
      await telemetry.expect("landing_section_viewed", { section: id }, { source: "client", count: 1 });
    }
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.getByTestId(`hero-actions-${isMobile ? "phone" : "row"}`).getByRole("link", { name: "See Pricing" }).click();
    await telemetry.expect("landing_cta_clicked", { cta: "hero_pricing", signed_in: false }, { source: "client", count: 1 });
    await expect(page).toHaveURL(/\/pricing$/);
  });

  test("landing_viewed arrives exactly once, with the consent fixture", async ({ page, telemetry }) => {
    await page.goto("/");
    await expect(page.getByTestId("landing-v3")).toBeVisible();
    await telemetry.expect("landing_viewed", { signed_in: false }, { source: "client", count: 1 });
  });
});

// Interface check R0.6: P5's landing rule sends an onboarded MEMBER from `/` to /home in middleware, so the designed
// `signed_in` state is what a signed-in non-member sees: user R (non-member, onboarded; restored by the e2e global
// setup). Its header comes from the cookie hint, the CTAs swap without a request to Clerk on this static page.
test.describe("landing v3 signed in @p11", () => {
  test("user R: Play in the header, Today's Training and Your Patterns in the hero, See Your Plan on the cards @state:V3Landing.signed_in", async ({ page, isMobile }) => {
    await signIn(page, process.env.E2E_USER_R_EMAIL!);
    await page.goto("/");
    await expect(page).toHaveURL(/\/$/);
    await expect(page.locator('[data-rc-auth-hint="in"]').filter({ visible: true }).first()).toBeVisible();
    const actions = page.getByTestId(`hero-actions-${isMobile ? "phone" : "row"}`);
    await expect(actions).toHaveAttribute("data-signed-in", "1");
    await expect(actions.getByRole("link", { name: /Today's Training/ })).toHaveAttribute("href", "/home");
    await expect(actions.getByRole("link", { name: "Your Patterns" })).toHaveAttribute("href", "/train/weakness");
    await expect(actions.getByRole("link", { name: /Start 7-day free trial/ })).toHaveCount(0);
    if (!isMobile) {
      await expect(page.getByTestId("landing-price-yearly").getByRole("link", { name: "See Your Plan" })).toHaveAttribute("href", "/pricing");
    }
  });

  // fix-r16 item 3 (P12 dev tester pass: R had no way to sign out; /home and /play send a non-member to /pricing).
  test("user R signs out from the pricing header's account menu (desktop disc, phone menu)", async ({ page, isMobile }) => {
    await signIn(page, process.env.E2E_USER_R_EMAIL!);
    await page.goto("/pricing");
    await expect(page.locator('[data-rc-auth-hint="in"]').filter({ visible: true }).first()).toBeVisible({ timeout: 15_000 });
    if (isMobile) {
      await page.getByTestId("mkt-phone-menu").click();
      await expect(page.getByTestId("mkt-phone-profile")).toHaveAttribute("href", "/profile");
      await page.getByTestId("mkt-phone-sign-out").click();
    } else {
      const disc = page.getByTestId("mkt-account").filter({ visible: true });
      await disc.click();
      await expect(disc).toHaveAttribute("aria-expanded", "true");
      const menu = page.getByTestId("mkt-account-menu").filter({ visible: true });
      await expect(menu.getByRole("link", { name: "Your Profile" })).toHaveAttribute("href", "/profile");
      await menu.getByRole("link", { name: "Sign Out" }).click();
    }
    await expect(page).toHaveURL(/\/$/, { timeout: 30_000 });
    await expect(page.locator('[data-rc-auth-hint="out"]').filter({ visible: true }).first()).toBeVisible({ timeout: 15_000 });
    // Really signed out: a member page sends the visitor to sign in.
    await page.goto("/home");
    await expect(page).toHaveURL(/\/sign-in/, { timeout: 30_000 });
  });

  test("member A on `/` goes to /home (P5 landing rule, R0.6)", async ({ page }) => {
    await signIn(page, process.env.E2E_USER_A_EMAIL!);
    await page.goto("/");
    await expect(page).toHaveURL(/\/home(\?|$)/);
  });
});

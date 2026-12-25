// The v3 pricing page and the membership walls (phase-11 plan S2-S4, §12.3 `pricing.spec.ts`, §8.1; boards V3Pricing,
// V3PaywallHard, V3iPhonePricing, V3iPadPricing; D18). On-builds only (NEXT_PUBLIC_PUBLIC_V3=on, every project but
// flags-off): the pre-v3 page keeps its own spec, e2e/specs/pricing.spec.ts, in the flags-off project.
//
// Data (rc-p11 Postgres, through the product's own writers): signed out; user R (non-member, trial eligible: the e2e
// global setup restores the row), user Q (trial used, not a member: restored likewise), member A (entitled by the
// global setup); leased pool personas (scripts/dev/personas.ts): `payment_banner` (past_due → payment issue), `lapsed`
// (ended), `none` → `member` (a checkout that meets a membership: the server's real 409). Prices: $5 a month, $50 a
// year ("Save 17%", about $4.17 a month), $200 once for lifetime (lib/billing/plans.ts). Intercepted: only the checkout
// answers that come from the payment provider (a session URL, `payment_update_required`) and `not_configured`.
// @p11 @public
import AxeBuilder from "@axe-core/playwright";
import { mergeTests, type Page } from "@playwright/test";
import { test as authTest } from "../../fixtures/auth";
import { leasePersona } from "../../fixtures/lease";
import { letterEmail } from "../../fixtures/users";
import { expect, test as telemetryTest } from "../../fixtures/telemetry";
import { signInViaPricing as signIn } from "./_lib/sign-in";
import { e2eDatabaseUrl } from "../review/_lib/review";
import { userKey } from "../../../lib/rate-limit-db";
import { ACCOUNT_V3_ON } from "../../fixtures/account-v3";
import { BILLING_PROVIDER_INFO } from "../../../lib/billing/providers/info";

const test = mergeTests(authTest, telemetryTest);
// Every page here is served by a shared `next dev` while other packages build: triple the per-test budget (Playwright's
// test.slow), never the assertions' own expectations.
test.beforeEach(() => test.slow());

const V3_PAGE = process.env.E2E_FLAGS_OFF !== "1" && process.env.NEXT_PUBLIC_PUBLIC_V3 !== "off";
test.skip(!V3_PAGE, "v3 pricing page: on-builds only (the pre-v3 page is e2e/specs/pricing.spec.ts in flags-off)");

/** The visible copy of a test id (desktop and the narrow layouts draw some pieces twice, one hidden). */
const visible = (page: Page, id: string) => page.getByTestId(id).filter({ visible: true }).first();

async function openPricing(page: Page, query = "") {
  await page.goto(`/pricing${query}`, { waitUntil: "domcontentloaded" });
  await expect(page.getByTestId("pricing-v3")).toBeVisible();
  await expect(page.getByTestId("marketing-navbar")).toHaveCount(0);
  // The static first paint is the Suspense fallback; the island (query string, session, checkout) replaces it.
  await expect(page.locator('[data-testid="pricing-panel"][data-island="live"]')).toHaveCount(1, { timeout: 60_000 });
  // Signed in, the CTA area is a skeleton until Clerk and GET /api/me resolve (a cold `next dev` can take a while).
  await expect(page.getByTestId("pricing-cta-skeleton")).toHaveCount(0, { timeout: 90_000 });
  // Let the island's reads finish (viewer, return target): WebKit reports a fetch cut by the next page.goto as a page
  // error ("TypeError: Load failed"), which the console guard rightly refuses.
  await page.waitForLoadState("networkidle", { timeout: 30_000 }).catch(() => undefined);
}

/** The label `/api/return-target` gives a path (WP-C), else the section name the banner falls back to. */
async function expectedDestination(page: Page, path: string, fallback: string): Promise<string> {
  const res = await page.request.get(`/api/return-target?path=${encodeURIComponent(path)}`);
  if (res.status() !== 200) return fallback;
  const { data } = (await res.json()) as { data: { kind: string; label: string; verb: string } };
  const verb = { play: "Play", open: "Open", review: "Review", join: "Join" }[data.verb] ?? data.verb;
  return data.kind === "page" ? data.label : `${verb} · ${data.label}`;
}

/** One statement on the local e2e database (e2eDatabaseUrl refuses anything but a local or dev-branch Postgres). */
async function withDb(sql: (db: import("@repo/db").PrismaClient) => Promise<unknown>) {
  const { PrismaClient } = await import("@repo/db");
  const db = new PrismaClient({ datasourceUrl: e2eDatabaseUrl() });
  try {
    await sql(db);
  } finally {
    await db.$disconnect();
  }
}

test.describe("pricing v3 signed out @p11 @public @smoke", () => {
  test("monthly by default; yearly updates price, note, trial line and ?plan= without a navigation @state:V3Pricing.logged_out @state:V3Pricing.monthly @state:V3Pricing.yearly @state:V3iPhonePricing.logged_out @state:V3iPhonePricing.monthly @state:V3iPhonePricing.yearly", async ({ page, telemetry }) => {
    await openPricing(page);
    const amount = visible(page, "pricing-amount");
    await expect(amount).toContainText("$5");
    await expect(amount).not.toContainText("$5.");
    await expect(visible(page, "pricing-note")).toHaveText("Billed monthly. Cancel any time.");
    await expect(visible(page, "pricing-trial-terms")).toHaveText(/^Then \$5\/month\. Cancel before \d{1,2} [A-Z][a-z]{2} and you won't be charged\.$/);
    await expect(visible(page, "pricing-cta")).toHaveAttribute("href", "/sign-up?plan=monthly&source=pricing");

    // No document load and no RSC request: the plan is view state written with history.replaceState.
    let navigations = 0;
    page.on("request", (r) => {
      if (r.resourceType() === "document" || r.url().includes("_rsc=") || r.headers()["rsc"] === "1") navigations += 1;
    });
    await visible(page, "plan-toggle").getByRole("radio", { name: /Yearly/ }).click();
    await expect(amount).toContainText("$50");
    await expect(visible(page, "pricing-note")).toHaveText("About $4.17 a month, billed yearly. Save 17%.");
    await expect(visible(page, "plan-toggle")).toContainText("−17%");
    await expect(visible(page, "pricing-trial-terms")).toContainText("Then $50/year.");
    await expect(page).toHaveURL(/\/pricing\?plan=yearly$/);
    await expect(visible(page, "pricing-cta")).toHaveAttribute("href", "/sign-up?plan=yearly&source=pricing");
    expect(navigations, "the toggle makes no document or RSC request").toBe(0);
    await telemetry.expect("pricing_plan_toggled", { plan: "yearly" }, { source: "client", count: 1 });
  });

  test("?reason=required names the destination; Go back; an unsafe redirect_url is ignored @state:V3Pricing.required @state:V3iPhonePricing.required @state:V3PaywallHard.monthly @state:V3PaywallHard.yearly", async ({ page, isMobile, telemetry }) => {
    const dest = "/play";
    const label = await expectedDestination(page, dest, "Play");
    await openPricing(page, `?reason=required&redirect_url=${encodeURIComponent(dest)}`);
    const banner = visible(page, "pricing-banner-required");
    await expect(banner).toHaveAttribute("role", "status");
    await expect(banner).toContainText("Coaching needs a membership.");
    if (!isMobile) {
      await expect(banner).toContainText(`Start your 7-day free trial and you'll come back to ${label} after.`);
    } else {
      await expect(banner).toContainText("Start your 7-day free trial to keep going.");
    }
    await expect(visible(page, "pricing-cta")).toHaveAttribute("href", "/sign-up?plan=monthly&source=pricing&redirect_url=%2Fplay");
    await telemetry.expect("paywall_shown", { reason: "required", destination_kind: "page" }, { source: "client", count: 1 });
    // The paywall's yearly side (V3PaywallHard plan=yearly): the toggle keeps the banner and the return target.
    await visible(page, "plan-toggle").getByRole("radio", { name: /Yearly/ }).click();
    await expect(visible(page, "pricing-amount")).toContainText("$50");
    await expect(banner).toContainText("Coaching needs a membership.");
    await expect(visible(page, "pricing-cta")).toHaveAttribute("href", "/sign-up?plan=yearly&source=pricing&redirect_url=%2Fplay");

    // regression: pricing-banner-p8-slug (staging pass 8-9-11 m3): a legend position under P8's slug resolves to its
    // label (the return-target adapter derived its own position slugs and answered 204, so the banner said "Play").
    if (!isMobile) {
      const kt = "/play/legend/kasparov-topalov-1999?entry=detail";
      await openPricing(page, `?reason=required&redirect_url=${encodeURIComponent(kt)}`);
      await expect(visible(page, "pricing-destination")).toHaveText(/^Play · .*Kasparov vs .*Topalov$/, { timeout: 30_000 });
    }

    await openPricing(page, `?reason=required&redirect_url=${encodeURIComponent("https://evil.example/steal")}`);
    await expect(visible(page, "pricing-banner-required")).toContainText("to keep going.");
    await expect(page.locator("body")).not.toContainText("evil.example");
    await expect(visible(page, "pricing-cta")).toHaveAttribute("href", "/sign-up?plan=monthly&source=pricing");
  });

  test("?checkout=failed: the alert with Try Again (status=failed too) @state:V3Pricing.checkout_failed @state:V3iPhonePricing.checkout_failed", async ({ page, isMobile }) => {
    for (const q of ["?checkout=failed", "?status=failed"]) {
      await openPricing(page, q);
      const banner = visible(page, "pricing-banner-checkout-failed");
      await expect(banner).toHaveAttribute("role", "alert");
      await expect(banner).toContainText("Payment didn't go through.");
      await expect(banner).toContainText("You weren't charged.");
      if (!isMobile) await expect(banner.getByTestId("pricing-retry")).toHaveAttribute("href", "/sign-up?plan=monthly&source=pricing");
    }
  });

  test("FAQ: four questions that open with the keyboard; Help Center and fair-use links", async ({ page, isMobile, telemetry }) => {
    await openPricing(page);
    await expect(visible(page, "pricing-help-link")).toHaveAttribute("href", "/help#billing");
    await expect(visible(page, "pricing-fair-use")).toHaveAttribute("href", "/help#fair-use");
    await expect(page.locator("main")).not.toContainText(/unlimited/i);
    const faq = page.getByTestId("pricing-faq");
    if (isMobile) {
      await expect(faq).toBeHidden(); // V3iPhonePricing has no questions
      return;
    }
    const items = faq.locator("details");
    await expect(items).toHaveCount(4);
    await expect(faq.locator("summary")).toHaveText(["Can I cancel any time?", "Is there a free trial?", "Who handles payment?", "Switching monthly ↔ yearly?"]);
    await faq.locator("summary").first().focus();
    await page.keyboard.press("Enter");
    await expect(items.first()).toHaveAttribute("open", "");
    await expect(items.first()).toContainText("15-day money-back guarantee");
    // The provider is named from one place (BILLING_PROVIDER_INFO), as the merchant of record.
    await expect(faq).toContainText(BILLING_PROVIDER_INFO.displayName);
    await telemetry.expect("pricing_faq_opened", { question_id: "cancel" }, { source: "client", count: 1 });

    // FIX-1 (verify-1 UI m3): a short screen (150 % zoom of 1440×900) keeps the questions; the pricing panel scrolls to
    // them and the document does not.
    await page.setViewportSize({ width: 960, height: 600 });
    await expect(items).toHaveCount(4);
    await items.last().scrollIntoViewIfNeeded();
    await expect(items.last()).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 1), "the document does not scroll").toBe(true);
  });

  test("axe: no serious or critical violation (default, required, checkout_failed)", async ({ page }) => {
    for (const q of ["", "?reason=required&redirect_url=%2Fplay", "?checkout=failed"]) {
      await openPricing(page, q);
      const res = await new AxeBuilder({ page }).include("main").analyze();
      const bad = res.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
      expect(bad.map((v) => `${v.id}: ${v.nodes.length}`), `axe ${q || "default"}`).toEqual([]);
    }
  });

  test("JSON-LD: Coaching offers and the four questions", async ({ page }) => {
    await openPricing(page);
    const docs = (await page.locator('script[type="application/ld+json"]').allTextContents()).map((t) => JSON.parse(t) as Record<string, unknown>);
    const app = docs.find((d) => d["@type"] === "SoftwareApplication") as { offers: { name: string }[] } | undefined;
    expect(app?.offers.map((o) => o.name)).toEqual(["Coaching Monthly", "Coaching Yearly", "Coaching Lifetime"]);
    const faq = docs.find((d) => d["@type"] === "FAQPage") as { mainEntity: { name: string }[] } | undefined;
    expect(faq?.mainEntity.map((q) => q.name)).toEqual(["Can I cancel any time?", "Is there a free trial?", "Who handles payment?", "Switching monthly ↔ yearly?"]);
  });

  test("pricing_viewed once, signed out", async ({ page, telemetry }) => {
    await openPricing(page);
    await telemetry.expect("pricing_viewed", { state: "logged_out", banner: "none", plan_default: "monthly", has_redirect: false }, { source: "client", count: 1 });
  });
});

test.describe("pricing v3 one viewport on desktop and iPad landscape @p11", () => {
  for (const [name, viewport] of [
    ["1440x900", { width: 1440, height: 900 }],
    ["1280x800", { width: 1280, height: 800 }],
    ["iPad landscape 1194x834", { width: 1194, height: 834 }],
    ["1440 at 150 % (960x600)", { width: 960, height: 600 }],
    ["1440 at 125 % (1152x720)", { width: 1152, height: 720 }],
    ["1440 at 80 % (1800x1125)", { width: 1800, height: 1125 }],
  ] as const) {
    test(`the page never scrolls at ${name}`, async ({ page, isMobile }) => {
      test.skip(isMobile, "desktop viewports");
      await page.setViewportSize(viewport);
      for (const q of ["", "?reason=required&redirect_url=%2Fplay", "?checkout=failed"]) {
        await openPricing(page, q);
        await expect(visible(page, "pricing-cta")).toBeVisible();
        const m = await page.evaluate(() => ({ sh: document.scrollingElement!.scrollHeight, ih: innerHeight, sw: document.scrollingElement!.scrollWidth, iw: innerWidth }));
        expect(m.sh, `${name} ${q}: document height`).toBeLessThanOrEqual(m.ih);
        expect(m.sw, `${name} ${q}: no horizontal scroll`).toBeLessThanOrEqual(m.iw);
        const cta = await visible(page, "pricing-cta").boundingBox();
        expect(cta && cta.y + cta.height <= viewport.height, `${name} ${q}: CTA on screen`).toBe(true);
      }
    });
  }
});

test.describe("pricing v3 signed in @p11", () => {
  test("user Q (trial used): Start Coaching, billing starts today @state:V3Pricing.trial_used", async ({ page }) => {
    // letterEmail: the E2E_USER_Q_EMAIL secret, else Q's standard address (CI has no such secret: run 51739328910).
    await signIn(page, letterEmail("Q"));
    await openPricing(page);
    await expect(visible(page, "pricing-cta")).toHaveText(/Start Coaching/);
    await expect(visible(page, "pricing-trial-terms")).toHaveText("Your free trial has been used. Billing starts today.");
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Coaching built from your own games.");
  });

  test("member A: Your membership, the plan and Manage Billing @state:V3Pricing.member", async ({ page, isMobile }) => {
    await signIn(page, process.env.E2E_USER_A_EMAIL!);
    await openPricing(page);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Your membership");
    const membership = visible(page, "pricing-membership");
    await expect(membership).toContainText("Your plan");
    await expect(membership).toContainText("$5");
    await expect(visible(page, "pricing-membership-line")).toHaveText(/^Monthly · (renews|ends) \d{1,2} [A-Z][a-z]{2}$/);
    if (ACCOUNT_V3_ON) {
      // P10's Settings · Membership with account-v3 on (lib/billing/manage-billing.ts).
      const manage = isMobile ? visible(page, "pricing-cta") : visible(page, "pricing-manage");
      await expect(manage).toHaveAttribute("href", "/settings/membership");
    } else {
      // Tester F1 (975dac41): member A is fixture-entitled with no provider customer, so the portal route could only
      // bounce; the page says who handles billing instead and offers no portal link.
      const line = isMobile ? visible(page, "pricing-cta") : visible(page, "billing-support-line");
      await expect(line).toHaveText("Billing for this membership is handled by support: hello@playchess.tech");
      await expect(line.getByRole("link")).toHaveAttribute("href", "mailto:hello@playchess.tech");
      await expect(page.locator('a[href="/api/customer-portal"]')).toHaveCount(0);
    }
    await expect(page.getByTestId("plan-toggle")).toHaveCount(0);
  });

  test("tester F1: /pricing?portal=unavailable (the portal route found no billing account) explains it", async ({ page }) => {
    await signIn(page, process.env.E2E_USER_A_EMAIL!);
    await openPricing(page, "?portal=unavailable");
    const banner = visible(page, "pricing-banner-portal-unavailable");
    await expect(banner).toContainText("There's no online billing account for this membership.");
    await expect(banner).toContainText("Billing for this membership is handled by support: hello@playchess.tech");
  });

  test("fix-r23 B, paywall off: user R without a plan reads Free for now — no plan price as theirs, no Manage Billing, nothing to buy", async ({ page }) => {
    test.skip(!process.env.E2E_USER_R_EMAIL, "E2E_USER_R (non-member) not provisioned");
    // The e2e server runs with the paywall on (playwright.config.ts pins BILLING_PAYWALL=on), so the viewer answer is
    // made the one a BILLING_PAYWALL=off server gives R (lib/auth/membership.ts entitlementOf: state "none", entitled
    // false, member true, paywall false). Production on 2026-12-25 showed "YOUR PLAN · $5 / month · Manage Billing".
    await page.route(/\/api\/me(?:\?.*)?$/, async (route) => {
      const res = await route.fetch();
      const body = (await res.json()) as { data?: { entitlement?: Record<string, unknown> } };
      if (body.data?.entitlement) body.data.entitlement = { ...body.data.entitlement, paywall: false, member: true };
      await route.fulfill({ response: res, json: body });
    });
    await signIn(page, process.env.E2E_USER_R_EMAIL!);
    await openPricing(page);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Free for now");
    const column = visible(page, "pricing-membership");
    await expect(column).toContainText("Free for now");
    await expect(column).not.toContainText("Your plan");
    await expect(column).not.toContainText("$");
    await expect(page.getByText("Your plan", { exact: true }).filter({ visible: true })).toHaveCount(0);
    await expect(page.getByRole("link", { name: /Manage Billing/i })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /Manage Billing/i })).toHaveCount(0);
    await expect(page.getByTestId("pricing-lifetime")).toHaveCount(0);
    await expect(page.getByTestId("plan-toggle")).toHaveCount(0);
    await expect(visible(page, "pricing-cta").or(visible(page, "pricing-continue"))).toHaveAttribute("href", "/home");
  });

  test("member A from a stale 402: You're already a member · Continue", async ({ page }) => {
    await signIn(page, process.env.E2E_USER_A_EMAIL!);
    await openPricing(page, "?reason=required&redirect_url=%2Ftrain");
    const banner = visible(page, "pricing-banner-already-member");
    await expect(banner).toContainText("You're already a member.");
    await expect(banner.getByRole("link", { name: "Continue" })).toHaveAttribute("href", "/train");
  });

  test("tester F1 (293eb2ee): member A on /checkout/activating with a made-up checkout_id is 'already a member' — never thanked, no countdown", async ({ page }) => {
    await signIn(page, process.env.E2E_USER_A_EMAIL!);
    await page.goto("/checkout/activating?checkout_id=bogus123", { waitUntil: "domcontentloaded" });
    const card = page.getByTestId("activation-card");
    await expect(card).toHaveAttribute("data-state", "success");
    await expect(card).toContainText("You're already a member.");
    await expect(card).not.toContainText(/Thanks for joining|Taking you back/);
    await page.waitForTimeout(4_000);
    await expect(page).toHaveURL(/\/checkout\/activating/, { timeout: 1_000 });
  });
});

test.describe("pricing v3 leased personas @p11", () => {
  // These tests stand in for the provider with page.route(); a document navigation (the billing portal) made through the
  // v3 service worker would bypass the route (production builds register it on every page), so the worker is blocked.
  test.use({ serviceWorkers: "block" });
  test.describe.configure({ mode: "serial" });
  const poolReady = Boolean(process.env.E2E_POOL_01_EMAIL);

  // Trial eligible and signed in: a leased `none` persona. (User R is the plan's example, but on this shared database R's
  // email already sits in the trial ledger from earlier checkout runs, so the server answers trial_used for R: correct
  // behaviour, recorded in the WP-A hand-back.)
  test("trial-eligible user: the CTA posts /api/checkout {plan, source, returnPath}; 429 → the retry countdown @state:V3Pricing.logged_in", async ({ page, telemetry }, testInfo) => {
    test.skip(!process.env.E2E_POOL_01_EMAIL, "E2E pool users are not provisioned (E2E_POOL_01_EMAIL)");
    const user = await leasePersona("none", testInfo);
    await signIn(page, user.email);
    await openPricing(page, "?plan=yearly");
    const cta = visible(page, "pricing-cta");
    await expect(cta).toHaveText(/Start 7-day free trial/);
    let body: Record<string, unknown> | null = null;
    page.on("request", (r) => {
      if (new URL(r.url()).pathname === "/api/checkout" && r.method() === "POST") body = r.postDataJSON() as Record<string, unknown>;
    });
    // The real limiter (FIX-1, verify-1 tests m3: this used to fulfil the app's own route): the member's checkout bucket
    // takes 6 a minute (CHECKOUT_LIMIT), so six real checkouts (the upstream mock stands in for the provider) use it up
    // and the CTA's own POST is the server's 429.
    for (let i = 0; i < 6; i++) {
      const res = await page.request.post("/api/checkout", {
        data: { plan: "monthly", source: "pricing", returnPath: "/pricing" },
        headers: { "Idempotency-Key": crypto.randomUUID(), origin: new URL(page.url()).origin },
      });
      expect([200, 429], `checkout ${i + 1}: ${res.status()}`).toContain(res.status());
    }
    const limited = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/checkout" && r.request().method() === "POST");
    await cta.click();
    expect((await limited).status(), "the server's own limiter").toBe(429);
    await expect(visible(page, "pricing-checkout-countdown")).toContainText(/Try again in [01]:[0-9]{2}/);
    expect(body).toMatchObject({ plan: "yearly", source: "pricing", returnPath: "/checkout/activating?redirect_url=%2Fpricing%3Fplan%3Dyearly" });
    // This pool user's checkout bucket goes again, so the next test of the block (same lease slot) is not limited.
    const clerkUserId = (await page.request.get("/api/me").then((r) => r.json()) as { data?: { user?: { clerkUserId?: string } } }).data?.user?.clerkUserId;
    const session = (await page.context().cookies()).find((c) => /^__session/.test(c.name))?.value ?? "";
    const sub = clerkUserId ?? (JSON.parse(Buffer.from(session.split(".")[1] ?? "", "base64url").toString() || "{}") as { sub?: string }).sub;
    expect(sub, "the pool user's Clerk id").toBeTruthy();
    await withDb((db) => db.$executeRaw`DELETE FROM rate_limit_buckets WHERE key = ${userKey("checkout", sub!)}`);
    await telemetry.expect("pricing_cta_clicked", { state: "logged_in", plan: "yearly" }, { source: "client", count: 1 });
  });


  test("tester F2 (975dac41): /checkout/activating with a made-up checkout_id: couldn't find it — no plan, no price, no saved card", async ({ page }, testInfo) => {
    test.skip(!poolReady, "E2E pool users are not provisioned (E2E_POOL_01_EMAIL)");
    const user = await leasePersona("none", testInfo);
    await signIn(page, user.email);
    await page.goto("/checkout/activating?checkout_id=bogus123", { waitUntil: "domcontentloaded" });
    const card = page.getByTestId("activation-card");
    // The RSC first paint already answers it (database only): it never shows "Confirming your payment" first.
    await expect(card).toHaveAttribute("data-state", "not_found");
    await expect(card).toContainText("No open checkout for this link.");
    await expect(card.getByTestId("activation-see-plans")).toHaveAttribute("href", "/pricing");
    await expect(page.getByTestId("plan-summary-aside")).toHaveCount(0);
    await expect(card).not.toContainText(/card was saved|\$\d/i);
  });

  test("past due (payment_banner): the payment banner links to the billing portal, or names support without a customer", async ({ page }, testInfo) => {
    test.skip(!poolReady, "E2E pool users are not provisioned (E2E_POOL_01_EMAIL)");
    const user = await leasePersona("payment_banner", testInfo);
    // The persona reset leaves billingCustomerId as it was; the banner follows the viewer's hasBillingPortal (tester F1).
    const seen = { customer: null as string | null };
    await withDb(async (db) => {
      const rows = await db.$queryRaw<{ c: string | null }[]>`SELECT "billingCustomerId" AS c FROM users WHERE email = ${user.email}`;
      seen.customer = rows[0]?.c ?? null;
    });
    await signIn(page, user.email);
    await openPricing(page);
    const banner = visible(page, "pricing-banner-payment");
    if (seen.customer) {
      await expect(banner).toContainText("The last renewal payment failed. Update your payment method.");
      await expect(banner.getByTestId("pricing-portal-link")).toHaveAttribute("href", "/api/customer-portal");
    } else {
      await expect(banner).toContainText("The last renewal payment failed. Billing for this membership is handled by support: hello@playchess.tech");
      await expect(banner.getByTestId("pricing-portal-link")).toHaveCount(0);
    }
  });

  test("lapsed: a member page lands on /pricing?reason=ended (D18); Start Coaching", async ({ page }, testInfo) => {
    test.skip(!poolReady, "E2E pool users are not provisioned (E2E_POOL_01_EMAIL)");
    const user = await leasePersona("lapsed", testInfo, 1);
    await signIn(page, user.email);
    // fix-r13 item 5: with `review-lapsed-read` on (the dev flag set) a lapsed member reads /games by design (P3-Q1,
    // B26): it stays, read-only. The member page they cannot open is then /train.
    const lapsedRead = /(?:^|,)\s*review-lapsed-read:on\b/.test(process.env.FLAGS_OVERRIDE ?? "");
    let target = "/games";
    if (lapsedRead) {
      await page.goto("/games");
      await expect(page.getByRole("heading", { level: 1, name: "My games" })).toBeVisible({ timeout: 30_000 });
      await expect(page).toHaveURL(/\/games$/);
      target = "/train";
    }
    await page.goto(target);
    await expect(page).toHaveURL(new RegExp(`/pricing\\?reason=ended&redirect_url=${encodeURIComponent(target)}`), { timeout: 30_000 });
    const banner = visible(page, "pricing-banner-ended");
    await expect(banner).toContainText(/^Your membership ended on \d{1,2} [A-Z][a-z]{2}\. Renew to pick up where you left off\.$/);
    await expect(visible(page, "pricing-cta")).toHaveText(/Start Coaching/);
  });

  test("a checkout that meets a live membership (409) shows the member view", async ({ page }, testInfo) => {
    test.skip(!poolReady, "E2E pool users are not provisioned (E2E_POOL_01_EMAIL)");
    const user = await leasePersona("none", testInfo);
    await signIn(page, user.email);
    await openPricing(page);
    await expect(visible(page, "pricing-cta")).toHaveText(/Start 7-day free trial/);
    // `next dev` compiles /api/checkout on first use (24-155 s measured under the shared load), longer than api()'s 15 s
    // client timeout: warm it with a body the route refuses (400 validation_failed, no side effect).
    await page.request.post("/api/checkout", { data: {}, timeout: 240_000 });
    // The membership lands between the page view and the click (another tab, the webhook): the server answers 409.
    await leasePersona("member", testInfo);
    await visible(page, "pricing-cta").click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Your membership", { timeout: 30_000 });
  });

  test("402 payment_update_required from the provider check → the billing portal", async ({ page }, testInfo) => {
    test.skip(!poolReady, "E2E pool users are not provisioned (E2E_POOL_01_EMAIL)");
    const user = await leasePersona("none", testInfo);
    await signIn(page, user.email);
    await openPricing(page);
    // The provider says the customer's card failed (its subscription list, an outside party): the server's answer.
    await page.route("**/api/checkout", (route) =>
      route.fulfill({ status: 402, contentType: "application/json", body: JSON.stringify({ error: { code: "payment_update_required", message: "Update your payment method to continue.", details: { portalUrl: "/api/customer-portal" }, requestId: "e2e" } }) }),
    );
    await page.route("**/api/customer-portal", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<title>portal</title>" }));
    await visible(page, "pricing-cta").click();
    await expect(page).toHaveURL(/\/api\/customer-portal$/);
  });
});

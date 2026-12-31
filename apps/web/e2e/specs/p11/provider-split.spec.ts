// The provider split (phase-11 plan D2, D3, §13.2 WP0 acceptance 1; interface check R0.1, R0.3). @p11 @smoke
//
// On a build with NEXT_PUBLIC_PUBLIC_V3=on, Clerk and TanStack Query leave the root layout: a static page outside the
// provider layouts (the (system) page /too-many-requests in the v3 chrome) loads no clerk-js and no TanStack chunk,
// and its header knows the visitor from Clerk's cookie alone (lib/auth/auth-hint.ts). Soft navigation across the
// boundary (static page → /sign-in → signed in → /home → static page → /pricing) keeps working with no console error
// (the console guard fixture fails the test on one): Clerk mounts and unmounts with the provider layouts, the
// QueryClient is the tab's singleton. The cookie names the development instance sets are attached to the report.
//
// The landing `/` is still the pre-v3 page in this build (WP-A ships the v3 landing; its spec repeats the no-Clerk
// check on `/`). Data: shared members A (member) and R (never trialled), signed in by Clerk ticket; nothing is written.
import type { Page, Request } from "@playwright/test";
import { clerk, setupClerkTestingToken } from "@clerk/testing/playwright";
import { test, expect } from "../../fixtures";
import { allowLocalhostDomainCookies, ensureViewer } from "../../fixtures/auth";

const V3_OFF = process.env.NEXT_PUBLIC_PUBLIC_V3 === "off";
const STATIC_PAGE = "/too-many-requests";

/**
 * The page's First Load JS (the chunks its HTML references) and every script it loads later. Links into provider
 * routes are not prefetched (components/marketing/nav.ts), but a link to another pre-v3 marketing page may be, so the
 * chunk-family check reads the First Load chunks; Clerk's own clerk-js (its CDN host) must never load at all.
 */
async function firstLoadScripts(page: Page, html: string) {
  const urls = [...new Set([...html.matchAll(/src="(\/_next\/static\/chunks\/[^"]+\.js)"/g)].map((m) => m[1]!))];
  const bodies = await Promise.all(urls.map(async (u) => ({ url: u, body: await (await page.request.get(u)).text() })));
  return {
    count: bodies.length,
    clerk: bodies.filter((s) => /@clerk\/(?:clerk-react|react|nextjs|shared)/.test(s.body)).map((s) => s.url),
    tanstack: bodies.filter((s) => s.body.includes("Missing queryFn")).map((s) => s.url),
  };
}

function clerkJsLoads(page: Page) {
  const urls: string[] = [];
  const onRequest = (req: Request) => {
    if (req.resourceType() === "script" && /clerk/i.test(new URL(req.url()).hostname)) urls.push(req.url());
  };
  page.on("request", onRequest);
  return urls;
}

/** Counts document loads: a soft navigation fetches RSC payloads only. */
function countDocuments(page: Page) {
  let n = 0;
  const onRequest = (req: Request) => {
    if (req.resourceType() === "document" && req.frame() === page.mainFrame()) n++;
  };
  page.on("request", onRequest);
  return { get: () => n };
}

async function softPush(page: Page, path: string) {
  await page.evaluate((p) => (window as unknown as { next: { router: { push: (u: string) => void } } }).next.router.push(p), path);
  await page.waitForURL((u) => u.pathname === path, { timeout: 60_000 });
}

test.describe("provider split @p11 @smoke", () => {
  test.skip(V3_OFF, "a NEXT_PUBLIC_PUBLIC_V3=off build keeps the root providers (flags-off covers it)");

  test("a static v3 page signed out loads no Clerk and no TanStack Query, and its header says signed out @public", async ({ page }) => {
    const clerkJs = clerkJsLoads(page);
    const res = await page.goto(STATIC_PAGE, { waitUntil: "load", timeout: 60_000 });
    expect(res?.status()).toBe(200);
    await expect(page.getByTestId("mkt-topnav")).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("data-rc-auth", "out");
    await expect(page.locator('[data-rc-auth-hint="out"]').first()).toBeAttached();
    const found = await firstLoadScripts(page, await res!.text());
    expect(found.count, "First Load chunks").toBeGreaterThan(3);
    expect(found.clerk, "no Clerk bindings in the First Load JS").toEqual([]);
    expect(found.tanstack, "no TanStack Query in the First Load JS").toEqual([]);
    // Idle time after hydration (prefetches, lazy islands): clerk-js never loads and nothing defines window.Clerk.
    await page.waitForTimeout(3_000);
    expect(clerkJs, "no clerk-js script").toEqual([]);
    expect(await page.evaluate(() => "Clerk" in window), "window.Clerk").toBe(false);
  });

  test("soft navigation across the boundary: static → sign-in → signed in → /home → static → /pricing", async ({ page, context }, testInfo) => {
    test.setTimeout(240_000);
    await allowLocalhostDomainCookies(page);
    await setupClerkTestingToken({ page });
    await page.goto(STATIC_PAGE, { waitUntil: "load", timeout: 60_000 });
    const documents = countDocuments(page);

    // Static page (no Clerk) → /sign-in (Clerk mounts with the (auth) layout's AppProviders).
    await page.getByRole("link", { name: "Sign In", exact: true }).click();
    await page.waitForURL((u) => u.pathname === "/sign-in", { timeout: 60_000 });
    await page.waitForFunction(() => Boolean((window as unknown as { Clerk?: { loaded?: boolean } }).Clerk?.loaded), null, { timeout: 60_000 });
    // The custom form (auth-v3 on, the main servers) or Clerk's prebuilt component (the auth-prebuilt server).
    await expect(page.locator("form.auth-form, .cl-rootBox, .cl-signIn-root").first()).toBeVisible({ timeout: 60_000 });

    // Sign in as member A (Clerk ticket), then record the cookie names the development instance set.
    await clerk.signIn({ page, emailAddress: process.env.E2E_USER_A_EMAIL! });
    const viewer = await ensureViewer(page);
    expect(viewer.onboarded).toBe(true);
    const names = (await context.cookies()).map((c) => c.name).filter((n) => /^__(client_uat|session)/.test(n));
    expect(names.some((n) => n.startsWith("__client_uat"))).toBe(true);
    expect(names.some((n) => n.startsWith("__session"))).toBe(true);
    const recorded = JSON.stringify([...new Set(names)].sort());
    await testInfo.attach("clerk-cookie-names", { body: recorded, contentType: "application/json" });
    // Printed for the WP0 hand-back (lib/auth/auth-hint.ts records the names; the values are never printed).
    console.log(`[p11-spike] ${testInfo.project.name} Clerk cookie names: ${recorded}`);

    // → /home (the (app) layout's providers; the shell renders for a member).
    await softPush(page, "/home");
    await expect(page.getByTestId("app-shell")).toBeVisible({ timeout: 60_000 });

    // → the static page again: no Clerk under it, and the header knows the member from the cookie alone.
    await softPush(page, STATIC_PAGE);
    await expect(page.getByTestId("mkt-topnav")).toBeVisible();
    await expect(page.locator('[data-rc-auth-hint="in"]').first()).toBeAttached({ timeout: 15_000 });
    await expect(page.getByRole("link", { name: "Play", exact: true }).first()).toBeVisible();

    // → /pricing (its layout mounts Clerk again; useAuth resolves to the member).
    await softPush(page, "/pricing");
    await page.waitForFunction(() => Boolean((window as unknown as { Clerk?: { user?: { id?: string } } }).Clerk?.user?.id), null, {
      timeout: 60_000,
    });
    // The v3 pricing page in the v3 chrome (the member view: "Your membership").
    await expect(page.getByTestId("mkt-topnav")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText("Your membership").filter({ visible: true }).first()).toBeVisible({ timeout: 60_000 });
    expect(documents.get(), "every step was a soft navigation").toBe(0);
  });

  test.describe("checkout stub", () => {
    // The POST is answered by page.route() below. A request from a page the v3 service worker controls bypasses the route
    // in WebKit, so the real /api/checkout answered, the page left for the upstream mock's hosted checkout (paid at once)
    // and read-only user R became a trialing member for every later spec (P11 round 3: paywall, spectate and weakness
    // paywall reds). The worker is blocked here and the stub's own answer is asserted, so a bypass fails this test.
    test.use({ serviceWorkers: "block" });

    test("a non-member's checkout from /pricing reaches POST /api/checkout after a soft navigation from a static page", async ({ nonMemberPage: page }) => {
      test.setTimeout(240_000);
      await page.goto(STATIC_PAGE, { waitUntil: "load", timeout: 60_000 });
      const documents = countDocuments(page);
      await softPush(page, "/pricing");
      // The v3 pricing CTA (a trial or "Start Coaching", both POST /api/checkout for a signed-in non-member).
      const subscribe = page.locator('[data-testid="pricing-cta"]:visible').first();
      await expect(subscribe).toBeVisible({ timeout: 60_000 });
      // The provider-neutral billing route is reached; the response is stubbed (a 4xx, which the console guard leaves to
      // the response rule) so no payment-provider session is ever created.
      await page.route("**/api/checkout", (route) =>
        route.fulfill({
          status: 400,
          contentType: "application/json",
          body: JSON.stringify({ error: { code: "bad_request", message: "Stubbed by the spec.", requestId: "spec" } }),
        }),
      );
      const answered = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/checkout" && r.request().method() === "POST", { timeout: 60_000 });
      await subscribe.click();
      const response = await answered;
      const body = response.request().postDataJSON() as Record<string, unknown> | null;
      expect(body).not.toBeNull();
      expect(body!.source).toBe("pricing");
      // The spec's stub answered (no provider session was created) and the page stayed on /pricing.
      expect(response.status()).toBe(400);
      expect(((await response.json()) as { error: { message: string } }).error.message).toBe("Stubbed by the spec.");
      expect(new URL(page.url()).pathname).toBe("/pricing");
      expect(documents.get()).toBe(0);
    });
  });
});

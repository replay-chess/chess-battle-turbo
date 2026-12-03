// Error pages (phase-11 plan §4 S16–S18, §12.3 `errors.spec.ts`, owner test script step 4; WP-D), with the three P11
// switches on (the main projects' servers):
//   - root 404 (static, both chromes): signed out → status 404, marketing header, search "pricing" lists Pricing, Enter
//     opens it; signed in as member A → status 404, the static shell frame and never the marketing header (the
//     attribute is set before the first paint), Go home → /home;
//   - in-shell 404 after notFound() (/train/session/<bad ref>/summary): status 404, the real shell, and the member's
//     search finds member A's own game against tal_fan_77 (P3 review seed rows, /api/me/search);
//   - missing_game: /game/<missing> and member A's real game opened by member B → the same "Game Not Found", 404;
//   - scanner probes (/wp-login.php) → a bare 404 with no Clerk headers;
//   - /dev/throw: (app) page → 500 in the shell, Event ID (12 hex shown, 32 copied), Report → "Report sent with event …"
//     (POST /api/feedback carries the id; no Sentry DSN locally), Try again twice → "Still not working…"; marketing and
//     auth → 500 in the marketing chrome; root → the root boundary; layout → the global error page with every
//     stylesheet blocked, black in the dark scheme, "Clear Cached Data and Reload" after three loads.
// Data: members A and B of the rc-p11 database (the P3 review seed of member A: GAME vs tal_fan_77), Clerk development
// users; nothing is written except what the product writes on a page view.
import type { Page, Response } from "@playwright/test";
import { expect, hideDevOverlay, test } from "../review/_lib/review";

test.describe("error pages @p11", () => {
  // Error pages log the failure they show (500 responses, the thrown error): reported, not failed on.
  test.use({ consoleGuard: "report" });
  test.setTimeout(300_000);
  // `next dev` draws its error overlay over the pages under test (a production build has none).
  test.beforeEach(async ({ page }) => hideDevOverlay(page));

  async function go(page: Page, path: string): Promise<Response> {
    const res = await page.goto(path, { waitUntil: "domcontentloaded", timeout: 120_000 });
    expect(res, path).not.toBeNull();
    return res!;
  }

  const visibleFrame = (page: Page) => page.locator("[data-nf-frame]:visible");
  /** The real shell's navigation: the sidebar / rail, or the tab bar on phones. */
  const shellNav = (page: Page) => page.locator("[data-rc-nav] nav:visible, [data-rc-tabbar] nav:visible").first();

  test("root 404 signed out: marketing chrome, search, Enter opens the first result @smoke @state:V3Error404.signed_out @state:V3iPhoneError404.default", async ({ page, telemetry }) => {
    const res = await go(page, "/blog/no-such-section/no-such-post");
    expect(res.status()).toBe(404);
    await expect(page.locator("html")).toHaveAttribute("data-rc-nf", "out");
    await expect(page.getByTestId("nf-frame-marketing")).toBeVisible();
    await expect(page.getByTestId("nf-frame-shell")).toBeHidden();
    const frame = visibleFrame(page);
    await expect(frame.getByRole("heading", { level: 1, name: "Page Not Found" })).toBeVisible();
    await expect(frame.getByTestId("not-found-path")).toHaveText("404 · /blog/no-such-section/no-such-post");
    await expect(frame.getByRole("list", { name: "Popular pages" }).getByRole("link")).toHaveText([/Play/, /How coaching works/, /Pricing/]);
    const search = frame.getByRole("searchbox", { name: "Search ReplayChess" });
    // regression: not-found-search-layout-shift (staging pass 8-9-11 m4): the list keeps the room of four rows, so the
    // centred column (heading, field) never moves as the results change.
    const top = async () => Math.round((await frame.getByRole("heading", { level: 1, name: "Page Not Found" }).boundingBox())!.y);
    const resting = await top();
    await search.fill("pricing");
    await expect(frame.getByRole("list", { name: "Search results" }).getByRole("link").first()).toContainText("Pricing");
    await expect(frame.getByTestId("not-found-live")).toHaveText(/\d+ results?/);
    expect(await top(), "results").toBe(resting);
    await search.fill("zzqqxx");
    await expect(frame.getByText("Nothing matches “zzqqxx”. The help center has guides for every page.")).toBeVisible();
    expect(await top(), "no results").toBe(resting);
    await search.press("Escape");
    await expect(search).toHaveValue("");
    await search.fill("pricing");
    await expect(frame.getByRole("list", { name: "Search results" }).getByRole("link").first()).toContainText("Pricing");
    await search.press("Enter");
    await page.waitForURL(/\/pricing$/, { timeout: 120_000, waitUntil: "commit" });
    // Once for the shown chrome, never with the typed text (only its length and the result count).
    await telemetry.expect("error_404_viewed", { variant: "signed_out" }, { source: "client", count: 1 });
    telemetry.forbid("zzqqxx");
    await telemetry.expect("error_404_search", { q_len: 7 }, { source: "client" });
    await telemetry.expect("error_404_result_clicked", { rank: 0 }, { source: "client", count: 1 });
  });

  test("root 404 signed out on an unmatched URL (/nope): 404, not a sign-in redirect", async ({ page }) => {
    const res = await go(page, "/nope");
    expect(res.status()).toBe(404);
    await expect(page.getByTestId("nf-frame-marketing")).toBeVisible();
  });

  test("the server search finds the public catalogue (legends) on the static 404", async ({ page }) => {
    await go(page, "/blog/a/b");
    // Hydrated and settled first (under `next dev` a Fast Refresh rebuild can cut a search typed during hydration).
    await page.waitForLoadState("networkidle", { timeout: 60_000 }).catch(() => undefined);
    const frame = visibleFrame(page);
    await frame.getByRole("searchbox", { name: "Search ReplayChess" }).fill("kasparov");
    await expect(frame.locator('[data-testid="not-found-row"][data-type="legend"]').first()).toContainText("Garry Kasparov", { timeout: 60_000 });
  });

  test("root 404 signed in (member A) @smoke: the static shell frame, no marketing header at first paint; Go home → /home @state:V3Error404.signed_in", async ({ page, member }) => {
    await member("A");
    const res = await go(page, "/nope");
    expect(res.status()).toBe(404);
    // Before any script of the page ran past the inline hint, the attribute already picks the shell.
    expect(await page.evaluate(() => document.documentElement.getAttribute("data-rc-nf"))).toBe("member");
    await expect(page.getByTestId("nf-frame-marketing")).toBeHidden();
    await expect(page.getByTestId("nf-frame-shell")).toBeVisible();
    const frame = visibleFrame(page);
    await expect(frame.getByRole("navigation", { name: "Main navigation" }).first()).toBeVisible();
    await expect(frame.getByRole("list", { name: "Popular pages" }).getByRole("link")).toHaveText([/Play/, /How coaching works/, /Mistake Bank/]);
    await frame.getByTestId("not-found-home").click();
    await page.waitForURL(/\/home$/, { timeout: 120_000 });
  });

  test("in-shell 404 after notFound(): 404 in the shell; the member's search finds their own game", async ({ page, member }) => {
    await member("A");
    const res = await go(page, "/train/session/no-such-session-ref/summary");
    expect(res.status()).toBe(404);
    await expect(page.getByRole("heading", { level: 1, name: "Page Not Found" })).toBeVisible({ timeout: 60_000 });
    await expect(shellNav(page)).toBeVisible();
    await expect(page.getByRole("link", { name: "Go home" })).toHaveAttribute("href", "/home");
    const search = page.getByRole("searchbox", { name: "Search ReplayChess" });
    await search.fill("tal_fan");
    const game = page.locator('[data-testid="not-found-row"][data-type="game"]').first();
    await expect(game).toContainText("vs tal_fan_77", { timeout: 60_000 });
    await expect(game).toHaveAttribute("href", /^\/review\/[^/]+$/);
  });

  // Member A's private game (the Opera game against the engine: bot games are private to their player; live member
  // games are watchable by members by design, owner Q3, so they are not "someone else's game" for this check).
  test("missing_game @smoke: a missing ref and member A's real game opened by member B give the same 404 @state:V3Error404.missing_game", async ({ page, member, seeded }) => {
    await member("B");
    const missing = await go(page, "/game/doesnotexist");
    expect(missing.status()).toBe(404);
    const body = page.getByTestId("game-not-found");
    await expect(body.getByRole("heading", { level: 1, name: "Game Not Found" })).toBeVisible();
    await expect(body.getByTestId("not-found-path")).toHaveText("Game · /game/doesnotexist");
    // innerText follows the label's text-transform (upper case): compare case-insensitively on the path line.
    const text = async () => (await body.innerText()).replace(/game · \/game\/\S+/i, "Game · <ref>");
    const missingText = await text();
    const foreign = await go(page, `/game/${seeded.CLEAN}`);
    expect(foreign.status()).toBe(404);
    await expect(body.getByRole("heading", { level: 1, name: "Game Not Found" })).toBeVisible();
    expect(await text()).toBe(missingText);
    await expect(body.getByRole("link", { name: "Go to my games" })).toHaveAttribute("href", "/games");
    await expect(body.getByRole("link", { name: "New game" })).toHaveAttribute("href", "/play");
  });

  test("scanner probes: a bare 404 without Clerk", async ({ request }) => {
    for (const probe of ["/wp-login.php", "/.env", "/.git/config", "/phpmyadmin"]) {
      const res = await request.get(probe, { maxRedirects: 0 });
      expect(res.status(), probe).toBe(404);
      expect(Object.keys(res.headers()).filter((h) => h.startsWith("x-clerk")), probe).toEqual([]);
      expect(await res.text(), probe).toBe("");
    }
  });

  test("500 in the shell: Event ID, Copy, Report, Try again twice @smoke @state:V3Error500.default @state:V3Error500.report_form @state:V3Error500.reported @state:V3Error500.retrying @state:V3Error500.failed_again @state:V3iPhoneError500.default @state:V3iPhoneError500.report_form @state:V3iPhoneError500.reported @state:V3iPhoneError500.retrying @state:V3iPhoneError500.failed_again", async ({ page, member, browserName, telemetry }) => {
    await member("A");
    if (browserName === "chromium") await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
    const res = await go(page, "/dev/throw?where=page");
    expect(res.status()).toBe(500);
    await expect(shellNav(page)).toBeVisible({ timeout: 60_000 });
    const body = page.getByTestId("error-500");
    await expect(body.getByRole("heading", { level: 1, name: "Something Went Wrong" })).toBeVisible({ timeout: 60_000 });
    await expect(body.getByText("Error on our side")).toBeVisible();
    const id = body.getByTestId("event-id-value");
    await expect(id).toHaveText(/^[0-9a-f]{12}$/);
    const full = (await id.getAttribute("data-full"))!;
    expect(full).toMatch(/^[0-9a-f]{32}$/);
    expect(full.startsWith((await id.innerText()).trim())).toBe(true);
    await body.getByTestId("event-id-copy").click();
    if (browserName === "chromium") {
      await expect(body.getByTestId("event-id-copy")).toContainText("Copied");
      expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(full);
    }

    await body.getByTestId("error-report-open").click();
    const message = body.getByRole("textbox", { name: "What were you doing? (optional)" });
    await expect(message).toBeFocused();
    await message.fill("I opened a page that does not work");
    const sent = page.waitForRequest((r) => r.url().endsWith("/api/feedback") && r.method() === "POST");
    await body.getByTestId("error-report-send").click();
    const posted = (await sent).postDataJSON() as { eventId: string; message: string; path: string };
    expect(posted).toEqual({ eventId: full, message: "I opened a page that does not work", path: "/dev/throw/app" });
    await expect(body.getByTestId("error-reported")).toHaveText(`Report sent with event ${full.slice(0, 12)}. Thank you.`, { timeout: 60_000 });
    await expect(body.getByTestId("error-report-open")).toHaveCount(0);
    await telemetry.expect("error_500_viewed", { boundary: "app" }, { source: "client" });
    await telemetry.expect("error_500_report_sent", { has_message: true }, { source: "client", count: 1 });
    telemetry.forbid("I opened a page that does not work");

    // retrying: "Trying again…" while the refresh's server request is on the wire (the first one is held for a moment;
    // it then reaches the server unchanged).
    const hold: { release?: () => void; next: boolean } = { next: true };
    await page.route("**/dev/throw**", async (route) => {
      if (hold.next && route.request().headers()["rsc"] === "1") {
        hold.next = false;
        await new Promise<void>((r) => (hold.release = r));
      }
      await route.continue().catch(() => undefined);
    });
    for (let i = 0; i < 2; i++) {
      await page.getByTestId("error-retry").click();
      if (i === 0) {
        await expect(page.getByTestId("error-retry")).toContainText("Trying again…");
        // WebKit may have sent the refresh before the route saw it as held; release whatever is waiting.
        await expect.poll(() => Boolean(hold.release), { timeout: 5_000 }).toBe(true).catch(() => undefined);
        hold.release?.();
        hold.next = false;
      }
      await expect(page.getByTestId("error-failed-again")).toHaveText("Still not working. We’ve been notified and are looking at it.", { timeout: 60_000 });
    }
    await telemetry.expect("error_500_retry", { succeeded: false }, { source: "client" });
  });

  for (const where of ["marketing", "auth"] as const) {
    test(`500 in the ${where} group: marketing chrome`, async ({ page }) => {
      const res = await go(page, `/dev/throw?where=${where}`);
      expect(res.status()).toBe(500);
      await expect(page.getByTestId("mkt-topnav")).toBeVisible({ timeout: 60_000 });
      await expect(page.getByTestId("mkt-footer-compact")).toBeVisible();
      await expect(page.getByRole("heading", { level: 1, name: "Something Went Wrong" })).toBeVisible();
      await expect(page.getByRole("link", { name: "Go home" })).toHaveAttribute("href", "/");
    });
  }

  test("500 from the root boundary (a layout of a group failed)", async ({ page }) => {
    const res = await go(page, "/dev/throw?where=root");
    expect(res.status()).toBe(500);
    await expect(page.getByTestId("error-root")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole("heading", { level: 1, name: "Something Went Wrong" })).toBeVisible();
  });

  test("global error: renders with every stylesheet blocked, dark scheme, loop guard @smoke @state:V3ErrorGlobal.dark @state:V3ErrorGlobal.light", async ({ page }) => {
    await page.route(/\.css(\?|$)/, (route) => route.fulfill({ status: 404, body: "" }));
    await page.emulateMedia({ colorScheme: "dark" });
    await go(page, "/dev/throw?where=layout");
    const ge = page.getByTestId("global-error");
    await expect(ge.getByRole("heading", { level: 1, name: "ReplayChess Couldn’t Load" })).toBeVisible({ timeout: 60_000 });
    expect(await ge.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgb(0, 0, 0)");
    expect(await ge.evaluate((el) => getComputedStyle(el).fontFamily)).toMatch(/-apple-system/);
    await expect(ge.getByRole("link", { name: "Help center" })).toHaveAttribute("href", "/help");
    await expect(ge.getByTestId("global-error-reload")).toHaveText("Reload");
    await page.emulateMedia({ colorScheme: "light" });
    expect(await ge.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe("rgb(250, 249, 246)");
    // "Reload" reloads the document; the page comes back (the error is still there).
    const loaded = page.waitForEvent("load", { timeout: 120_000 });
    await page.getByTestId("global-error-reload").click();
    await loaded;
    await expect(page.getByTestId("global-error")).toBeVisible({ timeout: 60_000 });
    // A third load within a minute: the loop guard offers to clear the caches.
    await page.reload({ waitUntil: "load" });
    await expect(page.getByTestId("global-error")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("global-error-reload")).toHaveText("Clear Cached Data and Reload");
  });
});

// The open phase's flags off (phase-01 plan §12.3, CT X13; 1Q·2). @p1
//
// Runs only in the `flags-off` project (playwright.config.ts): its own web server with
// FLAGS_OVERRIDE=shell-v3:off (honoured because the server also has NEXT_PUBLIC_APP_ENV=test and
// ALLOW_TEST_HOOKS=1). The same project reruns the Phase 0 specs, so turning the flag off in
// production is proven to give back today's site.
//
//   cd apps/web && set -a && source .env.test && set +a && npx playwright test --project=flags-off
import type { Page } from "@playwright/test";
import { test, expect } from "../fixtures";
import { test as reviewTest } from "./review/_lib/review";
import { test as p4Test } from "./onboarding/_lib/p04";

async function expectMarketingChrome(page: Page, path: string) {
  const res = await page.goto(path, { waitUntil: "domcontentloaded", timeout: 60_000 });
  expect(res?.status(), `${path} status`).toBe(200);
  await expect(page.getByTestId("marketing-navbar")).toBeVisible({ timeout: 30_000 });
  await expect(page.locator("[data-rc-nav]")).toHaveCount(0);
  await expect(page.getByTestId("app-shell")).toHaveCount(0);
}

test.describe("shell-v3 off @p1", () => {
  test("a member keeps the marketing Navbar on /play and /legends", async ({ authedPage: page }) => {
    await expectMarketingChrome(page, "/play");
    // The page itself still works: the mode cards and Start Game are there.
    await expect(page.getByTestId("start-game-button")).toBeVisible();
    await expectMarketingChrome(page, "/legends");
  });
});

// Phase 3 (plan §12.5 "Legacy"): with `review-v3` off the P3 screens are not served and the legacy /analysis page
// still serves the game's player until the H3 cut-over.
reviewTest.describe("review-v3 off @p3", () => {
  reviewTest("/review/<ref> sends the player to the legacy /analysis/<ref>, which loads the game; /games is not served", async ({ member, page, seeded }) => {
    reviewTest.setTimeout(180_000);
    await member("A");
    const legacyData = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/analysis/${seeded.GAME}`, { timeout: 120_000 });
    await page.goto(`/review/${seeded.GAME}`, { timeout: 180_000 });
    await expect(page).toHaveURL(new RegExp(`/analysis/${seeded.GAME}$`), { timeout: 60_000 });
    expect((await legacyData).status()).toBe(200);
    const games = await page.request.get("/games", { maxRedirects: 0 });
    expect(games.status()).toBe(404);
  });
});

p4Test.describe("onboarding-v3 and import-v3 off @p4", () => {
  // The persona is shared with the onboarding specs (CT X4 lease rule, plan §12.4): serial here as there.
  p4Test.describe.configure({ mode: "serial" });
  // Until the 12.6 parity check deletes it, the legacy onboarding is what a not-yet-onboarded member gets with the
  // P4 flags off (plan §7.10, §12.4 "Flags-off regression"): the legacy page on /onboarding, no v3 step route, no
  // import routes.
  p4Test("a fresh member gets the legacy onboarding; the v3 steps and the import routes are not served", async ({ page, leasePersona }) => {
    p4Test.setTimeout(180_000);
    await leasePersona("onboarding-fresh");
    const res = await page.goto("/onboarding", { waitUntil: "domcontentloaded", timeout: 120_000 });
    expect(res?.status()).toBe(200);
    // With the paywall on the legacy flow opens on its plan step (then the Chess.com step).
    await expect(page.getByTestId("onboarding-plan-step")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Welcome to ReplayChess");
    await expect(page.getByTestId("onboarding-frame")).toHaveCount(0);
    expect((await page.request.get("/onboarding/welcome", { maxRedirects: 0 })).status()).toBe(404);
    expect((await page.request.get("/api/accounts")).status()).toBe(404);
  });
});

// Phase 5 (plan §7.9, §12.4 "Regression of earlier phases"): with `train`, `home` and `bank-remove` off the Train pages
// are not served and /home sends a member back to /play (the §13.4 rollback), so the P1–P4 site is what members get.
// The P5 JSON routes stay up (flags never gate authorisation, lib/flags/registry/p05.ts); only the pages go dark.
test.describe("train and home off @p5", () => {
  test("/train/** answers 404, /home goes back to /play, the signed-in / stays on the marketing page", async ({ authedPage: page }) => {
    test.setTimeout(180_000);
    for (const path of ["/train", "/train/bank", "/train/bank/session", "/train/puzzles"]) {
      expect((await page.request.get(path, { maxRedirects: 0 })).status(), path).toBe(404);
    }
    const home = await page.request.get("/home", { maxRedirects: 0 });
    expect([307, 308], "/home redirects").toContain(home.status());
    expect(new URL(home.headers()["location"] ?? "", page.url()).pathname).toBe("/play");
    await page.goto("/home", { waitUntil: "domcontentloaded", timeout: 120_000 });
    await expect(page).toHaveURL(/\/play$/, { timeout: 60_000 });
    await page.goto("/", { waitUntil: "domcontentloaded", timeout: 120_000 });
    await expect(page).not.toHaveURL(/\/home$/);
  });
});

// Phase 6 (plan §7.8, §12.4 `flags-off` row, §14.4 rollback): with `weakness` off along with the earlier phases' flags
// the Weakness Profile is dark: its pages are not served, its JSON routes answer 404 (the flag gates TR-5/TR-12/TR-13
// before any read) and /weakness leads nowhere. The weakness-only rollback with `train` on (hub, Home, nav, ⌘K and the
// dot equal P5's; /train/weakness → /train) is test/api/lights-up.int.test.ts "flag off" and test/qa/p06-routing.test.ts.
test.describe("weakness off @p6", () => {
  test("/train/weakness and its drill pages, TR-5, TR-12 and TR-13 are not served", async ({ authedPage: page }) => {
    test.setTimeout(180_000);
    for (const path of ["/train/weakness", "/train/weakness/fork"]) {
      expect((await page.request.get(path, { maxRedirects: 0 })).status(), path).toBe(404);
    }
    expect((await page.request.get("/api/train/weakness")).status(), "TR-5").toBe(404);
    expect((await page.request.post("/api/train/weakness/recompute", { data: {} })).status(), "TR-12").toBe(404);
    expect((await page.request.post("/api/train/weakness/seen", { data: { version: 1 } })).status(), "TR-13").toBe(404);
    const legacy = await page.request.get("/weakness", { maxRedirects: 0 });
    expect([307, 308]).toContain(legacy.status());
    expect(new URL(legacy.headers()["location"] ?? "", page.url()).pathname).toBe("/train/weakness");
  });
});

reviewTest.describe("coach off @p7", () => {
  // phase-07 plan §12.6, §14.3: with `coach` off every coach route is a 404 for the viewer (pages and CO-1/CO-3/CO-8),
  // and the shell has no Ask entry (the palette search stays a search). The coach URLs are checked by status and
  // redirect only (the member's own request context, no navigation): with review-v3 off too (this project), /review/**
  // redirects to the legacy /analysis page, whose data fetch runs twice under `next dev` and was aborted by the next
  // navigation (a console error, regression round 2). One navigation, /play, checks the palette.
  reviewTest("every coach page and route answers 404; the palette has no Ask row", async ({ member, page, seeded }) => {
    // `next dev` compiles each route on its first request (four pages, three API routes, /play): 5 min, not 3.
    reviewTest.setTimeout(300_000);
    await member("A");
    for (const url of ["/coach", "/coach?q=hello"]) {
      const res = await page.request.get(url, { maxRedirects: 0, timeout: 120_000 });
      expect(res.status(), url).toBe(404);
      expect(await res.text(), `${url} renders no coach`).not.toContain('data-testid="coach-root"');
    }
    for (const url of [`/review/${seeded.GAME}/coach`, `/review/${seeded.GAME}/coach?ply=3&explain=1`]) {
      const res = await page.request.get(url, { maxRedirects: 0, timeout: 120_000 });
      const location = res.headers()["location"] ?? "";
      // A 404, or (review-v3 off) a redirect to a page that is not a coach page (the legacy /analysis/<ref>).
      const served = res.status() === 404 || ([302, 303, 307, 308].includes(res.status()) && !new URL(location, "http://localhost").pathname.endsWith("/coach"));
      expect(served, `${url} → ${res.status()} ${location}`).toBe(true);
      expect(await res.text(), `${url} renders no coach`).not.toContain('data-testid="coach-root"');
    }
    expect((await page.request.get(`/api/coach/context?scope=game&gameRef=${seeded.GAME}`)).status(), "CO-1").toBe(404);
    expect((await page.request.get("/api/coach/suggestions?scope=general")).status(), "CO-8").toBe(404);
    const ask = await page.request.post("/api/coach/messages", {
      data: { clientId: "7d0c8f0e-4a8b-4c33-9a59-1f2e3d4c5b6a", scope: "game", gameRef: seeded.GAME, ply: 3, kind: "typed", question: "Why?" },
    });
    expect(ask.status(), "CO-3").toBe(404);
    await page.goto("/play", { waitUntil: "domcontentloaded", timeout: 120_000 });
    await expect(page.getByTestId("start-game-button")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("palette-ask-row")).toHaveCount(0);
    await expect(page.locator('a[href^="/coach"]')).toHaveCount(0);
  });
});

// Phase 11 (interface check R0.1, R0.2; plan §12.4 "flags-off"): with NEXT_PUBLIC_PUBLIC_V3, NEXT_PUBLIC_CONSENT_BAR and
// NEXT_PUBLIC_PWA_V3 off and `auth-v3` off (OPS_OVERRIDE), the public site is today's: the legacy landing, pricing and
// sign-in pages under the root's Clerk provider, no v3 marketing chrome, no pre-paint auth hint, no consent bar, no
// install or update prompt. The service-worker options are pinned by lib/p11/switches.test.ts (a `next dev` server serves
// whatever public/sw.js the last build wrote, so the worker file itself is not a flags-off assertion).
test.describe("P11 switches off @p11 @public", () => {
  test("the landing, pricing and sign-in pages are today's, with no v3 chrome, hint or consent bar", async ({ page }) => {
    test.setTimeout(180_000);
    for (const path of ["/", "/pricing", "/about", "/help", "/too-many-requests"]) {
      await expectMarketingChromeSignedOut(page, path);
    }
    const signIn = await page.goto("/sign-in", { waitUntil: "domcontentloaded", timeout: 60_000 });
    expect(signIn?.status(), "/sign-in status").toBe(200);
    // Clerk's prebuilt <SignIn> (the custom flows are WP-C's, behind auth-v3).
    await expect(page.locator(".cl-signIn-root, .cl-rootBox").first()).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("mkt-topnav")).toHaveCount(0);
  });

  test("a member's app pages show no consent bar, install prompt or update prompt", async ({ authedPage: page }) => {
    test.setTimeout(180_000);
    const res = await page.goto("/play", { waitUntil: "domcontentloaded", timeout: 60_000 });
    expect(res?.status()).toBe(200);
    await expect(page.getByTestId("start-game-button")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByRole("region", { name: /cookie/i })).toHaveCount(0);
    await expect(page.getByRole("dialog", { name: /install|new version/i })).toHaveCount(0);
    expect(await page.locator("html").getAttribute("data-rc-auth"), "no pre-paint auth hint").toBeNull();
  });

  // FIX-1 (verify-1 security F1): the new routes are not served with their switch off (lib/p11/api-gate.ts): the same
  // 404 `not_found` as an unknown /api path, for a member too, so nothing is written and no email can be sent.
  test("a member gets 404 from every Phase 11 API route", async ({ authedPage: page }) => {
    test.setTimeout(180_000);
    await page.goto("/play", { waitUntil: "domcontentloaded", timeout: 60_000 });
    const origin = new URL(page.url()).origin;
    const json = { "content-type": "application/json", origin };
    const calls: [string, () => ReturnType<typeof page.request.get>][] = [
      [
        "POST /api/contact",
        () =>
          page.request.post("/api/contact", {
            headers: { ...json, "idempotency-key": crypto.randomUUID() },
            data: { name: "Flags Off", email: "flags-off@example.test", topic: "other", message: "Switches off: never stored." },
          }),
      ],
      ["PUT /api/consent", () => page.request.put("/api/consent", { headers: json, data: { v: 1, analytics: true, replay: false, marketing: false, method: "save", source: "banner" } })],
      ["GET /api/consent", () => page.request.get("/api/consent")],
      ["POST /api/feedback", () => page.request.post("/api/feedback", { headers: json, data: { message: "flags off", path: "/x" } })],
      ["GET /api/search", () => page.request.get("/api/search?q=kasparov")],
      ["GET /api/me/search", () => page.request.get("/api/me/search?q=tal")],
      ["GET /api/return-target", () => page.request.get("/api/return-target?path=%2Fhome")],
    ];
    for (const [name, call] of calls) {
      const res = await call();
      expect(res.status(), name).toBe(404);
      expect(((await res.json()) as { error?: { code?: string } }).error?.code, name).toBe("not_found");
    }
  });
});

async function expectMarketingChromeSignedOut(page: Page, path: string) {
  const res = await page.goto(path, { waitUntil: "domcontentloaded", timeout: 60_000 });
  expect(res?.status(), `${path} status`).toBe(200);
  await expect(page.getByTestId("marketing-navbar"), `${path}: the legacy Navbar`).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("mkt-topnav"), `${path}: no v3 top nav`).toHaveCount(0);
  await expect(page.getByTestId("mkt-footer"), `${path}: no v3 footer`).toHaveCount(0);
  await expect(page.locator("[data-rc-mkt], [data-rc-legacy-page], [data-rc-system]"), `${path}: no v3 shell`).toHaveCount(0);
  expect(await page.locator("html").getAttribute("data-rc-auth"), `${path}: no pre-paint auth hint`).toBeNull();
  await expect(page.getByRole("region", { name: /cookie/i }), `${path}: no consent bar`).toHaveCount(0);
}

// Phase 10 WP2 (plan §13 WP2 acceptance "flag off → /settings behaves as today and the in-game item is hidden"): with
// `account-v3` off (FLAGS_OFF_OVERRIDE) no Settings page exists beyond P4's /settings/connected, the preferences
// bootstrap writes nothing onto <html>, and a game's ⋯ menu has no "Board settings".
test.describe("account-v3 off: settings @p10", () => {
  test("no Settings sections, no prefs bootstrap, no Board settings item", async ({ authedPage: page }) => {
    test.setTimeout(240_000);
    for (const path of ["/settings", "/settings/board", "/settings/pieces", "/settings/sounds", "/settings/appearance", "/settings/training"]) {
      const res = await page.goto(path, { waitUntil: "domcontentloaded", timeout: 60_000 });
      expect(res?.status(), path).toBe(404);
    }
    await page.goto("/play", { waitUntil: "domcontentloaded", timeout: 60_000 });
    await expect(page.locator("html")).not.toHaveAttribute("data-prefs-ready", "");
    expect(await page.locator("html").getAttribute("data-board-theme"), "no synced board theme on <html>").toBeNull();
    const res = await page.goto("/game/does-not-exist?modal=board-settings", { waitUntil: "domcontentloaded", timeout: 60_000 });
    expect(res?.status()).toBeLessThan(500);
    await expect(page.getByTestId("board-settings-sheet")).toHaveCount(0);
  });
});

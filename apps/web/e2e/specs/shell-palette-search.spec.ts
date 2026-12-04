import type { Page, Route } from "@playwright/test";
import { test, expect } from "./../fixtures";

/**
 * Staging 2026-12-03 M3 (and the earlier F2/m2 stalls): `GET /api/me/search` answered 503 and the palette said
 * "Search needs a connection" while the browser was online; a search pending for more than 10 s looked the same; and
 * Enter while "Searching…" did nothing. The palette now tells offline, a server error and a timeout apart, offers Retry
 * (also on Enter), and Enter while searching opens the first result once it arrives.
 *
 * The search endpoints are stubbed only for the failure (page.route); the answers after Retry and the delayed answer
 * come from the real server and member A's real catalogue rows. With NEXT_PUBLIC_PUBLIC_V3 off the palette uses the
 * legend search instead, so every search endpoint the palette can call is routed.
 */
const SEARCH_URLS = ["**/api/me/search?*", "**/api/search?*", "**/api/legends/search?*", "**/api/legends"];

async function routeSearch(page: Page, handler: (route: Route) => Promise<void> | void) {
  for (const url of SEARCH_URLS) await page.route(url, handler);
  return async () => {
    for (const url of SEARCH_URLS) await page.unroute(url, handler);
  };
}

const unavailable = (route: Route) =>
  route.fulfill({
    status: 503,
    headers: { "content-type": "application/json", "retry-after": "2" },
    body: JSON.stringify({
      error: { code: "unavailable", message: "The service is temporarily unavailable. Try again shortly.", requestId: "e2e-503" },
    }),
  });

async function openPalette(page: Page) {
  await page.goto("/play", { waitUntil: "domcontentloaded", timeout: 60_000 });
  await expect(page.getByTestId("app-shell")).toBeVisible({ timeout: 30_000 });
  const palette = page.getByTestId("command-palette");
  await expect(async () => {
    if (!(await palette.isVisible())) await page.keyboard.press("ControlOrMeta+K");
    await expect(palette).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000, intervals: [500, 1_000, 2_000] });
  return page.getByTestId("command-palette-input");
}

test.describe("Palette search failures @p1 @p11", () => {
  test("a 503 while online is a server error with Retry (button and Enter), never the offline line", async ({ authedPage: page }) => {
    let failed = 0;
    const restore = await routeSearch(page, async (route) => {
      failed += 1;
      await unavailable(route);
    });
    const input = await openPalette(page);
    await input.fill("morphy");

    const error = page.getByTestId("palette-search-error");
    await expect(error).toBeVisible({ timeout: 15_000 });
    await expect(error).toHaveAttribute("data-failure", "server");
    await expect(error).toContainText("Search isn't working right now.");
    await expect(page.getByTestId("palette-legends-offline")).toHaveCount(0);
    await expect(page.getByTestId("command-palette")).not.toContainText("needs a connection");

    // Enter with no row to select retries the search (it is not a dead key).
    const before = failed;
    await input.press("Enter");
    await expect.poll(() => failed, { timeout: 10_000 }).toBeGreaterThan(before);
    await expect(error).toBeVisible();

    // The server is back: Retry answers with the real rows.
    await restore();
    await page.getByTestId("palette-search-retry").click();
    await expect(error).toHaveCount(0, { timeout: 15_000 });
    await expect(page.getByTestId("command-palette").getByRole("option", { name: /Morphy/ }).first()).toBeVisible({ timeout: 15_000 });
  });

  test("a search that never answers ends as a timeout with Retry", async ({ authedPage: page }) => {
    test.setTimeout(90_000);
    await routeSearch(page, () => {
      // Never fulfilled: api() gives up after SEARCH_TIMEOUT_MS (8 s).
    });
    const input = await openPalette(page);
    await input.fill("kasparov");
    await expect(page.getByTestId("palette-legends-loading")).toBeVisible();
    const error = page.getByTestId("palette-search-error");
    await expect(error).toBeVisible({ timeout: 20_000 });
    await expect(error).toHaveAttribute("data-failure", "timeout");
    await expect(error).toContainText("Search is taking too long.");
    await expect(page.getByTestId("palette-search-retry")).toBeVisible();
  });

  test("offline is the only state that says the search needs a connection", async ({ authedPage: page, context }) => {
    const input = await openPalette(page);
    await context.setOffline(true);
    try {
      await input.fill("morphy");
      await expect(page.getByTestId("palette-legends-offline")).toContainText("Search needs a connection", { timeout: 15_000 });
      await expect(page.getByTestId("palette-search-error")).toHaveCount(0);
    } finally {
      await context.setOffline(false);
    }
  });

  test("Enter while “Searching…” opens the first result when it arrives", async ({ authedPage: page }) => {
    // Hold the real answer until Enter has been pressed.
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await routeSearch(page, async (route) => {
      await held;
      await route.continue();
    });
    const input = await openPalette(page);
    await input.fill("kasparov");
    const loading = page.getByTestId("palette-legends-loading");
    await expect(loading).toBeVisible({ timeout: 15_000 });
    await input.press("Enter");
    await expect(loading).toContainText("Opening the first result…");
    release();
    await expect(page.getByTestId("command-palette")).toBeHidden({ timeout: 30_000 });
    await expect(page).not.toHaveURL(/\/play(\?|$)/, { timeout: 30_000 });
  });
});

// A click before hydration is never lost (fix-r5 F13; staging 2026-12-16: a click on Create Challenge Link right after
// the Friend tab loaded did nothing, no POST; the second click worked). The page's scripts are held back 3 s, so the
// server's markup is on screen without its handlers; the CTA of each of the hub's four tabs must be disabled with the
// pending look then (lib/hooks/useHydrated.ts), and a click on it lands once the page is live: Create Challenge Link
// makes its link with ONE click. Data: member A's real CHL-1 route; the link is cancelled at the end.
import type { Page } from "@playwright/test";
import { dbFixtureUnavailable, endStaleLiveGames } from "../../fixtures/db";
import { expect, test } from "./_lib/challenge";

/**
 * Holds every Next chunk back for `ms`, so the page stays server markup that long; served `no-store`, so the next
 * navigation asks again (an immutable chunk from the memory cache would hydrate the next tab at once).
 */
async function slowScripts(page: Page, ms: number): Promise<void> {
  await page.route("**/_next/static/chunks/**", async (route) => {
    await new Promise((r) => setTimeout(r, ms));
    const res = await route.fetch();
    await route.fulfill({ response: res, headers: { ...res.headers(), "cache-control": "no-store" } });
  });
}

test.describe("the hub's primary action before hydration @p9", () => {
  test("each tab's CTA is disabled and pending until the page is live; one click then creates the link", async ({ authedPage: page }) => {
    test.setTimeout(180_000);
    if (!dbFixtureUnavailable()) await endStaleLiveGames([process.env.E2E_USER_A_EMAIL!]);
    await slowScripts(page, 3_000);
    for (const tab of ["online", "bot", "legend"] as const) {
      await page.goto(`/play?tab=${tab}`, { waitUntil: "domcontentloaded" });
      const cta = page.getByTestId("hub-cta");
      await expect(cta, `${tab}: server markup`).toBeDisabled();
      await expect(cta).toHaveAttribute("aria-busy", "true");
      await expect(page.locator('[data-testid="play-hub"][data-ready]')).toHaveCount(1, { timeout: 60_000 });
      await expect(cta).not.toHaveAttribute("aria-busy", "true");
    }

    await page.goto("/play?tab=friend", { waitUntil: "domcontentloaded" });
    const cta = page.getByTestId("hub-cta");
    await expect(cta).toBeDisabled();
    const posts: string[] = [];
    page.on("request", (r) => {
      if (r.method() === "POST" && new URL(r.url()).pathname === "/api/challenges") posts.push(r.url());
    });
    // One click, as early as the button takes it: Playwright waits for it to be enabled (hydrated), then clicks.
    await cta.click({ timeout: 60_000 });
    await page.waitForURL(/\/play\/friend\/[A-Z0-9]+/, { timeout: 60_000 });
    expect(posts.length, "one click, one create").toBe(1);
    await page.unroute("**/_next/static/chunks/**");
    await page.getByTestId("challenge-cancel").click({ timeout: 60_000 });
    await expect(page.getByTestId("challenge-share")).toHaveAttribute("data-state", "cancelled", { timeout: 30_000 });
  });
});

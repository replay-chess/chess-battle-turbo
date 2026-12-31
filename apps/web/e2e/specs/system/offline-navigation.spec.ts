// fix-r14 item 1 (staging 0492a43f, 2b-offline-errorpage.png): on /train/bank, Weakness Profile clicked and the network
// gone for 4–10 s right after. Next's router answered the failed router fetch with a full load of the URL, offline: the
// browser's own "No internet" page (chrome-error://) without a worker, the worker's /offline page with one, and the tab
// stayed there once the network was back. Now the router's fetch waits for the connection (lib/shell/rsc-offline-hold.ts),
// the navigation watchdog never loads while offline (lib/shell/nav-watch.ts), and the move lands by the router when the
// network returns: with the service worker and without, offline 4 s, 10 s and 60 s. A plain reload while offline gets the
// worker's offline page, which reloads the page by itself once the server answers again.
import type { Browser, Page } from "@playwright/test";
import { expect, test } from "@playwright/test";
import { startSlowDocumentProxy, type SlowDocumentProxy } from "../../fixtures/slow-document";
import { WEB_PORT } from "../../fixtures/socket-server";
import { signInMember, swControlled } from "./_lib/sw";

type Net = { page: Page; proxy: SlowDocumentProxy; offline(on: boolean): Promise<void>; close(): Promise<void>; errorPages: () => number };

/** A member on /train/bank behind a proxy that can cut every connection (the worker's fetches included). */
async function memberOnBank(browser: Browser, serviceWorkers: "allow" | "block"): Promise<Net> {
  const proxy = await startSlowDocumentProxy({ target: WEB_PORT, match: () => false });
  const context = await browser.newContext({ baseURL: proxy.url, serviceWorkers, viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  let errorPages = 0;
  page.on("framenavigated", (f) => {
    if (f === page.mainFrame() && f.url().startsWith("chrome-error://")) errorPages++;
  });
  // Clerk's development handshake returns to the app's own origin on the first visit; the second stays on the proxy.
  await page.goto("/about", { waitUntil: "domcontentloaded" });
  await page.goto(`${proxy.url}/about`, { waitUntil: "domcontentloaded" });
  await signInMember(page, "K", "/train/bank");
  if (serviceWorkers === "allow") await swControlled(page);
  const link = page.getByRole("link", { name: "Weakness Profile" }).first();
  await expect(link).toBeVisible({ timeout: 60_000 });
  // The link is in the server's HTML before React has hydrated it, and a click then is the browser's own full page
  // load, not the router's move these tests are about (CI run 53001453692, a slow runner: the click came 480 ms after
  // the load started, the request for /train/weakness carried no `rsc` header, and no hairline ever showed). React
  // puts its props on the node when it hydrates it.
  await expect
    .poll(() => link.evaluate((el) => Object.keys(el).some((k) => k.startsWith("__reactProps$"))), { message: "the link is hydrated", timeout: 60_000 })
    .toBe(true);
  return {
    page,
    proxy,
    errorPages: () => errorPages,
    async offline(on) {
      proxy.reset(on ? () => true : null);
      await context.setOffline(on);
    },
    async close() {
      await context.close().catch(() => undefined);
      await proxy.close().catch(() => undefined);
    },
  };
}

test.describe("navigation while offline @p11 @prod-build", () => {
  for (const sw of ["allow", "block"] as const) {
    for (const offlineMs of [4_000, 10_000, 60_000]) {
      test(`an in-app move with the network cut right after the click lands by the router once it is back (worker ${sw === "allow" ? "on" : "off"}, offline ${offlineMs / 1000} s)`, async ({
        browser,
      }) => {
        test.setTimeout(300_000);
        const net = await memberOnBank(browser, sw);
        const { page } = net;
        try {
          let documents = 0;
          page.on("request", (r) => {
            if (r.resourceType() === "document" && r.frame() === page.mainFrame()) documents++;
          });
          // The router's request is held 1.5 s, so the cut always lands while it is in flight (a fast local server
          // otherwise answered it before the cut, and the move had landed: nothing left to test).
          await page.route(/\/train\/weakness(\?|$)/, async (route) => {
            if (route.request().headers()["rsc"] === "1") await new Promise((r) => setTimeout(r, 1_500));
            await route.continue().catch(() => undefined);
          });
          await page.getByRole("link", { name: "Weakness Profile" }).first().click();
          await net.offline(true);
          await page.waitForTimeout(offlineMs);
          // Meanwhile: still the bank, the move in progress, the shell saying it is offline. No error page, no reload.
          expect(net.errorPages(), "never the browser's own error page").toBe(0);
          expect(new URL(page.url()).pathname).not.toBe("/offline");
          await expect(page.getByRole("heading", { name: "You’re Offline" })).toHaveCount(0);
          await expect(page.getByTestId("route-hairline")).toBeVisible();
          await expect(page.locator('[data-testid^="shell-online-chip"]').filter({ visible: true })).toContainText(/Offline/i);
          await net.offline(false);
          await page.waitForURL((u) => u.pathname === "/train/weakness", { timeout: 30_000 });
          await expect(page.locator("main#main")).not.toBeEmpty({ timeout: 30_000 });
          await expect(page.getByTestId("route-hairline")).toHaveCount(0, { timeout: 10_000 });
          expect(net.errorPages()).toBe(0);
          expect(documents, "the router landed it: no full page load").toBe(0);
        } finally {
          await net.close();
        }
      });
    }
  }

  test("a reload while offline gets the worker's offline page, which reloads the page by itself once the server answers", async ({ browser }) => {
    test.setTimeout(300_000);
    const net = await memberOnBank(browser, "allow");
    const { page } = net;
    try {
      await page.goto("/train/weakness", { waitUntil: "domcontentloaded" });
      await net.offline(true);
      await page.reload({ waitUntil: "domcontentloaded" }).catch(() => undefined);
      await expect(page.getByRole("heading", { name: "You’re Offline" })).toBeVisible({ timeout: 30_000 });
      expect(net.errorPages()).toBe(0);
      await page.waitForTimeout(10_000);
      await net.offline(false);
      // No click: the offline page sees the connection come back (the browser's online event, its own probe) and reloads.
      await expect(page.getByRole("heading", { name: "You’re Offline" })).toHaveCount(0, { timeout: 45_000 });
      expect(new URL(page.url()).pathname).toBe("/train/weakness");
      await expect(page.locator("main#main")).not.toBeEmpty({ timeout: 30_000 });
    } finally {
      await net.close();
    }
  });
});

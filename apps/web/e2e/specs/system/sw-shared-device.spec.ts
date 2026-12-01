// Shared device and the per-user page cache (phase-11 plan §12.3 `sw-shared-device.spec.ts`, D11; api-perf AP-34
// gate; `sw-on`). Member A opens /train/bank (cached in rc-pages:u:<A>), signs out; member B signs in in the same
// browser and opens /train/bank with every document held back 6 s (longer than the worker's 4 s network timeout, the
// moment a cache would answer instead): B never gets A's page. The worker forgets A at sign-out (PURGE_USER, SET_USER
// null), and until B's first (app) boot says who is signed in it neither reads nor writes any page cache.
import { startSlowDocumentProxy } from "../../fixtures/slow-document";
import { WEB_PORT } from "../../fixtures/socket-server";
import { displayNameFor } from "../../fixtures/users";
import { expect, test } from "../review/_lib/review";
import { cacheContents, expectSafeCaches, signInMember, signOutFromMenu, swControlled, swKnowsUser, viewerRef } from "./_lib/sw";

test.describe("shared device: the worker's page cache @p11 @prod-build", () => {
  test.use({ consoleGuard: "report" });

  test("B never sees A's cached bank, even when the network is slower than the worker's timeout", async ({ browser }, testInfo) => {
    test.setTimeout(300_000);
    // The whole flow runs through a proxy in front of the app: it holds the worker's own fetch of the document (a
    // service worker's requests are not routed by Playwright), as a slow network would.
    const proxy = await startSlowDocumentProxy({ target: WEB_PORT, match: () => false });
    const use = testInfo.project.use;
    const context = await browser.newContext({ baseURL: proxy.url, viewport: use.viewport ?? null, userAgent: use.userAgent });
    try {
      const page = await context.newPage();
      // Clerk's development handshake returns to the app's own origin on the first visit; the second stays here.
      await page.goto("/about", { waitUntil: "domcontentloaded" });
      await page.goto(`${proxy.url}/about`, { waitUntil: "domcontentloaded" });
      await signInMember(page, "A");
      await swControlled(page);
      const refA = await viewerRef(page);
      await swKnowsUser(page, refA);
      await page.goto("/train/bank", { waitUntil: "domcontentloaded" });
      await expect.poll(async () => (await cacheContents(page))[`rc-pages:u:${refA}`] ?? [], { timeout: 30_000 }).toContain(
        new URL("/train/bank", page.url()).href,
      );

      await page.goto("/home", { waitUntil: "domcontentloaded" });
      await signOutFromMenu(page);
      await expect.poll(async () => Object.keys(await cacheContents(page)).filter((n) => n.startsWith("rc-pages:"))).toEqual([]);
      await swKnowsUser(page, null);

      await signInMember(page, "B", "/");
      // The server knows B now (GET /api/me never goes through the worker).
      const refB = await viewerRef(page);
      expect(refB, "B is signed in").not.toBe(refA);
      // Every /train/bank document is held 6 s (the worker's NetworkFirst gives up on the network after 4 s).
      proxy.delay((p) => p === "/train/bank", 6_000);
      const started = Date.now();
      const res = await page.goto("/train/bank", { waitUntil: "domcontentloaded", timeout: 60_000 });
      expect(Date.now() - started, "the document waited for the slow network").toBeGreaterThanOrEqual(5_500);
      proxy.delay(null);
      expect(res?.status()).toBe(200);
      // The page is B's: the shell names B (A can appear in B's bank only as an opponent of B's games) and nothing
      // carries A's ref (A's own page links A's profile by ref).
      expect(await page.content()).not.toContain(refA);
      const me = page.locator('[data-testid="shell-me-link"]:visible, [data-testid="shell-account-avatar"]:visible').first();
      await expect(me).toBeVisible({ timeout: 30_000 });
      // The visible one of the two (the sidebar's me-link, or the phone's avatar), by its text and its label (FIX-1,
      // verify-1 tests m4: this was checked only when the me-link happened to be visible).
      const named = `${(await me.textContent()) ?? ""} ${(await me.getAttribute("aria-label")) ?? ""}`;
      expect(named, "the shell names B").toContain(displayNameFor("B"));
      expect(named, "the shell never names A").not.toContain(displayNameFor("A"));

      expect(await viewerRef(page)).toBe(refB);
      // B's boot told the worker: only B's cache can exist now, and nothing per-user anywhere else.
      await page.goto("/home", { waitUntil: "domcontentloaded" });
      expectSafeCaches(await cacheContents(page), refB, "after B signed in");
    } finally {
      await context.close();
      await proxy.close();
    }
  });
});

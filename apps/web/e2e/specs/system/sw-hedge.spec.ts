// The worker's hedged navigation (fix-r3, staging 2026-12-04: `/play?tab=friend` through the worker sent its request
// at 2 ms and got the response at 10,768 ms; `/home` took 19.3 s; Server-Timing said the function spent 4–6 ms; `sw-on`).
// Through a proxy in front of the app (a service worker's own fetches are not routed by Playwright), the FIRST document
// request of a page is lost (accepted, never answered): the worker's second fetch, started after NAV_HEDGE_MS (4 s),
// answers the page — well before the old 10–20 s — for an allow-listed member page (/play, worker/pages.ts) and for
// any other page (/home, worker/hedge.ts), and the page is the network's (not a saved copy).
import { startSlowDocumentProxy } from "../../fixtures/slow-document";
import { WEB_PORT } from "../../fixtures/socket-server";
import { expect, test } from "../review/_lib/review";
import { signInMember, swControlled, swKnowsUser, viewerRef } from "./_lib/sw";

test.describe("hedged navigations in the worker @p11 @prod-build", () => {
  test.use({ consoleGuard: "report" });

  test("a lost first document request is answered by the worker's second fetch", async ({ browser }, testInfo) => {
    test.setTimeout(300_000);
    const proxy = await startSlowDocumentProxy({ target: WEB_PORT, match: () => false });
    const use = testInfo.project.use;
    const context = await browser.newContext({ baseURL: proxy.url, viewport: use.viewport ?? null, userAgent: use.userAgent });
    try {
      const page = await context.newPage();
      await page.goto("/about", { waitUntil: "domcontentloaded" });
      await page.goto(`${proxy.url}/about`, { waitUntil: "domcontentloaded" });
      await signInMember(page, "A");
      await swControlled(page);
      await swKnowsUser(page, await viewerRef(page));

      for (const path of ["/play", "/home"]) {
        proxy.lose((p, kind) => p === path && kind === "document", 1);
        const started = Date.now();
        const res = await page.goto(`${path}${path === "/play" ? "?tab=friend" : ""}`, { waitUntil: "domcontentloaded", timeout: 60_000 });
        const took = Date.now() - started;
        expect(res?.status(), path).toBe(200);
        expect(proxy.lost().filter((l) => l.path === path).length, `${path}: the first request was lost`).toBe(1);
        expect(took, `${path}: the hedge answered (not the old 10–20 s wait)`).toBeLessThan(9_000);
        expect(took, `${path}: after the hedge deadline`).toBeGreaterThanOrEqual(3_500);
        expect(res?.headers()["x-rc-saved-copy"], `${path}: the network's page, not a saved copy`).toBeUndefined();
        await expect(page.locator("main#main")).toBeVisible({ timeout: 30_000 });
      }
    } finally {
      await context.close();
      await proxy.close();
    }
  });
});

// fix-r4 (staging 2026-12-15 finding 6): after a deploy the new service worker sat "waiting" for more than 3 minutes
// while the visitor moved between signed-out pages (/, /pricing, /about); only the member's Refresh in the app shell
// replaced the old worker. Round 2's rule (worker/update.ts) took over at once when every open window was a public,
// auth or system page, but it was checked ONCE, at install: a window that was not public at that moment (the app page
// a navigation was leaving, another tab of the app) kept the new worker waiting for good, since nothing asked again.
//
// A second build is deployed under the same origin through a proxy that answers /sw.js with different bytes (the
// sw-kill spec's method); the worker's own code is this build's. While a non-public window is open the new worker
// waits (the plan's rule: never swap under an app page); once that window is gone, the next public page load gets the
// new worker without any prompt.
import { expect, test } from "../review/_lib/review";
import { startOverrideProxy, swControlled } from "./_lib/sw";
import { WEB_PORT } from "../../fixtures/socket-server";

type SwState = { controller: string; active: string; waiting: boolean; installing: boolean };

test.describe("worker update on public pages @p11 @prod-build", () => {
  test.use({ consoleGuard: "report" });

  test("a waiting worker takes over on the next public page once no app window is open", async ({ browser }, testInfo) => {
    test.setTimeout(240_000);
    const proxy = await startOverrideProxy(new Map());
    const use = testInfo.project.use;
    const context = await browser.newContext({ baseURL: proxy.url, viewport: use.viewport ?? null, userAgent: use.userAgent });
    try {
      const pub = await context.newPage();
      await pub.goto("/about", { waitUntil: "domcontentloaded" });
      await swControlled(pub);
      const state = () =>
        pub
          .evaluate(async (): Promise<SwState> => {
            const reg = await navigator.serviceWorker.getRegistration("/");
            return {
              controller: navigator.serviceWorker.controller?.state ?? "none",
              active: reg?.active?.state ?? "none",
              waiting: Boolean(reg?.waiting),
              installing: Boolean(reg?.installing),
            };
          })
          .catch(() => ({ controller: "navigating", active: "navigating", waiting: false, installing: false }));

      // A window that is not a public page (an unknown path: never in worker/update.ts SAFE_PAGE), as an app tab would be.
      const app = await context.newPage();
      await app.goto("/zz-fixr4-not-public", { waitUntil: "domcontentloaded" });

      // The deploy: /sw.js changes bytes (same code, so the new worker runs this build's update rules).
      const current = await (await fetch(`http://127.0.0.1:${WEB_PORT}/sw.js`)).text();
      expect(current.length, "the build serves /sw.js").toBeGreaterThan(100);
      proxy.set(new Map([["/sw.js", `${current}\n// fix-r4: the next deploy\n`]]));
      await pub.evaluate(async () => {
        await (await navigator.serviceWorker.getRegistration("/"))?.update();
      });
      await expect.poll(state, { timeout: 60_000, message: "the new worker installed and waits" }).toMatchObject({ waiting: true, installing: false });
      // The app window holds it: still waiting a while later, the old worker in control.
      await pub.waitForTimeout(3_000);
      expect(await state()).toMatchObject({ waiting: true, controller: "activated" });

      // The app window closes; the visitor moves on to another public page: the new worker takes over, no prompt.
      await app.close();
      await pub.goto("/pricing", { waitUntil: "domcontentloaded" });
      await expect
        .poll(state, { timeout: 30_000, message: "no worker left waiting once only public pages are open" })
        .toMatchObject({ waiting: false, installing: false, active: "activated" });
      await expect.poll(async () => (await state()).controller, { timeout: 30_000 }).toBe("activated");
      await expect(pub.getByTestId("pwa-update-card")).toHaveCount(0);
    } finally {
      await context.close();
      await proxy.close();
    }
  });
});

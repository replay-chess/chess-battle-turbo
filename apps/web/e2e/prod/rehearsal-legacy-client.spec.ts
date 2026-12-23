// Rehearsal: an old tab of the pre-launch bundle against the new stack (phase-13 plan §12.3
// `rehearsal-legacy-client.spec.ts`, §5.5, S5; testing §2 P13). @rehearsal.
//
// A local static server (e2e/fixtures/legacy-bundle, port LEGACY_BUNDLE_PORT, default 6923) plays the saved pre-launch
// bundle (SYNTHETIC until the owner captures the real one at T-10 d) on its own origin and forwards the rest:
//   - the old page's protocol-v1 socket gets `connect_error "upgrade_required"` from the protocol-v2 server and shows
//     its reconnect UI;
//   - its old API call (POST /api/user/sync) gets 410 `gone` with `x-rc-reload: 1`;
//   - after the switch, a reload lands on the new app, whose worker replaces the old one and evicts its caches.
// Targets: the app is PROD_SMOKE_BASE_URL (next.playchess.tech in a rehearsal; a local production-mode build with the
// launch switch on for a local run), the socket is LEGACY_SOCKET_URL or PROD_WS_ORIGIN (wss://ws-next… in a rehearsal;
// a local Caddy in front of a PROTOCOL_V1=off socket locally). The socket sees the app's origin (LEGACY_SOCKET_ORIGIN,
// default the app's origin), as the old bundle connected from the site itself.
import { legacyCachesLeft, legacyWorkerInstalled } from "../fixtures/legacy-bundle/legacy-browser";
import { startLegacyBundleServer, type LegacyBundleServer } from "../fixtures/legacy-bundle/server";
import { baseUrl, expect, stubIngest, test, wsOrigin } from "./lib/target";

const PORT = Number(process.env.LEGACY_BUNDLE_PORT ?? 6923);

test.describe("rehearsal: an old tab meets the new stack", { tag: ["@rehearsal", "@smoke-system"] }, () => {
  test("v1 socket → upgrade_required + reconnect UI; old API → 410; reload → the new app, old worker evicted", async ({ browser }) => {
    test.setTimeout(240_000);
    const app = baseUrl();
    const server: LegacyBundleServer = await startLegacyBundleServer({
      port: PORT,
      app,
      socket: process.env.LEGACY_SOCKET_URL || wsOrigin(),
      socketOrigin: process.env.LEGACY_SOCKET_ORIGIN || new URL(app).origin,
    });
    const context = await browser.newContext({ baseURL: server.url, viewport: { width: 1440, height: 900 } });
    await stubIngest(context);
    try {
      const page = await context.newPage();

      // The pre-launch tab.
      server.mode("legacy");
      await page.goto("/", { waitUntil: "load" });
      await expect(page.getByTestId("legacy-app")).toBeVisible();

      const socketState = page.getByTestId("legacy-socket");
      await expect(socketState).toHaveAttribute("data-state", "error", { timeout: 30_000 });
      await expect(socketState).toHaveAttribute("data-error", "upgrade_required");
      await expect(page.getByTestId("legacy-reconnect")).toBeVisible();
      expect(server.socketRequests(), "the handshake reached the socket server").toBeGreaterThan(0);

      const sync = page.getByTestId("legacy-sync");
      await expect(sync).toHaveAttribute("data-status", "410", { timeout: 30_000 });
      await expect(sync).toHaveAttribute("data-code", "gone");
      await expect(sync).toHaveAttribute("data-reload", "1");

      // The old reconnect button tries again and is refused again (no crash loop, no 5xx).
      await page.getByTestId("legacy-reconnect-button").click();
      await expect(socketState).toHaveAttribute("data-error", "upgrade_required", { timeout: 30_000 });

      await expect.poll(() => legacyWorkerInstalled(page), { message: "the old worker controls the tab with its 18 caches", timeout: 30_000 }).toBe(true);

      // The site switches; the tab reloads.
      server.mode("new");
      await page.reload({ waitUntil: "domcontentloaded" });
      await expect(page.getByTestId("legacy-app")).toHaveCount(0);
      await expect(page.getByTestId("landing-v3"), "the new app's landing").toBeVisible({ timeout: 60_000 });
      await expect.poll(() => legacyCachesLeft(page), { message: "the new worker evicted the old caches", timeout: 90_000 }).toEqual([]);
      expect(await page.evaluate(() => Boolean(navigator.serviceWorker.controller)), "a worker of the new app controls the tab").toBe(true);
      const sw = await page.evaluate(async () => (await (await fetch("/sw.js", { cache: "no-store" })).text()).includes("SYNTHETIC FIXTURE"));
      expect(sw, "/sw.js is the new app's worker").toBe(false);
    } finally {
      await context.close().catch(() => undefined);
      await server.close();
    }
  });
});

// A returning browser of the pre-launch site (phase-13 plan §4 S5, §12.3 `legacy-sw.spec.ts`, D13; testing X6; owner
// P13-G). Runs in the `launch-edge-sw` project (decision P13-D30) against a production build made with
// NEXT_PUBLIC_LAUNCH_EDGE=on (the worker's legacy eviction, the storage clean-up and the welcome toast exist only there):
//   $B/build-e2e.sh NEXT_DIST_DIR=.next-p13edge NEXT_PUBLIC_LAUNCH_EDGE=on
//   $B/locked.sh pw.sh p13-legacy-sw E2E_WEB_BUILD=1 NEXT_DIST_DIR=.next-p13edge -- --project=launch-edge-sw
//
// The old site is SYNTHETIC (e2e/fixtures/legacy-sw/: a Workbox-style sw.js with skipWaiting + clientsClaim that fills
// the 18 runtime caches and a precache list, and a page that keeps the old localStorage keys; interface check R5). A
// proxy on its own origin plays the old site, then "deploys" the new build; the browser keeps the old worker, caches
// and keys across the switch, as a returning visitor's does.
//   1. A public page: the new worker evicts the 18 caches, the tab reloads exactly once, the toast shows once, the
//      legacy key nothing reads is gone (the ones still read stay, N4), and with consent accepted exactly one
//      `system_legacy_migrated` is recorded. A later load shows nothing again.
//   2. A member on /game/<ref>: the caches are evicted but the game page never reloads and shows no toast; the toast
//      waits for the next page that is not a board page.
import type { BrowserContext, Page, TestInfo } from "@playwright/test";
import { parseEvent } from "@repo/analytics";
import { recordClientTelemetry } from "../fixtures/games";
import { startLegacySiteProxy, type LegacySiteProxy } from "../fixtures/legacy-sw/server";
import { WEB_PORT } from "../fixtures/socket-server";
import type { CapturedEvent } from "../fixtures/telemetry";
import { addDefaultConsentCookie } from "../fixtures/telemetry";
import { expect, test } from "./review/_lib/review";
import { cacheContents, signInMember } from "./system/_lib/sw";

const LEGACY_CACHES = [
  "apis",
  "pages",
  "pages-rsc",
  "pages-rsc-prefetch",
  "start-url",
  "next-data",
  "next-image",
  "next-static-js-assets",
  "static-js-assets",
  "static-style-assets",
  "static-font-assets",
  "static-image-assets",
  "static-audio-assets",
  "static-video-assets",
  "static-data-assets",
  "cross-origin",
  "google-fonts-stylesheets",
  "google-fonts-webfonts",
];
const KEPT_KEYS = ["chess-user-store", "games_completed", "twitter_share_prompted", "twitter_share_snoozed_at"];
const REMOVED_KEYS = ["chess-data-store"];
const WELCOME = "ReplayChess has a new look. Your account and games came with you.";

async function openContext(browser: import("@playwright/test").Browser, testInfo: TestInfo, proxy: LegacySiteProxy) {
  const use = testInfo.project.use;
  const context = await browser.newContext({ baseURL: proxy.url, viewport: use.viewport ?? null, userAgent: use.userAgent });
  await addDefaultConsentCookie(context, proxy.url);
  const sink: CapturedEvent[] = [];
  await recordClientTelemetry(context, [sink]);
  return { context, page: await context.newPage(), sink };
}

/** Forgets everything the new build left while the context was prepared: workers, caches, storage (cookies stay). */
async function forgetNewBuild(page: Page): Promise<void> {
  await page.evaluate(async () => {
    for (const reg of await navigator.serviceWorker.getRegistrations()) await reg.unregister();
    for (const name of await caches.keys()) await caches.delete(name);
    localStorage.clear();
    sessionStorage.clear();
  });
  // An unregistered registration lives on while a page it controls is open, and a register() for the same scope then
  // brings it back with the new build's worker still active (CI run 53001453692, the member test: the sign-in pages
  // had given that worker time to register; the old worker was installed as its update, and the update check the
  // browser scheduled for the next navigation belonged to the worker that was replaced a moment later, so it was
  // dropped and nothing was evicted for 90 s). Leaving the page lets the browser remove the registration for good.
  await page.goto("about:blank");
}

/** On `path`, starts three requests the proxy never answers. */
async function holdRequests(page: Page, path: string, held: string): Promise<void> {
  await page.addInitScript(
    ([at, url]) => {
      if (window.location.pathname !== at) return;
      for (let i = 0; i < 3; i++) void fetch(`${url}?${i}`).catch(() => undefined);
    },
    [path, held] as const,
  );
}

/** Mode "legacy": the old page installs the old worker, which takes control and fills its caches and precache. */
async function becomeLegacyBrowser(page: Page, proxy: LegacySiteProxy): Promise<void> {
  proxy.mode("legacy");
  await page.goto("/", { waitUntil: "load" });
  await expect(page.getByTestId("legacy-page")).toBeVisible();
  await expect
    .poll(async () => page.evaluate(() => Boolean(navigator.serviceWorker.controller)), { message: "the old worker controls the page", timeout: 30_000 })
    .toBe(true);
  // … and it is the registration's only worker, activated: nothing of an earlier registration is left to be replaced.
  await expect
    .poll(
      async () =>
        page.evaluate(async () => {
          const reg = await navigator.serviceWorker.getRegistration("/");
          return Boolean(reg && !reg.installing && !reg.waiting && reg.active?.state === "activated");
        }),
      { message: "the old worker is installed and activated", timeout: 30_000 },
    )
    .toBe(true);
  await expect.poll(async () => Object.keys(await cacheContents(page)).sort(), { timeout: 30_000 }).toEqual(
    expect.arrayContaining([...LEGACY_CACHES].sort()),
  );
  const precache = Object.entries(await cacheContents(page)).find(([n]) => n.startsWith("workbox-precache-v2-"));
  expect(precache?.[1].length, "the old precache list is installed").toBe(10);
  for (const key of [...KEPT_KEYS, ...REMOVED_KEYS]) expect(await page.evaluate((k) => localStorage.getItem(k), key), key).not.toBeNull();
}

/** Names the new worker uses for its own routes (lib/launch/legacy-sw.ts SHARED_CACHE_NAMES): it may create them again. */
const SHARED = ["next-image", "static-image-assets", "google-fonts-webfonts"];
/** Legacy caches still there: an old-only name at all, or a shared name still holding the old worker's entry. */
const legacyCachesLeft = async (page: Page) => {
  const contents = await cacheContents(page);
  return LEGACY_CACHES.filter((n) => n in contents && (!SHARED.includes(n) || contents[n]!.some((u) => u.includes("/__legacy/"))));
};
const legacyPrecacheLeft = async (page: Page) =>
  Object.entries(await cacheContents(page))
    .filter(([n]) => n.startsWith("workbox-precache-v2-"))
    .flatMap(([, urls]) => urls.filter((u) => u.includes("legacy-1")));
const migratedEvents = (sink: CapturedEvent[]) => sink.filter((e) => e.event === "system_legacy_migrated");

test.describe("returning legacy browser @p13 @prod-build", () => {
  test.use({ consoleGuard: "report" });

  test("a public page: caches evicted, one reload, the toast once, one system_legacy_migrated", async ({ browser }, testInfo) => {
    test.setTimeout(240_000);
    const proxy = await startLegacySiteProxy(WEB_PORT);
    let context: BrowserContext | null = null;
    try {
      const opened = await openContext(browser, testInfo, proxy);
      context = opened.context;
      const { page, sink } = opened;
      // Clerk's development handshake returns to the app's own origin on the first visit; the second stays here.
      proxy.mode("new");
      await page.goto("/about", { waitUntil: "domcontentloaded" });
      await page.goto(`${proxy.url}/about`, { waitUntil: "domcontentloaded" });
      await forgetNewBuild(page);

      await becomeLegacyBrowser(page, proxy);

      // The site switches to the new build; the visitor comes back to a public page.
      proxy.mode("new");
      sink.length = 0;
      const docsBefore = proxy.documents("/about");
      await page.goto("/about", { waitUntil: "domcontentloaded" });

      const toast = page.getByTestId("toast-info").filter({ hasText: WELCOME });
      await expect(toast, "the welcome toast after the one reload").toBeVisible({ timeout: 90_000 });
      await testInfo.attach("welcome-toast", { body: await page.screenshot(), contentType: "image/png" });
      expect(await legacyCachesLeft(page), "none of the 18 legacy caches is left").toEqual([]);
      expect(proxy.documents("/about") - docsBefore, "exactly one reload").toBe(2);
      expect(await page.evaluate(() => sessionStorage.getItem("rc:legacy-reloaded"))).toBe("1");
      expect(await page.evaluate(() => Boolean(navigator.serviceWorker.controller)), "the new worker controls the tab").toBe(true);
      const scriptURL = await page.evaluate(async () => (await navigator.serviceWorker.getRegistration("/"))?.active?.scriptURL ?? "");
      expect(scriptURL).toBe(`${proxy.url}/sw.js`);
      for (const key of REMOVED_KEYS) expect(await page.evaluate((k) => localStorage.getItem(k), key), `${key} removed`).toBeNull();
      for (const key of KEPT_KEYS) expect(await page.evaluate((k) => localStorage.getItem(k), key), `${key} kept (still read, N4)`).not.toBeNull();
      await expect.poll(() => legacyPrecacheLeft(page), { message: "Workbox's precache clean-up dropped the old list", timeout: 30_000 }).toEqual([]);

      await expect.poll(() => migratedEvents(sink).length, { timeout: 15_000 }).toBe(1);
      const [event] = migratedEvents(sink);
      expect(event!.props).toEqual({ had_legacy_sw: true, legacy_caches_deleted_count: 18, legacy_keys_deleted_count: 1 });
      expect(parseEvent(event!.event, event!.props)).toEqual({ ok: true });

      // Once per device: another load shows nothing and sends nothing, and does not reload.
      await page.waitForTimeout(6_500);
      await expect(toast).toHaveCount(0);
      await page.reload({ waitUntil: "load" });
      await page.waitForTimeout(3_000);
      await expect(page.getByTestId("toast-info").filter({ hasText: WELCOME })).toHaveCount(0);
      expect(migratedEvents(sink).length).toBe(1);
      expect(proxy.documents("/about") - docsBefore).toBe(3);
    } finally {
      await context?.close().catch(() => undefined);
      await proxy.close();
    }
  });

  test("a member on /game/<ref>: evicted without a reload, the toast waits for a page that is not a board", async ({ browser }, testInfo) => {
    test.setTimeout(300_000);
    const proxy = await startLegacySiteProxy(WEB_PORT);
    let context: BrowserContext | null = null;
    try {
      const opened = await openContext(browser, testInfo, proxy);
      context = opened.context;
      const { page, sink } = opened;
      proxy.mode("new");
      await page.goto("/about", { waitUntil: "domcontentloaded" });
      await page.goto(`${proxy.url}/about`, { waitUntil: "domcontentloaded" });
      await signInMember(page, "A");
      const res = await page.request.get("/api/me/games?limit=5");
      expect(res.status()).toBe(200);
      const ref = ((await res.json()) as { data: { ref: string }[] }).data[0]?.ref;
      expect(ref, "member A has a finished game (the harness' data)").toBeTruthy();
      await forgetNewBuild(page);

      await becomeLegacyBrowser(page, proxy);

      proxy.mode("new");
      sink.length = 0;
      const path = `/game/${ref}`;
      // Three requests stay open on the game page, as Clerk's protection probes did in CI (run 53052466359): with more
      // than two in flight Chromium never looks for a new worker by itself, so the page has to ask for it.
      await holdRequests(page, path, proxy.held);
      await page.goto(path, { waitUntil: "domcontentloaded" });
      await expect.poll(() => proxy.holding(), { message: "three requests are held open" }).toBe(3);
      await expect.poll(() => legacyCachesLeft(page), { message: "the legacy caches are evicted", timeout: 90_000 }).toEqual([]);
      await expect
        .poll(async () => page.evaluate(() => JSON.parse(localStorage.getItem("rc:legacy-welcome:v1") ?? "null")), { timeout: 30_000 })
        .toMatchObject({ hadLegacySw: true, caches: 18, keys: 1, toast: "pending" });
      await page.waitForTimeout(5_000);
      expect(proxy.documents(path), "the game page is never reloaded").toBe(1);
      expect(page.url()).toBe(`${proxy.url}${path}`);
      expect(await page.evaluate(() => sessionStorage.getItem("rc:legacy-reloaded"))).toBeNull();
      await expect(page.getByTestId("toast-info").filter({ hasText: WELCOME })).toHaveCount(0);

      // The next page that is not a board page shows it, once.
      await page.goto("/home", { waitUntil: "domcontentloaded" });
      await expect(page.getByTestId("toast-info").filter({ hasText: WELCOME })).toBeVisible({ timeout: 30_000 });
      await expect.poll(() => migratedEvents(sink).length, { timeout: 15_000 }).toBe(1);
      expect(migratedEvents(sink)[0]!.props).toEqual({ had_legacy_sw: true, legacy_caches_deleted_count: 18, legacy_keys_deleted_count: 1 });
    } finally {
      await context?.close().catch(() => undefined);
      await proxy.close();
    }
  });
});

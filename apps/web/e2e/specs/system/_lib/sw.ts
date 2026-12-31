// Helpers for the P11 service-worker specs (phase-11 plan §12.3; `sw-on` project: a production build with service
// workers allowed). They read the browser's real state: the registration, Cache Storage and IndexedDB `rc-offline`.
import type { Browser, BrowserContext, Page, TestInfo } from "@playwright/test";
import { startSlowDocumentProxy, type SlowDocumentProxy } from "../../../fixtures/slow-document";
import { WEB_PORT } from "../../../fixtures/socket-server";
import { expect } from "@playwright/test";
import { clerk, setupClerkTestingToken } from "@clerk/testing/playwright";
import { allowLocalhostDomainCookies, ensureViewer } from "../../../fixtures/auth";
import { letterEmail } from "../../../fixtures/users";

/**
 * Signs `page` in as a shared letter user (Clerk ticket, as the shared `signIn` fixture does), starting from /sign-in:
 * on NEXT_PUBLIC_PUBLIC_V3 builds `/` is a static page without Clerk, so the shared fixture's wait for window.Clerk on
 * `/` never ends (request to the fixture's owner in the WP-E hand-back). Lands on `landing`.
 */
export async function signInMember(page: Page, letter: string, landing = "/home"): Promise<void> {
  await allowLocalhostDomainCookies(page);
  await setupClerkTestingToken({ page });
  await page.goto("/sign-in", { waitUntil: "domcontentloaded", timeout: 60_000 });
  await page.waitForFunction(() => (window as unknown as { Clerk?: { loaded?: boolean } }).Clerk?.loaded === true, null, { timeout: 60_000 });
  await clerk.signIn({ page, emailAddress: letterEmail(letter) });
  await ensureViewer(page);
  await page.goto(landing, { waitUntil: "domcontentloaded", timeout: 60_000 });
}

/** Waits for an activated worker and, when this load is not controlled (first install: no clientsClaim), reloads. */
export async function swControlled(page: Page): Promise<void> {
  await expect
    .poll(
      async () =>
        page
          .evaluate(async () => {
            const reg = await navigator.serviceWorker.getRegistration("/");
            return reg?.active?.state === "activated" ? "active" : `state=${reg?.active?.state ?? "none"} installing=${reg?.installing?.state ?? "none"}`;
          })
          .catch(() => "navigating"),
      { message: "an activated service worker", timeout: 60_000 },
    )
    .toBe("active");
  for (let i = 0; i < 3; i++) {
    if (await page.evaluate(() => Boolean(navigator.serviceWorker.controller)).catch(() => false)) return;
    await page.reload({ waitUntil: "domcontentloaded" });
  }
  expect(await page.evaluate(() => Boolean(navigator.serviceWorker.controller)), "the page is controlled").toBe(true);
}

/** Every Cache Storage cache with the URLs it holds. */
export async function cacheContents(page: Page): Promise<Record<string, string[]>> {
  return page.evaluate(async () => {
    const out: Record<string, string[]> = {};
    for (const name of await caches.keys()) {
      const c = await caches.open(name);
      out[name] = (await c.keys()).map((r) => r.url);
    }
    return out;
  });
}

/** Acceptance (§13.2 WP-E): no /api/ or RSC entry anywhere; per-user pages only in `rc-pages:u:<ref>` of `ref`. */
export function expectSafeCaches(contents: Record<string, string[]>, ref: string | null, what: string): void {
  for (const [name, urls] of Object.entries(contents)) {
    for (const u of urls) {
      const url = new URL(u);
      expect(url.pathname.startsWith("/api/"), `${what}: ${name} holds ${url.pathname}`).toBe(false);
      expect(url.searchParams.has("_rsc"), `${what}: ${name} holds an RSC payload ${u}`).toBe(false);
    }
  }
  const pages = Object.keys(contents).filter((n) => n.startsWith("rc-pages:u:"));
  const allowed = ref ? [`rc-pages:u:${ref}`] : [];
  expect(pages.filter((n) => !allowed.includes(n)), `${what}: another user's page cache`).toEqual([]);
}

/** Keys of IndexedDB `rc-offline` (store `items`). */
export async function offlineKeys(page: Page): Promise<string[]> {
  return page.evaluate(
    () =>
      new Promise<string[]>((resolve) => {
        const open = indexedDB.open("rc-offline");
        // Never create the database from here (see offlineValue).
        open.onupgradeneeded = () => open.transaction?.abort();
        open.onerror = (e) => {
          e.preventDefault();
          resolve([]);
        };
        open.onsuccess = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains("items")) {
            db.close();
            resolve([]);
            return;
          }
          const req = db.transaction("items", "readonly").objectStore("items").getAllKeys();
          req.onsuccess = () => {
            db.close();
            resolve(req.result.map(String));
          };
          req.onerror = () => {
            db.close();
            resolve([]);
          };
        };
      }),
  );
}

/** One value of IndexedDB `rc-offline`. */
export async function offlineValue<T>(page: Page, key: string): Promise<T | null> {
  return page.evaluate(
    (k) =>
      new Promise<T | null>((resolve) => {
        const open = indexedDB.open("rc-offline");
        // A read before the app's first write must not create the database: the app opens it through idb-keyval's
        // createStore, which makes the `items` store only while creating the database, so an empty `rc-offline` left by
        // this reader kept every later snapshot write failing (persona S polled right after its first page: CI run
        // 53001453692). `upgradeneeded` here means "it does not exist yet": the open is aborted and nothing is created.
        open.onupgradeneeded = () => open.transaction?.abort();
        open.onerror = (e) => {
          e.preventDefault();
          resolve(null);
        };
        open.onsuccess = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains("items")) {
            db.close();
            resolve(null);
            return;
          }
          const req = db.transaction("items", "readonly").objectStore("items").get(k);
          req.onsuccess = () => {
            db.close();
            resolve((req.result as T | undefined) ?? null);
          };
          req.onerror = () => {
            db.close();
            resolve(null);
          };
        };
      }),
    key,
  );
}

/** The viewer's ref from GET /api/me. */
export async function viewerRef(page: Page): Promise<string> {
  const ref = await page.evaluate(async () => {
    const r = await fetch("/api/me", { credentials: "same-origin" });
    const body = (await r.json()) as { data?: { user?: { ref?: string } } };
    return body.data?.user?.ref ?? null;
  });
  expect(ref, "GET /api/me answers the viewer").toBeTruthy();
  return ref!;
}

/** The account menu's Sign Out (signOutEverywhere), landing on a signed-out page. */
export async function signOutFromMenu(page: Page): Promise<void> {
  await page.locator('[data-testid="shell-account-button"]:visible, [data-testid="shell-account-avatar"]:visible').first().click();
  await page.locator('[data-testid="account-item-signout"]:visible').click();
  await page.waitForURL((u) => u.pathname === "/" || u.pathname.startsWith("/sign-in"), { timeout: 30_000, waitUntil: "domcontentloaded" });
}

/** Waits until the worker stored `ref` as the device's user (worker/user.ts: rc-meta → /__rc/user), after SET_USER. */
export async function swKnowsUser(page: Page, ref: string | null): Promise<void> {
  await expect
    .poll(
      () =>
        page
          .evaluate(async () => {
            const res = await (await caches.open("rc-meta")).match("/__rc/user");
            return res ? ((await res.json()) as { ref: string }).ref : null;
          })
          .catch(() => "navigating"),
      { message: "the worker's current user", timeout: 30_000 },
    )
    .toBe(ref);
}

/**
 * A context whose whole traffic goes through a proxy in front of the app (e2e/fixtures/slow-document.ts). Chromium's
 * offline emulation does not reliably reach a service worker that was stopped and started again (its fetches then
 * succeed), so "offline" here is both: `setOffline(true)` for the page (navigator.onLine, the chip) and the proxy
 * dropping every connection, which is what the worker's own fetches meet.
 */
export async function proxiedContext(
  browser: Browser,
  testInfo: TestInfo,
  viewport?: { width: number; height: number },
): Promise<{ context: BrowserContext; page: Page; proxy: SlowDocumentProxy; offline(on: boolean): Promise<void>; close(): Promise<void> }> {
  const proxy = await startSlowDocumentProxy({ target: WEB_PORT, match: () => false });
  const use = testInfo.project.use;
  const context = await browser.newContext({ baseURL: proxy.url, viewport: viewport ?? use.viewport ?? null, userAgent: use.userAgent });
  const page = await context.newPage();
  // Clerk's development handshake returns to the app's own origin on the first visit; the second stays on the proxy.
  await page.goto("/about", { waitUntil: "domcontentloaded" });
  await page.goto(`${proxy.url}/about`, { waitUntil: "domcontentloaded" });
  return {
    context,
    page,
    proxy,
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

/**
 * A plain reverse proxy to the app that answers some paths itself (`overrides`: pathname → JavaScript source). A
 * service worker's script and its update checks are fetched by the browser, not by the page, so Playwright's routing
 * never sees them; a server in front of the app does (sw-kill.spec.ts "deploys" the kill build this way). Signed-out
 * public pages only (no Clerk handshake to carry across origins).
 */
export async function startOverrideProxy(overrides: Map<string, string>): Promise<{ url: string; set(next: Map<string, string>): void; close(): Promise<void> }> {
  const http = await import("node:http");
  let table = overrides;
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url ?? "/", "http://x").pathname;
    const body = table.get(pathname);
    if (body !== undefined) {
      res.writeHead(200, { "content-type": "application/javascript; charset=utf-8", "cache-control": "public, max-age=0, must-revalidate" });
      res.end(body);
      return;
    }
    const upstream = http.request(
      { host: "127.0.0.1", port: WEB_PORT, method: req.method, path: req.url, headers: { ...req.headers, host: `localhost:${WEB_PORT}` } },
      (up) => {
        res.writeHead(up.statusCode ?? 502, up.headers);
        up.pipe(res);
      },
    );
    upstream.on("error", () => {
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    req.pipe(upstream);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const port = (server.address() as { port: number }).port;
  return {
    url: `http://localhost:${port}`,
    set(next) {
      table = next;
    },
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

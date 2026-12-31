// The offline page and the per-user page cache (phase-11 plan S19, D11, D12, §7.6; §12.3 `offline.spec.ts`, `sw-on`).
//
// Real data, real worker: member A (the P3 review seed) and persona S (Mistake Bank from real Chess.com/Lichess imports
// analysed by the stack's worker) browse online on a production build; their screens write the IndexedDB snapshots
// and the worker caches the allow-listed pages per member. Then the context goes offline:
//   - an uncached page (/games) is answered by the precached /offline: Mistake Bank "<n> due · saved …" and Last review
//     "<opening> vs <opponent> · <day>" from the snapshots, Play vs bot hidden (Q15: a bot game needs POST /api/games),
//     the "Needs a connection" rows are not links;
//   - /train/bank and /play?tab=bot come from the member's cache (`ignoreSearch`);
//   - Cache Storage never holds /api/ or RSC entries, and only this member's rc-pages cache;
//   - back online, Retry → "Back online" + "Reload this page", then the page reloads by itself (fix-r14);
//   - sign-out: no rc-pages:u:* cache, no u:<ref>:* key and no `current` member left in rc-offline.
// The iPad portrait frame shows the bank's saved positions as thumbnails (V3iPadPOffline).
import { refreshSessionClaims } from "../../fixtures/auth";
import { remoteDatabaseFindings } from "../../fixtures/remote-db-guard";
import { recordContextEvents } from "../../fixtures/telemetry";
import { expect, openReview, test } from "../review/_lib/review";
import {
  proxiedContext,
  signInMember,
  cacheContents,
  expectSafeCaches,
  offlineKeys,
  offlineValue,
  signOutFromMenu,
  swControlled,
  swKnowsUser,
  viewerRef,
} from "./_lib/sw";

type BankSnap = { due: number; thumbs: { fen: string }[] };

test.describe("offline page and per-user cache @p11 @prod-build", () => {
  // Offline on purpose: every request a navigation cuts is reported, not failed on.
  test.use({ consoleGuard: "report" });

  test("member A: offline page rows from real snapshots, cached member pages, Back online, sign-out purge @state:V3Offline.offline @state:V3Offline.checking @state:V3Offline.back_online", async ({
    browser,
    seeded,
  }, testInfo) => {
    test.setTimeout(300_000);
    const net = await proxiedContext(browser, testInfo);
    const { page } = net;
    // The client sink on this context (with the default analytics consent): offline_viewed, offline_item_opened and
    // offline_back_online from the real page (plan §10.1).
    const sink = await recordContextEvents(net.context, net.proxy.url);
    const sent = (name: string) => sink.events.filter((e) => e.event === name);
    try {
      await signInMember(page, "A");
      await swControlled(page);
      const ref = await viewerRef(page);
      await swKnowsUser(page, ref);

      // Online: the bank (snapshot + cached page), Play (cached), a review of A's seeded archive (snapshot).
      await page.goto("/train/bank", { waitUntil: "domcontentloaded" });
      await expect
        .poll(
          async () =>
            (await offlineValue<BankSnap>(page, `u:${ref}:bank:due`))?.due ??
            -1,
          { timeout: 60_000 },
        )
        .toBeGreaterThanOrEqual(0);
      const bank = (await offlineValue<BankSnap>(page, `u:${ref}:bank:due`))!;
      await page.goto("/play", { waitUntil: "domcontentloaded" });
      await openReview(page, seeded.archive(1));
      await expect
        .poll(
          async () =>
            (
              await offlineValue<{ title: string }>(
                page,
                `u:${ref}:review:last`,
              )
            )?.title ?? "",
          { timeout: 60_000 },
        )
        .toContain(" vs ");
      const review = (await offlineValue<{ title: string }>(
        page,
        `u:${ref}:review:last`,
      ))!;
      expect(await offlineValue<{ ref: string }>(page, "current")).toEqual({
        v: 1,
        ref,
      });

      const caches = await cacheContents(page);
      expectSafeCaches(caches, ref, "member A online");
      const mine = caches[`rc-pages:u:${ref}`] ?? [];
      expect(mine.map((u) => new URL(u).pathname).sort()).toEqual([
        "/play",
        "/train/bank",
      ]);

      // Offline.
      await net.offline(true);
      await page.goto("/games", { waitUntil: "domcontentloaded" });
      await expect(
        page.getByRole("heading", { name: "You’re Offline" }),
      ).toBeVisible({ timeout: 30_000 });
      expect(
        new URL(page.url()).pathname,
        "the URL stays the one asked for",
      ).toBe("/games");
      // The frame marks the page that could not load (the games archive), not a fixed Home (FIX-1, verify-1 UI m6).
      const nav = page.getByRole("navigation", { name: "Main navigation" }).filter({ visible: true }).first();
      await expect(nav.locator('[aria-current="page"]')).toHaveAttribute("href", "/games");
      const available = page.getByRole("list", { name: "Available offline" });
      await expect(available.getByTestId("offline-row-bank")).toContainText(
        new RegExp(
          `Mistake Bank${bank.due} due · saved this (morning|afternoon|evening)`,
        ),
      );
      await expect(available.getByTestId("offline-row-review")).toContainText(
        review.title,
      );
      await expect(available.getByTestId("offline-row-review")).toHaveAttribute(
        "href",
        `/review/${seeded.archive(1)}`,
      );
      await expect(
        page.getByTestId("offline-row-bot"),
        "Q15: no offline bot games in this build",
      ).toHaveCount(0);
      const needs = page.getByRole("list", { name: "Needs a connection" });
      await expect(needs.getByRole("listitem")).toHaveCount(3);
      await expect(needs.locator("a")).toHaveCount(0);
      await expect(needs.getByRole("listitem").first()).toHaveAttribute(
        "aria-disabled",
        "true",
      );
      await expect(
        page.getByTestId("offline-chip").filter({ visible: true }),
      ).toContainText(/Offline/);
      await expect(page.getByRole("timer")).toContainText(
        /Retrying on its own in 0:\d\d/,
      );
      await expect.poll(() => sent("offline_viewed").length).toBeGreaterThan(0);
      expect(sent("offline_viewed")[0]!.props).toEqual({ path_template: "/games" });
      // A row opens its cached page (the worker answers) and is reported by kind.
      await available.getByTestId("offline-row-bank").click();
      await page.waitForURL("**/train/bank", { waitUntil: "domcontentloaded" });
      await expect.poll(() => sent("offline_item_opened").map((e) => e.props)).toContainEqual({ kind: "bank" });

      // The member's cached pages open offline.
      const bankDoc = await page.goto("/train/bank", {
        waitUntil: "domcontentloaded",
      });
      expect(bankDoc?.fromServiceWorker(), "/train/bank from the worker").toBe(
        true,
      );
      await expect(
        page.getByRole("heading", { name: "You’re Offline" }),
      ).toHaveCount(0);
      const playDoc = await page.goto("/play?tab=bot", {
        waitUntil: "domcontentloaded",
      });
      expect(
        playDoc?.fromServiceWorker(),
        "/play?tab=bot from the cached /play",
      ).toBe(true);
      await expect(
        page.getByRole("heading", { name: "You’re Offline" }),
      ).toHaveCount(0);
      expectSafeCaches(await cacheContents(page), ref, "member A offline");

      // Back online: Retry → Back online.
      await page.goto("/games", { waitUntil: "domcontentloaded" });
      await expect(
        page.getByRole("heading", { name: "You’re Offline" }),
      ).toBeVisible();
      await net.offline(false);
      await page.getByTestId("offline-retry").click();
      // checking: the probe holds the "Checking…" state for at least 1.4 s (plan S19), so it is readable.
      await expect(page.getByRole("timer")).toHaveText("Checking the connection");
      await expect(page.getByTestId("offline-retry")).toHaveAttribute("aria-busy", "true");
      await expect(
        page.getByTestId("offline-chip").filter({ visible: true }),
      ).toHaveText(/Back online/i, { timeout: 30_000 });
      await expect(page.getByTestId("offline-retry")).toHaveAccessibleName("Reload this page");
      await expect(page.getByRole("timer")).toHaveText("Connection restored");
      // fix-r14 item 1: the offline page served for /games reloads it by itself once the server answers healthy (no
      // click; "Reload this page" only does it sooner).
      await expect(
        page.getByRole("heading", { name: "You’re Offline" }),
      ).toHaveCount(0, { timeout: 30_000 });
      expect(new URL(page.url()).pathname).toBe("/games");
      await expect.poll(() => sent("offline_back_online").length).toBeGreaterThan(0);

      // Sign-out leaves nothing of A on the device.
      await page.goto("/home", { waitUntil: "domcontentloaded" });
      await signOutFromMenu(page);
      await expect
        .poll(async () =>
          Object.keys(await cacheContents(page)).filter((n) =>
            n.startsWith("rc-pages:u:"),
          ),
        )
        .toEqual([]);
      const keys = await offlineKeys(page);
      expect(keys.filter((k) => k.startsWith(`u:${ref}:`))).toEqual([]);
      expect(keys).not.toContain("current");
      expect(sink.problems(), "registry and PII audit of the client events").toEqual([]);
    } finally {
      await net.close();
    }
  });

  test("persona S: the bank row and the iPad portrait thumbnails come from the real bank @state:V3iPadPOffline.offline @state:V3iPhoneOffline.offline", async ({
    browser,
  }, testInfo) => {
    test.setTimeout(240_000);
    const net = await proxiedContext(browser, testInfo);
    const { page, context } = net;
    try {
      await signInMember(page, "S");
      // S's bank comes from real imports on the dev database. A local database (CI's Postgres service, Docker) has none:
      // S's row is new there, the bank snapshot never said "due" and this test timed out (CI run 53001453692). There S
      // gets the `bank-member` persona's bank (the product's own writers) once its
      // row exists (the first sign-in makes it). A remote database is never written.
      if (remoteDatabaseFindings(process.env).length === 0) {
        const { resetPersona } = await import("../../../scripts/dev/personas");
        await resetPersona("S", "bank-member", { log: () => undefined });
        await refreshSessionClaims(page);
      }
      await swControlled(page);
      const ref = await viewerRef(page);
      // S's cards from today's imports are released over the next days (P5 daily release): read the bank three days on,
      // through the server's own test clock (x-rc-now with the e2e token, test builds only), so positions are due.
      await context.setExtraHTTPHeaders({
        "x-rc-now": String(Date.now() + 3 * 86_400_000),
        "x-e2e-token": process.env.E2E_TEST_TOKEN ?? "",
      });
      await page.goto("/train/bank", { waitUntil: "domcontentloaded" });
      await expect
        .poll(
          async () =>
            (await offlineValue<BankSnap>(page, `u:${ref}:bank:due`))?.due ??
            -1,
          { timeout: 60_000 },
        )
        .toBeGreaterThan(0);
      await context.setExtraHTTPHeaders({});
      const bank = (await offlineValue<BankSnap>(page, `u:${ref}:bank:due`))!;
      expect(bank.thumbs.length).toBeGreaterThan(0);
      expect(bank.thumbs.length).toBeLessThanOrEqual(4);

      await page.setViewportSize({ width: 834, height: 1194 });
      await net.offline(true);
      await page.goto("/games", { waitUntil: "domcontentloaded" });
      await expect(
        page.getByRole("heading", { name: "You’re Offline" }),
      ).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId("offline-row-bank")).toContainText(
        `${bank.due} due`,
      );
      const thumbs = page.getByTestId("offline-bank-thumbs");
      await expect(thumbs).toBeVisible();
      await expect(thumbs.getByRole("img")).toHaveCount(bank.thumbs.length);
      // One viewport: the page never scrolls.
      const m = await page.evaluate(() => ({
        sh: document.documentElement.scrollHeight,
        ih: window.innerHeight,
      }));
      expect(m.sh).toBeLessThanOrEqual(m.ih + 1);

      // The phone frame (V3iPhoneOffline): the same page and rows at 393×852.
      await page.setViewportSize({ width: 393, height: 852 });
      await page.goto("/games", { waitUntil: "domcontentloaded" });
      await expect(
        page.getByRole("heading", { name: "You’re Offline" }),
      ).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId("offline-row-bank")).toContainText(
        `${bank.due} due`,
      );
      const phone = await page.evaluate(() => ({
        sw: document.documentElement.scrollWidth,
        iw: window.innerWidth,
      }));
      expect(phone.sw, "no sideways scroll on the phone").toBeLessThanOrEqual(phone.iw);
      await net.offline(false);
    } finally {
      await net.close();
    }
  });

  // regression: sw-offline-while-online (staging pass 8-9-11 M2): online, one connection dropped on a navigation used to
  // answer the precached /offline page at once ("You're Offline" while the server answered in 100 ms). The worker now
  // retries while the browser is online (worker/navigation.ts). And the offline page's probe takes any answer from the
  // server, a 503 included, as the connection being back: "Reload this page" shows the server's real answer.
  test("online: a dropped navigation is retried, never the offline page; the offline page's probe takes a 503 as back online", async ({
    browser,
  }, testInfo) => {
    test.setTimeout(180_000);
    const net = await proxiedContext(browser, testInfo);
    const { page, proxy } = net;
    try {
      await swControlled(page);
      for (const path of ["/pricing", "/contact"]) {
        // The first request for the page loses its connection; the next one is answered.
        let dropped = 0;
        proxy.reset((p) => p === path && dropped++ === 0);
        const res = await page.goto(path, { waitUntil: "domcontentloaded" });
        expect(dropped, `${path}: the first try was dropped`).toBeGreaterThanOrEqual(2);
        expect(res?.status(), `${path}: the server's page`).toBe(200);
        await expect(page.getByRole("heading", { name: "You’re Offline" }), path).toHaveCount(0);
        expect(new URL(page.url()).pathname).toBe(path);
      }
      proxy.reset(null);

      // Really offline: the offline page.
      await net.offline(true);
      await page.goto("/help", { waitUntil: "domcontentloaded" });
      await expect(page.getByRole("heading", { name: "You’re Offline" })).toBeVisible({ timeout: 30_000 });
      // Back on the network, but the server is failing: /api/health answers 503.
      proxy.fail((p) => p === "/api/health", 503);
      await net.offline(false);
      await page.getByTestId("offline-retry").click();
      await expect(page.getByTestId("offline-chip").filter({ visible: true })).toHaveText(/Back online/i, { timeout: 30_000 });
      await expect(page.getByTestId("offline-retry")).toHaveAccessibleName("Reload this page");
      proxy.fail(null);
      await page.getByTestId("offline-retry").click();
      await page.waitForURL("**/help", { waitUntil: "domcontentloaded" });
      await expect(page.getByRole("heading", { name: "You’re Offline" })).toHaveCount(0, { timeout: 30_000 });
    } finally {
      await net.close();
    }
  });
});

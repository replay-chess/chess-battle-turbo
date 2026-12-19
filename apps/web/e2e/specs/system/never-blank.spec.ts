// Never a blank main area (fix-r3, staging 2026-12-04 N3: one `/play/online` load took over 25 s and then showed the
// sidebar with an EMPTY main area until a reload).
//   - The cause found: the (app) error boundary (and the root and marketing ones) drew its body from a lazy chunk
//     (`next/dynamic` with no `loading`): when a page failed — a server error, or the RSC stream cut by a lost or
//     broken response — the boundary rendered NOTHING until that chunk arrived, and a lost chunk request left the
//     shell with an empty main area for good. The test fails the page (/dev/throw/app) and loses every lazy chunk the
//     page did not name in its HTML: the main area must still show the error with Reload at once.
//   - A slow-document proxy holds the streamed part of the page (a slow tail of the response); within a few seconds
//     every app route's main area shows its loading skeleton or its content, never nothing.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { startSlowDocumentProxy } from "../../fixtures/slow-document";
import { WEB_PORT } from "../../fixtures/socket-server";
import { expect, test } from "../../fixtures/games";

/** `/play/online` exists only with play-hub-v3 on (its layout answers 404 while off, phase-09 plan §4.2). */
const HUB_ON = /(?:^|,)\s*play-hub-v3:on\b/.test(process.env.FLAGS_OVERRIDE ?? "") || process.env.E2E_PLAY_HUB_V3 === "on";
const HUB_ROUTE = "/play/online?tc=5%2B3&pos=start&color=random";

const ROUTES = [
  HUB_ROUTE,
  "/home",
  "/play?tab=friend",
  "/train",
];

/** What the main area shows: visible text, an aria-busy skeleton, or a visible element of real size. */
async function mainState(page: import("@playwright/test").Page) {
  return page.evaluate(() => {
    const main = document.querySelector("main#main");
    if (!main) return { main: false, text: 0, busy: false, boxes: 0 };
    const visible = (el: Element) => {
      const r = el.getBoundingClientRect();
      const st = getComputedStyle(el);
      return (
        r.width > 40 &&
        r.height > 20 &&
        st.visibility !== "hidden" &&
        st.display !== "none" &&
        Number(st.opacity) > 0.05
      );
    };
    const busy = [...main.querySelectorAll('[aria-busy="true"]')].some(visible);
    const boxes = [...main.querySelectorAll("*")].filter(
      (el) => el.closest("[hidden]") === null && visible(el),
    ).length;
    return {
      main: true,
      text: (main as HTMLElement).innerText.trim().length,
      busy,
      boxes,
    };
  });
}

test.describe("never a blank main area @p11 @local-only", () => {
  // Prefetches cut when the proxy closes, and the failed page's own 500.
  test.use({
    allowConsole: [
      [
        /Failed to fetch RSC payload/,
        /status of 500/,
        /DevThrowError|Error thrown on purpose|dev-throw/i,
      ],
      { scope: "test" },
    ],
  });

  test.describe("a failed page", () => {
    // The page fails on purpose (its 500 and the server error are what it shows): reported, not failed on.
    test.use({ consoleGuard: "report" });
    test("a failed page whose error chunk never arrives still shows the error with Reload", async ({
      seat,
    }, testInfo) => {
      testInfo.setTimeout(120_000);
      const me = await seat("O");
      const page = me.page;
      await page.goto("/home", { waitUntil: "load" });
      // A page that failed on the server is sent as Next's bare error document and drawn in the browser. Every chunk
      // loads except the boundary's lazy 500 body (components/system/ErrorBody.tsx: the built chunk that holds its
      // markers, found in this run's dist), which is lost: requested and never answered.
      const chunks = path.join(
        process.cwd(),
        process.env.NEXT_DIST_DIR || ".next",
        "static",
        "chunks",
      );
      const bodyChunks = new Set(
        readdirSync(chunks).filter(
          (f) =>
            f.endsWith(".js") &&
            readFileSync(path.join(chunks, f), "utf8").includes(
              "error-500-reloading",
            ),
        ),
      );
      expect(
        bodyChunks.size,
        "the 500 body is its own lazy chunk",
      ).toBeGreaterThanOrEqual(1);
      const lost: string[] = [];
      await page.route("**/_next/static/chunks/*.js*", async (route) => {
        const file = new URL(route.request().url()).pathname.split("/").pop()!;
        if (bodyChunks.has(file)) {
          lost.push(file);
          return; // never answered: a lost request
        }
        await route.continue();
      });
      await page.goto("/dev/throw/app", { waitUntil: "commit" });
      await expect(page.locator("main#main")).toBeVisible({ timeout: 30_000 });
      // The 500 body never arrives, so what shows is the boundary's own first frame: the error with Reload.
      const fallback = page.locator('main#main [data-testid="error-fallback"]');
      await expect(fallback).toBeVisible({ timeout: 15_000 });
      // While the body has not arrived the shell and the boundary's first frame stay (before fix-r3 nothing rendered at
      // all: the lazy body suspended the whole tree). How many body chunk requests were cut is recorded, not asserted.
      testInfo.annotations.push({
        type: "lost-body-chunks",
        description: String(lost.length),
      });
      await expect(fallback).toBeVisible();
      await expect(
        fallback.getByRole("button", { name: /reload|try again/i }).first(),
      ).toBeVisible();
      await page.unrouteAll({ behavior: "ignoreErrors" });
    });
  });

  for (const route of ROUTES) {
    // The hub route also carries @p9, so the P9 step (FLAGS_OVERRIDE with play-hub-v3:on) runs it; under the default
    // e2e flags (hub off) it is a 404 by design and has no main area to test (FIX-1: it was red in every P13 run).
    const tag = route === HUB_ROUTE ? " @p9" : "";
    test(`${route.split("?")[0]}: the main area shows a skeleton or content while the page's tail is held${tag}`, async ({
      seat,
    }, testInfo) => {
      test.skip(route === HUB_ROUTE && !HUB_ON, "/play/online exists only with play-hub-v3 on (404 by design while off): the @p9 step runs it");
      testInfo.setTimeout(150_000);
      const proxy = await startSlowDocumentProxy({
        target: WEB_PORT,
        match: (p) => p === route.split("?")[0],
      });
      try {
        const me = await seat("O", { contextOptions: { baseURL: proxy.url } });
        const page = me.page;
        await page.goto("/home", { waitUntil: "load" });
        proxy.hold(12_000);
        await page.goto(route, { waitUntil: "commit" });
        await page.waitForTimeout(3_000);
        const during = await mainState(page);
        expect(during.main, "the shell's main element is there").toBe(true);
        expect(
          during.busy || during.text > 0 || during.boxes > 3,
          `main is not blank while held: ${JSON.stringify(during)}`,
        ).toBe(true);
        await page.waitForLoadState("load", { timeout: 60_000 });
        const after = await mainState(page);
        expect(
          after.text > 0 || after.busy,
          `main after release: ${JSON.stringify(after)}`,
        ).toBe(true);
      } finally {
        await proxy.close();
      }
    });
  }
});

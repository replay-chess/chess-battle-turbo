// Pins FIX-1's React #418 fix (lib/react/segment-slot.ts; verify-2 tests m3). @p11
// The race: a layout's page segment arrives as a lazy RSC row; React replayed the suspended host element that listed it
// and re-claimed a DOM node from an already advanced hydration cursor (#418 on the marketing <header>). It showed on
// about 1 load in 3 for a signed-in member on /terms, /help and /contact, so one load proves nothing: this test loads
// each page ten times, fresh, and fails on any hydration error or #418 page error (also with the console guard off).
// Review round 3 (brief e): QA saw #418 intermittently on /, /home and /pricing in parallel runs (a busy machine:
// hydration seconds after the server render). The second group loads those pages fresh, signed out and signed in, with
// the CPU throttled 4× (Chromium) so hydration runs late, as it did under load.
// Data: shared member A (signs in only; read-only).
import { expect, test } from "../review/_lib/review";

const PAGES = ["/terms", "/help", "/contact"] as const;
const LOADS = 10;
const HYDRATION = /Minified React error #418|#418|Hydration failed|hydrat(ion|ing) (error|mismatch)|did not match/i;

test.describe("P11 hydration (signed-in member, marketing shell) @p11", () => {
  test("ten fresh loads of /terms, /help and /contact hydrate without #418", async ({ page, member }) => {
    test.setTimeout(300_000);
    await member("A");
    const problems: string[] = [];
    page.on("pageerror", (e) => {
      if (HYDRATION.test(e.message)) problems.push(`${page.url()}: ${e.message.slice(0, 200)}`);
    });
    page.on("console", (m) => {
      if (m.type() === "error" && HYDRATION.test(m.text())) problems.push(`${page.url()}: ${m.text().slice(0, 200)}`);
    });
    for (const path of PAGES) {
      for (let i = 0; i < LOADS; i++) {
        const res = await page.goto(path, { waitUntil: "load" });
        expect(res?.status(), path).toBe(200);
        // Hydration is over once the page's islands answer; the header is the element #418 named.
        await expect(page.locator("header").first()).toBeVisible();
        await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => undefined);
      }
    }
    expect(problems, "hydration errors over 30 loads").toEqual([]);
  });
});

test.describe("P11 hydration under a slow CPU (/, /pricing, /home) @p11", () => {
  for (const who of ["signed out", "member A"] as const) {
    test(`${who}: fresh loads with the CPU throttled hydrate without #418`, async ({ page, member, browserName }) => {
      test.setTimeout(300_000);
      if (who === "member A") await member("A");
      const problems: string[] = [];
      page.on("pageerror", (e) => {
        if (HYDRATION.test(e.message)) problems.push(`${page.url()}: ${e.message.slice(0, 300)}`);
      });
      page.on("console", (m) => {
        if (m.type() === "error" && HYDRATION.test(m.text())) problems.push(`${page.url()}: ${m.text().slice(0, 300)}`);
      });
      if (browserName === "chromium") {
        const cdp = await page.context().newCDPSession(page);
        await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
      }
      const paths = who === "signed out" ? ["/", "/pricing", "/about"] : ["/home", "/pricing", "/terms"];
      for (const path of paths) {
        for (let i = 0; i < 8; i++) {
          const res = await page.goto(path, { waitUntil: "load", timeout: 90_000 });
          expect(res?.status(), path).toBe(200);
          await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => undefined);
        }
      }
      expect(problems, "hydration errors").toEqual([]);
    });
  }
});

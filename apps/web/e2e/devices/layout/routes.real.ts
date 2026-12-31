// Real-route layer (phase-01 plan §12.4, CT X9; 1Q·2). Automates owner test T1.
//
// The demo routes in routes.ts prove the layout on fixed data. This layer signs in as a shared member and
// walks the real (app) pages on five projects: desktop-1440@100/150, iphone@100/125 and ipad-portrait@100
// (playwright.devices.config.ts adds this file to those projects only). On each page it checks:
//   - the shell renders in the mode expectedShellMode() predicts for the viewport and pointer;
//   - nothing scrolls sideways (document and main);
//   - after scrolling to the end, a legacy fixed CTA bar sits above the tab bar.
// Read-only for the member: it only loads pages.
//
// Needs the member's Clerk login (.env.test, loaded by the config) and a server with the dev database:
//   cd apps/web && npx playwright test -c playwright.devices.config.ts routes.real.ts
//   (DEVICES_BASE_URL=http://localhost:3000 to reuse the shared next dev)
import { clerkSetup } from "@clerk/testing/playwright";
import type { Page } from "@playwright/test";
import { signIn } from "../../fixtures/auth";
import { expect, shellModeFor, test, waitForStable } from "./fixtures";
import { NAV_WIDTH } from "./modes";

/** The projects that run this file (the config's REAL_ROUTE_PROJECTS mirrors it). */
const REAL_ROUTE_PROJECTS = [
  "desktop-1440@100",
  "desktop-1440@150",
  "iphone@100",
  "iphone@125",
  "ipad-portrait@100",
] as const;

const MEMBER = "A";

type EndMetrics = {
  vw: number;
  vh: number;
  scrollW: number;
  main: { sw: number; cw: number } | null;
  cta: { top: number; bottom: number } | null;
  tabbar: { top: number; bottom: number } | null;
};

/** Scrolls the document and main to the end, then measures the overflow and the fixed bars. */
async function scrollAndMeasure(page: Page): Promise<EndMetrics> {
  return page.evaluate(async () => {
    const main = document.querySelector<HTMLElement>("[data-rc-main]");
    window.scrollTo(0, document.scrollingElement!.scrollHeight);
    if (main) main.scrollTop = main.scrollHeight;
    await new Promise<void>((r) => requestAnimationFrame(() => requestAnimationFrame(() => r())));
    const visible = (el: Element) => {
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return cs.display !== "none" && cs.visibility !== "hidden" && r.width > 0 && r.height > 0;
    };
    const box = (el: Element | null | undefined) => {
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom };
    };
    // Legacy pages place their fixed CTA bars with bottom-[var(--rc-fixed-bottom)] (viewport.css).
    const cta = [...document.querySelectorAll('[class*="bottom-[var(--rc-fixed-bottom"]')].find(
      (el) => getComputedStyle(el).position === "fixed" && visible(el),
    );
    const tab = document.querySelector("[data-rc-tabbar]");
    const de = document.documentElement;
    return {
      vw: de.clientWidth,
      vh: de.clientHeight,
      scrollW: document.scrollingElement!.scrollWidth,
      main: main && { sw: main.scrollWidth, cw: main.clientWidth },
      cta: box(cta),
      tabbar: tab && visible(tab) ? box(tab) : null,
    };
  });
}

async function gotoReal(page: Page, path: string) {
  for (let attempt = 0; ; attempt++) {
    try {
      const res = await page.goto(path, { waitUntil: "domcontentloaded", timeout: 90_000 });
      expect(res?.status(), `${path} status`).toBe(200);
      break;
    } catch (error) {
      if (attempt > 0 || !/ERR_ABORTED|frame was detached|interrupted|Timeout/i.test(String(error))) throw error;
    }
  }
  await expect(page.getByTestId("app-shell"), `${path}: the member shell`).toBeVisible({ timeout: 30_000 });
  await waitForStable(page);
}

test.describe("real routes @p1", () => {
  test.beforeAll(async () => {
    // The Clerk testing token (CLERK_FAPI / CLERK_TESTING_TOKEN) the sign-in helper needs; the main suite
    // gets it from its global setup, this config has none.
    await clerkSetup();
  });

  test("member pages: shell mode, no sideways scroll, CTA bars above the tab bar", async ({ page }) => {
    test.setTimeout(300_000);
    const project = test.info().project.name;
    test.skip(!(REAL_ROUTE_PROJECTS as readonly string[]).includes(project), `real routes run on ${REAL_ROUTE_PROJECTS.join(", ")}`);
    const email = process.env[`E2E_USER_${MEMBER}_EMAIL`];
    test.skip(!email, `E2E_USER_${MEMBER}_EMAIL is not set (.env.test)`);
    await signIn(page, email!, process.env[`E2E_USER_${MEMBER}_PASSWORD`] ?? "");

    const me = await page.request.get("/api/me", { headers: { accept: "application/json" } });
    expect(me.status(), "GET /api/me").toBe(200);
    const ref = ((await me.json()) as { data?: { user?: { ref?: string } } }).data?.user?.ref;
    expect(ref, "the member's ref from /api/me").toBeTruthy();

    // P8 (D8-1): /legends and /openings left the member shell for the public Learn pages (the P8 test below).
    for (const path of ["/play", "/tournaments", `/profile/${ref}`]) {
      await test.step(path, async () => {
        await gotoReal(page, path);
        const mode = await shellModeFor(page);
        if (mode === "tabbar") {
          await expect(page.locator("[data-rc-tabbar]"), `${path}: tab bar`).toBeVisible();
          await expect(page.locator("[data-rc-nav]"), `${path}: no side nav in tab-bar mode`).toBeHidden();
        } else {
          const nav = await page.locator("[data-rc-nav]").boundingBox();
          expect(nav, `${path}: ${mode} nav visible`).not.toBeNull();
          expect(Math.abs(nav!.width - NAV_WIDTH[mode]), `${path}: ${mode} nav width ${nav!.width}`).toBeLessThanOrEqual(1);
          await expect(page.locator("[data-rc-tabbar]"), `${path}: no tab bar in ${mode} mode`).toBeHidden();
        }

        // Entrance animations can hold a fixed bar inside a transformed ancestor for a moment: measure until
        // two readings 300 ms apart agree.
        let m = await scrollAndMeasure(page);
        await expect(async () => {
          const a = await scrollAndMeasure(page);
          await page.waitForTimeout(300);
          m = await scrollAndMeasure(page);
          expect(JSON.stringify(m)).toBe(JSON.stringify(a));
        }).toPass({ timeout: 20_000 });

        expect(m.scrollW, `${path}: no horizontal page scroll ${JSON.stringify(m)}`).toBeLessThanOrEqual(m.vw + 1);
        if (m.main) expect(m.main.sw, `${path}: main has no horizontal overflow`).toBeLessThanOrEqual(m.main.cw + 1);
        test.info().annotations.push({
          type: "measured",
          description: `${path.replace(ref!, "<A>")}: ${mode}${m.cta ? ", CTA bar" : ""}${m.tabbar ? ", tab bar" : ""}`,
        });
        if (m.cta) {
          expect(m.cta.bottom, `${path}: CTA bar inside the viewport ${JSON.stringify(m)}`).toBeLessThanOrEqual(m.vh + 1);
          if (m.tabbar) {
            expect(m.cta.bottom, `${path}: CTA bar above the tab bar ${JSON.stringify(m)}`).toBeLessThanOrEqual(
              m.tabbar.top + 1,
            );
          }
        }
      });
    }
  });

  // P8 (phase-08 plan §12.3 "routes.real.ts additions"): the public Learn pages signed in as a shared member. They are
  // the same static pages a visitor gets (D8-1): the marketing header with the member's "Play" island, the Learn
  // sub-nav, no app shell; nothing scrolls sideways. The lesson player (P8b) is a member page: immersive, one viewport.
  // Read-only: loading the lesson writes nothing (a view is not a start).
  test("P8 pages: the Learn catalogues as a member, and the lesson player @p8", async ({ page }) => {
    test.setTimeout(300_000);
    const project = test.info().project.name;
    test.skip(!(REAL_ROUTE_PROJECTS as readonly string[]).includes(project), `real routes run on ${REAL_ROUTE_PROJECTS.join(", ")}`);
    const email = process.env[`E2E_USER_${MEMBER}_EMAIL`];
    test.skip(!email, `E2E_USER_${MEMBER}_EMAIL is not set (.env.test)`);
    await signIn(page, email!, process.env[`E2E_USER_${MEMBER}_PASSWORD`] ?? "");
    for (const path of ["/legends", "/legends/paul-morphy", "/legends/positions", "/openings", "/openings/italian-game"]) {
      await test.step(path, async () => {
        const res = await page.goto(path, { waitUntil: "domcontentloaded", timeout: 90_000 });
        expect(res?.status(), `${path} status`).toBe(200);
        await expect(page.getByTestId("mkt-nav").first(), `${path}: the marketing header`).toBeVisible({ timeout: 30_000 });
        await expect(page.getByTestId("app-shell"), `${path}: no member shell on a public page`).toHaveCount(0);
        await waitForStable(page);
        const m = await scrollAndMeasure(page);
        expect(m.scrollW, `${path}: no horizontal page scroll ${JSON.stringify(m)}`).toBeLessThanOrEqual(m.vw + 1);
      });
    }
    await test.step("/learn/lessons/morphy-opera-game", async () => {
      const res = await page.goto("/learn/lessons/morphy-opera-game", { waitUntil: "domcontentloaded", timeout: 90_000 });
      expect(res?.status(), "the lesson page").toBe(200);
      await expect(page.getByTestId("lesson-player")).toBeVisible({ timeout: 60_000 });
      await waitForStable(page);
      await expect(page.locator("[data-rc-tabbar]"), "immersive: no tab bar").toBeHidden();
      const m = await scrollAndMeasure(page);
      expect(m.scrollW, `the lesson: no horizontal page scroll ${JSON.stringify(m)}`).toBeLessThanOrEqual(m.vw + 1);
    });
  });

  // P3 (phase-03 plan §12.3 "Real-route layer"): member A's seeded review, its legend comparison and the archive. The
  // review and the comparison are immersive board screens (no tab bar, one viewport, the board in view); /games keeps
  // the shell and scrolls inside its list only.
  test("P3 pages: the review, the comparison and /games @p3", async ({ page }) => {
    test.setTimeout(300_000);
    const project = test.info().project.name;
    test.skip(!(REAL_ROUTE_PROJECTS as readonly string[]).includes(project), `real routes run on ${REAL_ROUTE_PROJECTS.join(", ")}`);
    const email = process.env[`E2E_USER_${MEMBER}_EMAIL`];
    test.skip(!email, `E2E_USER_${MEMBER}_EMAIL is not set (.env.test)`);
    const { prepareReviewData } = await import("../../specs/review/_lib/review");
    const refs = await prepareReviewData();
    await signIn(page, email!, process.env[`E2E_USER_${MEMBER}_PASSWORD`] ?? "");

    for (const [path, ready] of [
      [`/review/${refs.GAME}`, "review-screen"],
      [`/review/${refs.LEGEND}/legend`, "compare-screen"],
    ] as const) {
      await test.step(path, async () => {
        const res = await page.goto(path, { waitUntil: "domcontentloaded", timeout: 90_000 });
        expect(res?.status(), `${path} status`).toBe(200);
        await expect(page.getByTestId(ready)).toBeVisible({ timeout: 60_000 });
        await waitForStable(page);
        await expect(page.locator("[data-rc-tabbar]:visible"), `${path}: no tab bar on an immersive route`).toHaveCount(0);
        const m = await page.evaluate(() => ({
          sh: document.scrollingElement!.scrollHeight,
          ih: innerHeight,
          sw: document.scrollingElement!.scrollWidth,
          iw: document.documentElement.clientWidth,
        }));
        expect(m.sh, `${path}: no document scroll`).toBeLessThanOrEqual(m.ih + 1);
        expect(m.sw, `${path}: no sideways scroll`).toBeLessThanOrEqual(m.iw + 1);
        const board = await page.locator('[data-testid="chess-board"]').first().boundingBox();
        expect(board, `${path}: board`).not.toBeNull();
        expect(board!.y + board!.height, `${path}: board inside the viewport`).toBeLessThanOrEqual(m.ih + 1);
        expect(board!.width, `${path}: board ≥ 220 px`).toBeGreaterThanOrEqual(220);
      });
    }

    await test.step("/games", async () => {
      await gotoReal(page, "/games");
      await expect(page.getByTestId("games-archive")).toHaveAttribute("data-state", "default", { timeout: 60_000 });
      const m = await scrollAndMeasure(page);
      expect(m.scrollW, `/games: no horizontal page scroll ${JSON.stringify(m)}`).toBeLessThanOrEqual(m.vw + 1);
      const list = page.getByTestId("games-list");
      expect(await list.evaluate((el) => el.scrollHeight >= el.clientHeight), "/games: the list is the scroller").toBe(true);
    });
  });

  // P4 (phase-04 plan §12.4 "Real-route layer"): /onboarding/welcome and /onboarding/link for a fresh sign-up (pool
  // persona `onboarding-fresh`), /settings/connected with both accounts linked (`connected-both`), and
  // /checkout/activating for member A ("already a member", no checkout return). One viewport on the onboarding steps
  // and the activating page (the document never scrolls, the primary action is in view); the settings page keeps the
  // shell and never scrolls sideways.
  test("P4 pages: onboarding, connected accounts, checkout activating @p4", async ({ page }, testInfo) => {
    test.setTimeout(300_000);
    const project = testInfo.project.name;
    test.skip(!(REAL_ROUTE_PROJECTS as readonly string[]).includes(project), `real routes run on ${REAL_ROUTE_PROJECTS.join(", ")}`);
    const { leasePersona } = await import("../../fixtures/lease");
    const { poolEmail, poolSlot } = await import("../../fixtures/users");
    const { refreshSessionClaims } = await import("../../fixtures/auth");
    const email = poolEmail(poolSlot(testInfo.parallelIndex, 0));

    const oneViewport = async (path: string, primary: string) => {
      const m = await page.evaluate(() => ({
        sh: document.scrollingElement!.scrollHeight,
        ih: innerHeight,
        sw: document.scrollingElement!.scrollWidth,
        iw: document.documentElement.clientWidth,
      }));
      expect(m.sh, `${path}: no document scroll`).toBeLessThanOrEqual(m.ih + 1);
      expect(m.sw, `${path}: no sideways scroll`).toBeLessThanOrEqual(m.iw + 1);
      const box = await page.locator(primary).filter({ visible: true }).last().boundingBox();
      expect(box, `${path}: primary action laid out`).not.toBeNull();
      expect(box!.y + box!.height, `${path}: primary action inside the viewport`).toBeLessThanOrEqual(m.ih + 1);
    };

    await signIn(page, email, "");
    await leasePersona("onboarding-fresh", testInfo);
    await refreshSessionClaims(page);
    for (const [path, ready, primary] of [
      ["/onboarding/welcome", '[data-testid="onb-welcome"]', '[data-testid="onb-get-started"]'],
      ["/onboarding/link", '[data-testid="onb-link"]', '[data-testid="onb-continue"]'],
    ] as const) {
      await test.step(path, async () => {
        const res = await page.goto(path, { waitUntil: "domcontentloaded", timeout: 90_000 });
        expect(res?.status(), `${path} status`).toBe(200);
        await expect(page.locator(ready)).toBeVisible({ timeout: 60_000 });
        await waitForStable(page);
        await oneViewport(path, primary);
      });
    }

    await leasePersona("connected-both", testInfo);
    await refreshSessionClaims(page);
    await test.step("/settings/connected", async () => {
      await gotoReal(page, "/settings/connected");
      await expect(page.getByTestId("settings-connected")).toHaveAttribute("data-state", /both_linked|private_games/, { timeout: 60_000 });
      const m = await scrollAndMeasure(page);
      expect(m.scrollW, `/settings/connected: no horizontal page scroll ${JSON.stringify(m)}`).toBeLessThanOrEqual(m.vw + 1);
      if (m.main) expect(m.main.sw, "/settings/connected: main has no horizontal overflow").toBeLessThanOrEqual(m.main.cw + 1);
    });

    const memberEmail = process.env[`E2E_USER_${MEMBER}_EMAIL`];
    test.skip(!memberEmail, `E2E_USER_${MEMBER}_EMAIL is not set (.env.test)`);
    await page.context().clearCookies();
    await signIn(page, memberEmail!, process.env[`E2E_USER_${MEMBER}_PASSWORD`] ?? "");
    await test.step("/checkout/activating (already a member)", async () => {
      const res = await page.goto("/checkout/activating", { waitUntil: "domcontentloaded", timeout: 90_000 });
      expect(res?.status()).toBe(200);
      await expect(page.getByTestId("activation-card")).toHaveAttribute("data-state", "success", { timeout: 60_000 });
      await waitForStable(page);
      await oneViewport("/checkout/activating", '[data-testid="activation-continue"]');
    });
  });

  // P6 (phase-06 plan §12.4 "Real-route layer"): /train/weakness and the drill config of the member's first drillable row,
  // signed in as the leased `weak-member` (54 real CC0 games graded by the analysis worker this config starts with
  // DEVICES_WORKER=1, the bank and the READY profile; pool slot 1 of the worker). Each page: one viewport (only the
  // content panels scroll), the header (or the tab-bar top bar's title) and the headline, the first row's header in
  // the viewport, the tabs visible without scrolling on the desktop, the tab bar on phones, touch targets ≥ 44 px in
  // the shell, and axe without serious violations. The `loading` boards are demo-only (no route skeleton under /train).
  test("P6 pages: the Weakness Profile and its drill config @p6", async ({ page }, testInfo) => {
    test.setTimeout(600_000);
    const project = testInfo.project.name;
    test.skip(!(REAL_ROUTE_PROJECTS as readonly string[]).includes(project), `real routes run on ${REAL_ROUTE_PROJECTS.join(", ")}`);
    const { leasePersona } = await import("../../fixtures/lease");
    const { poolEmail, poolSlot } = await import("../../fixtures/users");
    const { expectTapTargets } = await import("../helpers");
    const { expectNoAxeViolations } = await import("../a11y");
    const email = poolEmail(poolSlot(testInfo.parallelIndex, 1));
    await signIn(page, email, "");
    await leasePersona("weak-member", testInfo, 1);
    const res = await page.request.get("/api/train/weakness");
    expect(res.status(), "TR-5").toBe(200);
    const payload = ((await res.json()) as { data: { status: string; top: { slug: string; matchable: boolean; inBank: number }[] } }).data;
    expect(payload.status).toBe("ready");
    const row = payload.top.find((r) => r.matchable && r.inBank > 0) ?? payload.top[0]!;

    for (const [path, ready] of [
      ["/train/weakness", '[data-testid="weakness"][data-status="ready"]'],
      [`/train/weakness/${row.slug}`, '[data-testid="weakness-drill-start"]'],
    ] as const) {
      await test.step(path, async () => {
        await gotoReal(page, path);
        await expect(page.locator(ready).filter({ visible: true }).first()).toBeVisible({ timeout: 60_000 });
        await waitForStable(page);
        const m = await page.evaluate(() => ({ sh: document.scrollingElement!.scrollHeight, ih: innerHeight, sw: document.scrollingElement!.scrollWidth, iw: document.documentElement.clientWidth }));
        expect(m.sh, `${path}: no document scroll`).toBeLessThanOrEqual(m.ih + 1);
        expect(m.sw, `${path}: no sideways scroll`).toBeLessThanOrEqual(m.iw + 1);
        const mode = await shellModeFor(page);
        if (mode === "tabbar") {
          await expect(page.locator("[data-rc-tabbar]"), `${path}: tab bar`).toBeVisible();
          await expect(page.getByTestId("shell-topbar-title")).toContainText(/weakness profile/i);
        } else {
          await expect(page.getByTestId("weakness-header")).toBeVisible();
        }
        await expect(page.getByTestId("weakness-headline").filter({ visible: true }).first()).toBeVisible();
        const head = await page.getByTestId("weakness-row-head").filter({ visible: true }).first().boundingBox();
        expect(head, `${path}: the first row's header`).not.toBeNull();
        expect(head!.y + head!.height, `${path}: the first row's header inside the viewport`).toBeLessThanOrEqual(m.ih + 1);
        if (mode === "sidebar") {
          const tab = await page.getByTestId("weakness-tab-phase").boundingBox();
          expect(tab, `${path}: the breakdown tabs`).not.toBeNull();
          expect(tab!.y + tab!.height, `${path}: the tabs without scrolling the page`).toBeLessThanOrEqual(m.ih + 1);
        }
        await expectTapTargets(page);
        if (Number(testInfo.project.metadata?.zoom ?? 1) === 1) await expectNoAxeViolations(page, { include: '[data-testid="weakness"]', theme: "light" });
      });
    }
  });
  // P11 (phase-11 plan §12.3, X9; WP-I): the member's pages Phase 11 changed. An unknown URL is the in-shell 404 (status
  // 404, the member frame chosen before paint, no marketing header) and /pricing is the member view; neither scrolls
  // sideways. Read-only for member A.
  test("P11 pages: the member 404 frame and the member's /pricing @p11", async ({ page }) => {
    test.setTimeout(300_000);
    const project = test.info().project.name;
    test.skip(!(REAL_ROUTE_PROJECTS as readonly string[]).includes(project), `real routes run on ${REAL_ROUTE_PROJECTS.join(", ")}`);
    const email = process.env[`E2E_USER_${MEMBER}_EMAIL`];
    test.skip(!email, `E2E_USER_${MEMBER}_EMAIL is not set (.env.test)`);
    // The v3 frames exist on builds with NEXT_PUBLIC_PUBLIC_V3=on (devices-p11, devices-full); other device jobs build
    // today's site.
    test.skip(process.env.NEXT_PUBLIC_PUBLIC_V3 !== "on", "a NEXT_PUBLIC_PUBLIC_V3=on build only");
    await signIn(page, email!, process.env[`E2E_USER_${MEMBER}_PASSWORD`] ?? "");

    await test.step("/p11-unknown-page (404)", async () => {
      const res = await page.goto("/p11-unknown-page", { waitUntil: "domcontentloaded", timeout: 90_000 });
      expect(res?.status(), "an unknown URL answers 404").toBe(404);
      await waitForStable(page);
      await expect(page.locator("html")).toHaveAttribute("data-rc-nf", "member");
      await expect(page.locator("[data-nf-frame]:visible").getByRole("heading", { level: 1 })).toBeVisible();
      await expect(page.getByTestId("mkt-topnav").filter({ visible: true })).toHaveCount(0);
      const m = await page.evaluate(() => ({ sw: document.scrollingElement!.scrollWidth, iw: document.documentElement.clientWidth }));
      expect(m.sw, "no sideways scroll").toBeLessThanOrEqual(m.iw + 1);
    });

    await test.step("/pricing (member view)", async () => {
      const res = await page.goto("/pricing", { waitUntil: "domcontentloaded", timeout: 90_000 });
      expect(res?.status()).toBe(200);
      await waitForStable(page);
      await expect(page.getByText("Your membership").filter({ visible: true }).first()).toBeVisible({ timeout: 30_000 });
      const m = await page.evaluate(() => ({ sw: document.scrollingElement!.scrollWidth, iw: document.documentElement.clientWidth }));
      expect(m.sw, "no sideways scroll").toBeLessThanOrEqual(m.iw + 1);
    });
  });
});

// The P10 pages on Postgres rows across the device × zoom matrix (phase-10 plan §12.5 account.a11y "lease p10-profile |
// axe in light and dark on /@<u> (each tab), /settings/* …", §12.6 page list, §4.0 rules; verify-1 tests-quality 4: the
// device and a11y suites only walked /dev/ui fixtures). On the real routes of the leased p10-profile member (its games
// written by the persona writer and rated like play, its milestones, its settings): the document never scrolls, no
// horizontal overflow, touch targets ≥ 44 px on coarse projects, cumulative layout shift ≤ 0.05 from navigation start
// (Chromium's layout-shift entries), axe clean (serious/critical) in light and dark on the desktop project. @p10
import type { Page, TestInfo } from "@playwright/test";
import { expectNoAxeViolations } from "../a11y";
import { expect, expectTapTargets, isChromium, isCoarse, test, waitForStable } from "../helpers";

/** The projects the real routes run on (the lease is a database write: a few representative projects only). */
const REAL_PROJECTS = new Set(["desktop-1440@100", "desktop-1440@150", "iphone@100", "ipad-portrait@100", "android@100"]);
const CLS_BUDGET = 0.05;

async function watchShifts(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __rcCls: number; __rcShifts: string[] };
    w.__rcCls = 0;
    w.__rcShifts = [];
    try {
      new PerformanceObserver((list) => {
        for (const e of list.getEntries() as (PerformanceEntry & { value: number; hadRecentInput: boolean })[]) {
          if (e.hadRecentInput) continue;
          w.__rcCls += e.value;
          w.__rcShifts.push(`+${Math.round(e.startTime)}ms ${e.value.toFixed(4)}`);
        }
      }).observe({ type: "layout-shift", buffered: true });
    } catch {
      // WebKit has no layout-shift entries: the budget is checked on Chromium only.
    }
  });
}

async function expectPageRules(page: Page, testInfo: TestInfo, name: string) {
  await waitForStable(page);
  const m = await page.evaluate(() => ({
    doc: document.scrollingElement!.scrollHeight,
    h: window.innerHeight,
    overflowX: document.scrollingElement!.scrollWidth > window.innerWidth + 1,
  }));
  expect(m.overflowX, `${name}: no horizontal overflow`).toBe(false);
  expect(m.doc, `${name}: the document never scrolls (the panels do)`).toBeLessThanOrEqual(m.h + 1);
  if (await isCoarse(page)) await expectTapTargets(page, { root: "main" });
  if (isChromium(testInfo)) {
    const { cls, shifts } = await page.evaluate(() => {
      const w = window as unknown as { __rcCls: number; __rcShifts: string[] };
      return { cls: w.__rcCls, shifts: w.__rcShifts };
    });
    expect(cls, `${name}: cumulative layout shift (${shifts.join(" | ")})`).toBeLessThanOrEqual(CLS_BUDGET);
  }
}

test.describe("P10 real routes on devices", { tag: ["@p10"] }, () => {
  test.describe.configure({ mode: "serial" });

  test("own profile (each tab), settings sections and profile edit of p10-profile @p10", async ({ page }, testInfo) => {
    test.skip(!REAL_PROJECTS.has(testInfo.project.name), `real routes run on ${[...REAL_PROJECTS].join(", ")}`);
    test.setTimeout(420_000);
    const { clerkSetup } = await import("@clerk/testing/playwright");
    await clerkSetup();
    const { refreshSessionClaims, signIn } = await import("../../fixtures/auth");
    const { leasePersona } = await import("../../fixtures/lease");
    const { poolEmail, poolSlot } = await import("../../fixtures/users");
    const { userRowByEmail } = await import("../../specs/account/_profile");
    await watchShifts(page);
    // Sign in first, as routes.real.ts does: on a fresh database (CI's) the pool user's row exists only after its first
    // sign-in, and the lease writes into that row (CI run 51739328910: "no users row for e2e-pool03…").
    await signIn(page, poolEmail(poolSlot(testInfo.parallelIndex, 0)), "");
    const me = await leasePersona("p10-profile", testInfo);
    await refreshSessionClaims(page);
    const row = await userRowByEmail(me.email);
    expect(row?.username, "the persona has a handle").toBeTruthy();
    const desktop = testInfo.project.name === "desktop-1440@100";

    const pages: { path: string; ready: string; name: string }[] = [
      ...["overview", "games", "stats", "milestones"].map((tab) => ({
        path: `/@${row!.username}${tab === "overview" ? "" : `?tab=${tab}`}`,
        ready: '[data-testid="profile"]',
        name: `profile ${tab}`,
      })),
      ...["board", "pieces", "sounds", "training", "appearance", "notifications", "account", "connected", "membership"].map((s) => ({
        path: `/settings/${s}`,
        ready: '[data-testid="settings-shell"]',
        name: `settings ${s}`,
      })),
      { path: "/profile/edit", ready: '[data-testid="profile-edit"]', name: "profile edit" },
    ];
    for (const p of pages) {
      await test.step(p.name, async () => {
        const res = await page.goto(p.path, { waitUntil: "domcontentloaded", timeout: 90_000 });
        expect(res?.status(), p.path).toBe(200);
        await expect(page.locator(p.ready)).toBeVisible({ timeout: 60_000 });
        await expectPageRules(page, testInfo, p.name);
        if (desktop) {
          for (const theme of ["light", "dark"] as const) await expectNoAxeViolations(page, { include: "main", theme });
        }
      });
    }
  });
});

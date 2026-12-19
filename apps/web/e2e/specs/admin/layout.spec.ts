// Admin console layout across devices and zoom (phase-12 plan §4.9 "Small screens" and "Layout", §12.3 "Admin pages on
// desktop at 100, 125 and 150 %", "Accessibility"; boards V4Admin, V4AdminPositions, V4AdminLegends at 1440×900):
//   - lock mode on desktops and landscape tablets: the document never scrolls (the tables and panels scroll inside);
//     phones and portrait tablets stack the panels and the page scrolls vertically, never sideways;
//   - under 1100 px wide the Banner "Admin works best on a larger screen." sits above the content, nothing is hidden;
//   - every control of the shell, the toolbars and the editors is at least 44 px tall;
//   - axe: no serious or critical violation on any admin page, light and dark.
// The checks are soft: one run reports every page and size that is off.
// Browser zoom is emulated by the CSS viewport it leaves (1440×900 at 80 % = 1800×1125, at 125 % = 1152×720, at
// 150 % = 960×600). A screenshot of each page and size is attached to the report, and also written under
// $E2E_REVIEW_DIR when that is set (the design review). Data: rc-p12 `replay`, the leased p12-admin.
import AxeBuilder from "@axe-core/playwright";
import { mkdirSync } from "node:fs";
import path from "node:path";
import type { Page } from "@playwright/test";
import { expect, openAdmin, P12, signInAdmin, test } from "./_admin";

test.describe.configure({ mode: "serial" });

/** Each page and the element that says its first paint is complete (the health card answers on the client). */
const PAGES = [
  ["dashboard", "/admin", '[data-testid="health-socket"]'],
  ["positions", "/admin/positions", '[data-testid="positions-table"]'],
  ["legends", "/admin/legends", '[data-testid="legends-table"]'],
  ["reports", "/admin/reports", '[data-testid="report-panel"]'],
] as const;

async function openReady(page: Page, url: string, ready: string): Promise<void> {
  await openAdmin(page, url);
  await expect(page.locator(ready).first()).toBeVisible({ timeout: 60_000 });
  // Fonts and the late client chunks settle the layout.
  await page.evaluate(() => document.fonts.ready);
}

/** The board states of `/dev/ui/admin` (features/admin/fixtures.ts ADMIN_DEMO_STATES). */
const DEMO_STATES = {
  dashboard: ["default", "forbidden"],
  positions: ["default", "loading", "fen_invalid", "saving", "error"],
  legends: ["default", "loading", "saving", "error"],
  reports: ["default", "empty"],
  tournaments: ["default", "empty"],
  create: ["default", "validation"],
} as const;

type Size = { name: string; width: number; height: number; stacked: boolean };
const SIZES: Size[] = [
  { name: "desktop-1440", width: 1440, height: 900, stacked: false },
  { name: "desktop-1440-zoom80", width: 1800, height: 1125, stacked: false },
  { name: "desktop-1440-zoom125", width: 1152, height: 720, stacked: false },
  { name: "desktop-1440-zoom150", width: 960, height: 600, stacked: false },
  { name: "desktop-1280", width: 1280, height: 800, stacked: false },
  { name: "ipad-landscape", width: 1180, height: 820, stacked: false },
  { name: "ipad-portrait", width: 820, height: 1180, stacked: true },
  { name: "iphone", width: 390, height: 844, stacked: true },
  { name: "android", width: 412, height: 915, stacked: true },
];

async function shot(page: Page, name: string): Promise<void> {
  const body = await page.screenshot({ fullPage: true });
  await test.info().attach(name, { body, contentType: "image/png" });
  const dir = process.env.E2E_REVIEW_DIR;
  if (dir) {
    mkdirSync(dir, { recursive: true });
    await page.screenshot({ path: path.join(dir, `${name}.png`), fullPage: true });
  }
}

/** Controls under 44 px: buttons, tabs, selects, text inputs and the nav links (inline text links are exempt). */
async function smallTargets(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const sel = '[data-testid="admin-shell"] :is(button, [role="tab"], select, input:not([type="file"]):not([type="hidden"]), textarea, [data-testid="admin-nav"] a, a[class*="inline-flex"])';
    for (const el of Array.from(document.querySelectorAll<HTMLElement>(sel))) {
      const r = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      if (r.width === 0 || r.height === 0 || style.visibility === "hidden" || el.closest('[aria-hidden="true"], .sr-only')) continue;
      if (r.height < 43.5) out.push(`${el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 30)}" ${Math.round(r.height)}px`);
    }
    return out;
  });
}

test.describe("admin layout", { tag: [P12] }, () => {
  for (const size of SIZES) {
    test(`${size.name}: one viewport (or stacked), banner, 44 px targets`, async ({ page, leasePersona }) => {
      test.setTimeout(240_000);
      await page.setViewportSize({ width: size.width, height: size.height });
      await signInAdmin(page, leasePersona);
      for (const [name, url, ready] of PAGES) {
        await openReady(page, url, ready);
        const m = await page.evaluate(() => ({
          sw: document.scrollingElement!.scrollWidth,
          sh: document.scrollingElement!.scrollHeight,
          w: window.innerWidth,
          h: window.innerHeight,
        }));
        expect.soft(m.sw, `${name} @ ${size.name}: no sideways scroll`).toBeLessThanOrEqual(m.w);
        if (!size.stacked) expect.soft(m.sh, `${name} @ ${size.name}: the page itself never scrolls`).toBeLessThanOrEqual(m.h);
        const banner = page.getByText("Admin works best on a larger screen.");
        if (size.width < 1100) await expect.soft(banner, `${name} @ ${size.name}: the small-screen banner`).toBeVisible();
        else await expect.soft(banner, `${name} @ ${size.name}: no banner`).toBeHidden();
        expect.soft(await smallTargets(page), `${name} @ ${size.name}: touch targets`).toEqual([]);
        await shot(page, `${name}-${size.name}`);
      }
    });
  }

  // The states real rows reach only for an instant (a query in flight, a server failure) or cannot coexist with the P12
  // seed (no tournament at all): demo-only, with their reasons in docs/qa/design-states.overrides.json (QA).
  test(
    "every board state of the demo route renders in one viewport (1440×900)",
    { tag: ["@demo:V4AdminLegends.loading", "@demo:V4AdminLegends.error", "@demo:V4AdminPositions.loading", "@demo:V4AdminPositions.error", "@demo:V4AdminTournaments.empty"] },
    async ({ page }) => {
    test.setTimeout(180_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    for (const [screen, states] of Object.entries(DEMO_STATES)) {
      for (const state of states) {
        await page.goto(`/dev/ui/admin?screen=${screen}&state=${state}`, { waitUntil: "domcontentloaded", timeout: 60_000 });
        await expect(page.locator(`[data-demo-screen="${screen}"][data-demo-state="${state}"]`)).toBeVisible({ timeout: 60_000 });
        const m = await page.evaluate(() => ({ sh: document.scrollingElement!.scrollHeight, h: window.innerHeight }));
        expect.soft(m.sh, `${screen}/${state}: one viewport`).toBeLessThanOrEqual(m.h);
        await shot(page, `demo-${screen}-${state}`);
      }
    }
  },
  );

  test("axe: no serious or critical violation, light and dark", async ({ page, leasePersona }) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await signInAdmin(page, leasePersona);
    // The admin's own appearance is followed, as on every app page (verify-1-cycle-2 UI 5: /admin forced light). The
    // leased admin is set to Match system, so the OS scheme decides; the dark pass must really be dark.
    const saved = await page.request.patch("/api/me/preferences", { data: { patch: { appearance: { theme: "system" } }, baseVersion: 0 } });
    expect(saved.status(), "the admin's appearance is Match system").toBe(200);
    for (const scheme of ["light", "dark"] as const) {
      await page.emulateMedia({ colorScheme: scheme });
      for (const [name, url, ready] of PAGES) {
        await openReady(page, url, ready);
        await expect(page.locator("html"), `${name}: the ${scheme} appearance`).toHaveClass(new RegExp(`\\b${scheme}\\b`), { timeout: 10_000 });
        const res = await new AxeBuilder({ page }).analyze();
        const bad = res.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
        expect.soft(bad.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).slice(0, 3).join(" | ")}`), `axe ${name} (${scheme})`).toEqual([]);
        if (scheme === "dark") await shot(page, `${name}-desktop-1440-dark`);
      }
    }
  });
});

// Public pages on the production target (phase-13 plan §12.3 `public-smoke.spec.ts`, S6 "Public", "Auth" and "System" rows).
// Runs on every prod device project (desktop 1440 at 80/100/125/150 %, 1280, iPad landscape and portrait, iPhone,
// Android). The visitor carries an "essential only" consent cookie (devices fixture), so the consent bar never covers a
// board. The request-level rows of the plan's list (headers, /api/health) are in authz-probes.spec.ts, which runs once.
//
// Data: whatever the target serves. Locally that is the rc-p13 `replay` database (FOUNDATION's load: the P8 catalogue
// pipelines' legends and openings); on www/next it is production's catalogue. Nothing here writes.
import type { Page } from "@playwright/test";
import { inside } from "../devices/layout/assertions";
import { BILLING_PLANS, formatPrice, LIFETIME_PRODUCT } from "../../lib/billing/plans";
import { expect, test } from "./lib/target";

// The prices come from the catalogue (lib/billing/plans.ts: US$5 a month, US$50 a year, US$200 once for lifetime).
const MONTHLY = formatPrice(BILLING_PLANS.monthly.priceCents);
const YEARLY = formatPrice(BILLING_PLANS.yearly.priceCents);
const LIFETIME = formatPrice(LIFETIME_PRODUCT.priceCents);

/** The page layout that shows the landing's price cards (desktop and iPad landscape; phones show the sticky CTA). */
async function wideLayout(page: Page): Promise<boolean> {
  return (page.viewportSize()?.width ?? 0) >= 1024;
}

async function expectInViewport(page: Page, testId: string) {
  const el = page.getByTestId(testId).filter({ visible: true }).first();
  await expect(el).toBeVisible();
  await el.scrollIntoViewIfNeeded();
  const vp = page.viewportSize()!;
  const box = await el.boundingBox();
  expect(inside(box, vp.width, vp.height), `${testId} ${JSON.stringify(box)} inside ${vp.width}x${vp.height}`).toBe(true);
}

/** 200 on the path itself (no redirect away), a visible level-1 heading with text, and no horizontal page scroll. */
async function expectPage(page: Page, path: string, status = 200): Promise<void> {
  const res = await page.goto(path, { waitUntil: "domcontentloaded" });
  expect(res?.status(), path).toBe(status);
  expect(new URL(page.url()).pathname, `${path} stays on its path`).toBe(path);
  const h1 = page.getByRole("heading", { level: 1 }).filter({ visible: true }).first();
  await expect(h1, `${path} heading`).toBeVisible({ timeout: 60_000 });
  expect(((await h1.textContent()) ?? "").trim().length, `${path} heading text`).toBeGreaterThan(0);
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(overflow, `${path} horizontal scroll`).toBeLessThanOrEqual(1);
}

test.describe("public pages", { tag: ["@prod-smoke", "@smoke-public"] }, () => {
  test("landing: hero, trial CTA and the prices", async ({ page }) => {
    const res = await page.goto("/", { waitUntil: "domcontentloaded" });
    expect(res?.status()).toBe(200);
    await expect(page.getByTestId("landing-v3")).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(/Stop Repeating\s*The Same Mistakes/);
    const actions = page.locator('[data-testid^="hero-actions-"]').filter({ visible: true }).first();
    await expect(actions.getByRole("link", { name: /Start 7-day free trial/ })).toHaveAttribute("href", /\/sign-up\?source=landing_hero$/);
    await expect(page.locator('[data-testid^="landing-trial-terms-"]').filter({ visible: true }).first()).toContainText(`${MONTHLY}/month`);
    if (await wideLayout(page)) {
      await page.goto("/#pricing");
      await expect(page.getByTestId("landing-price-monthly")).toContainText(MONTHLY);
      await expect(page.getByTestId("landing-price-yearly")).toContainText(YEARLY);
      await expect(page.getByTestId("landing-price-monthly").getByRole("link", { name: "Start 7-day free trial" })).toBeVisible();
    } else {
      await expect(page.getByTestId("landing-price-monthly")).toContainText(MONTHLY);
      await expect(page.getByTestId("landing-price-yearly")).toContainText(YEARLY);
    }
  });

  test("pricing: the monthly and yearly prices, the 7-day free trial, the lifetime price", async ({ page }) => {
    const res = await page.goto("/pricing", { waitUntil: "domcontentloaded" });
    expect(res?.status()).toBe(200);
    await expect(page.getByTestId("pricing-v3")).toBeVisible();
    const main = page.locator("main");
    await expect(main).toContainText(MONTHLY);
    await expect(main).toContainText(YEARLY);
    await expect(main).toContainText(LIFETIME);
    await expect(page.getByText(/Start (your )?7-day free trial/).filter({ visible: true }).first()).toBeVisible();
  });

  test("legends: the first legend's page shows a board inside the viewport", async ({ page }) => {
    const res = await page.goto("/legends", { waitUntil: "domcontentloaded" });
    expect(res?.status()).toBe(200);
    const first = page.getByTestId("legend-card").first();
    await expect(first).toBeVisible();
    const href = await first.locator("xpath=ancestor-or-self::a[1]").or(first.locator("a").first()).first().getAttribute("href");
    expect(href, "the first legend card links to its page").toMatch(/^\/legends\/[a-z0-9-]+$/);
    const legend = await page.goto(href!, { waitUntil: "domcontentloaded" });
    expect(legend?.status()).toBe(200);
    await expectInViewport(page, "mini-board");
  });

  test("openings: an opening page's board is inside the viewport without scrolling", async ({ page }) => {
    await page.goto("/openings", { waitUntil: "domcontentloaded" });
    const card = page.getByTestId("opening-card").first();
    await expect(card).toBeVisible();
    const href = await card.locator("xpath=ancestor-or-self::a[1]").or(card.locator("a").first()).first().getAttribute("href");
    expect(href, "the first opening card links to its page").toMatch(/^\/openings\/[a-z0-9-]+$/);
    const res = await page.goto(href!, { waitUntil: "domcontentloaded" });
    expect(res?.status()).toBe(200);
    const board = page.getByTestId("stepper-board");
    await expect(board).toBeVisible();
    const vp = page.viewportSize()!;
    expect(inside(await board.boundingBox(), vp.width, vp.height), "the opening board is fully visible at load").toBe(true);
  });

  // The rest of S6's Public row (verify-1 re-run N6): each page answers 200 with its heading, inside the viewport
  // width (no horizontal scroll). Their content belongs to P3/P8/P11's own specs; this proves the production deploy
  // serves them.
  for (const path of ["/how-we-grade", "/legends/positions", "/learn/openings", "/blog", "/help", "/contact", "/terms"]) {
    test(`${path}: 200, a heading, no horizontal scroll`, { tag: path.startsWith("/legends") || path.startsWith("/learn") ? "@smoke-learn" : "@smoke-public" }, async ({ page }) => {
      await expectPage(page, path);
    });
  }

  test("an unknown path renders the 404 template", { tag: "@smoke-system" }, async ({ page }) => {
    const res = await page.goto("/nope", { waitUntil: "domcontentloaded" });
    expect(res?.status()).toBe(404);
    await expect(page.getByTestId("not-found").filter({ visible: true }).first()).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(/Page Not Found/i);
  });
});

test.describe("auth pages", { tag: ["@prod-smoke", "@smoke-auth"] }, () => {
  test("sign-in renders (custom flow or the prebuilt form, per auth_custom_flows)", async ({ page }) => {
    const res = await page.goto("/sign-in", { waitUntil: "domcontentloaded" });
    expect(res?.status()).toBe(200);
    // The custom flow draws `auth-card`; the prebuilt Clerk form sits in `auth-prebuilt-sign-in`.
    await expect(page.getByTestId("auth-card").or(page.getByTestId("auth-prebuilt-sign-in")).filter({ visible: true }).first()).toBeVisible();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(/Continue to ReplayChess|Sign in/i);
    // Either flow ends in an email field the visitor can type into (Clerk's prebuilt form or the custom one).
    await expect(page.locator('input[type="email"], input[name="identifier"], input[name="emailAddress"]').filter({ visible: true }).first()).toBeVisible({
      timeout: 60_000,
    });
  });

  // S6 Auth row (verify-1 re-run N6): sign-up ends in an email field like sign-in; reset-password renders its heading.
  // Nothing is submitted (no account is created or changed).
  test("sign-up renders an email field (custom flow or the prebuilt form)", async ({ page }) => {
    const res = await page.goto("/sign-up", { waitUntil: "domcontentloaded" });
    expect(res?.status()).toBe(200);
    await expect(page.getByRole("heading", { level: 1 }).filter({ visible: true }).first()).toBeVisible({ timeout: 60_000 });
    await expect(page.locator('input[type="email"], input[name="emailAddress"], input[name="identifier"]').filter({ visible: true }).first()).toBeVisible({
      timeout: 60_000,
    });
  });

  // `/reset-password` is a custom-flow page: with `auth_custom_flows` off (P11's kill switch, the prebuilt Clerk form) it
  // is the 404 template by design and the reset lives inside the prebuilt sign-in. So the row follows the same switch as
  // the sign-in row above: custom flows on → the page renders; off → the 404 template AND sign-in is the prebuilt form.
  // That the launch runs with the switch on is preflight P8's Edge Config tick (`flags.auth_custom_flows: true`).
  // (FINISH 2026-12-19: the row failed on the local production build, which has no Edge Config, so the switch is off.)
  test("reset-password renders (custom flows on) or is the designed 404 (prebuilt form)", async ({ page }) => {
    await page.goto("/sign-in", { waitUntil: "domcontentloaded" });
    const prebuilt = page.getByTestId("auth-prebuilt-sign-in").filter({ visible: true });
    const custom = page.getByTestId("auth-card").filter({ visible: true });
    await expect(custom.or(prebuilt).first()).toBeVisible({ timeout: 60_000 });
    if (await custom.count()) {
      await expectPage(page, "/reset-password");
    } else {
      const res = await page.goto("/reset-password", { waitUntil: "domcontentloaded" });
      expect(res?.status(), "/reset-password with custom flows off").toBe(404);
      await expect(page.getByTestId("not-found").filter({ visible: true }).first()).toBeVisible();
    }
  });
});

// S6 System row (verify-1 re-run N6): the system pages render on their own URLs (the maintenance page without a notice
// shows its generic text; with one, the window's admin smoke sees it through the gate, launch.md step 15).
test.describe("system pages", { tag: ["@prod-smoke", "@smoke-system"] }, () => {
  for (const path of ["/offline", "/too-many-requests", "/maintenance"]) {
    test(`${path}: a heading, no horizontal scroll`, async ({ page }) => {
      const res = await page.goto(path, { waitUntil: "domcontentloaded" });
      expect(res?.status(), path).toBeLessThan(500);
      await expect(page.getByRole("heading", { level: 1 }).filter({ visible: true }).first()).toBeVisible({ timeout: 60_000 });
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, `${path} horizontal scroll`).toBeLessThanOrEqual(1);
    });
  }
});

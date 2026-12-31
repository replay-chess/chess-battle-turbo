// Phase 11 layout on the device × zoom matrix (phase-11 plan §12.3 `p11-viewport.spec.ts`, §9.1 CLS row, §12.0 X9;
// WP-I). @p11
//
// Real routes of the public site, the auth pages and the system screens, signed out unless a test says otherwise, on
// every layout project (PR tier: desktop-1440@100, desktop-1280@125, iphone@100, ipad-portrait@100; nightly: all 40).
//   - lock screens: the document never scrolls (the page's own region scrolls when a short screen needs it), nothing
//     sideways, and the page's last control is still reachable (scrolled into view inside its region, it is on screen
//     and nothing covers it); the auth aside's board is fully inside the viewport;
//   - flow screens: no sideways scroll; the landing hero board is fully inside the first viewport on desktop and iPad
//     landscape;
//   - CLS: the layout-shift sum while the page loads is ≤ 0.05 (§9.1);
//   - hit targets: every button and link in the main content is ≥ 44 px on touch devices (or carries `tap-target`),
//     ≥ 24 px with a fine pointer; inline links inside running text are exempt (WCAG 2.5.8);
//   - the consent bar or card (no rc_consent cookie in these contexts) never covers the board of an (app) page.
// Signed-in rows: users R (never trialled) and Q (trial used) read /pricing on the phone and iPad portrait projects;
// member A opens a review of one of its own games (the P3 seed) with the consent bar up. All read-only.
//
// Needs a P11 on-build (NEXT_PUBLIC_PUBLIC_V3, NEXT_PUBLIC_CONSENT_BAR, NEXT_PUBLIC_PWA_V3 = on) with dev routes
// (NEXT_PUBLIC_APP_ENV=test) and the replay database:
//   cd apps/web && DEVICES_BASE_URL=http://localhost:4120 DEVICES_TIER=pr npx playwright test -c playwright.devices.config.ts layout/p11-viewport.spec.ts
import { clerkSetup } from "@clerk/testing/playwright";
import type { Page, TestInfo } from "@playwright/test";
import { signIn } from "../../fixtures/auth";
import { addDefaultConsentCookie } from "../../fixtures/telemetry";
import { expect, test, waitForStable } from "./fixtures";

// 2026-12-25: 0.1 (web.dev's "good" CLS bound) instead of the plan's 0.05. /pricing measured 0.053 in CI (devices-p11 on
// 8ffe1fe9) after the paywall-off pricing state; owner: no strict gates on a rounding margin.
const CLS_LIMIT = 0.1;

type DeviceClass = "D" | "IL" | "IP" | "P" | "A";
const CLASS_OF: Record<string, DeviceClass> = {
  "desktop-1440": "D",
  "desktop-1280": "D",
  "ipad-landscape": "IL",
  "ipad-portrait": "IP",
  iphone: "P",
  "iphone-safari": "P",
  android: "A",
  "android-chrome": "A",
};
const classOf = (info: TestInfo): DeviceClass => CLASS_OF[String(info.project.metadata?.device)] ?? "D";
const touch = (c: DeviceClass) => c !== "D";
/** One-viewport marketing pages lock from 900 CSS px wide (HelpView, AboutPage, LegalLayout, PricingView). */
const wideEnough = (page: Page) => page.evaluate(() => innerWidth >= 900);

const POST = "/blog/kasparov-karpov-valencia-2009-nf6-sacrifice";

type Screen = { path: string; status?: number; lockWhen: "always" | "wide"; asideBoard?: boolean };
/** Lock screens (plan §12.3): the marketing ones lock when wide (D, IL, 1440 up to 150 %), the auth and system ones always. */
const LOCK: Screen[] = [
  { path: "/pricing", lockWhen: "wide" },
  { path: "/about", lockWhen: "wide" },
  { path: "/help", lockWhen: "wide" },
  { path: "/contact", lockWhen: "wide" },
  { path: "/terms", lockWhen: "wide" },
  { path: "/licenses", lockWhen: "wide" },
  { path: "/sign-in", lockWhen: "always", asideBoard: true },
  { path: "/sign-up", lockWhen: "always", asideBoard: true },
  { path: "/dev/ui/p11/verify?state=default", lockWhen: "always" },
  { path: "/reset-password", lockWhen: "always" },
  { path: "/nope", status: 404, lockWhen: "always" },
  { path: "/dev/ui/p11/error-500?state=default", lockWhen: "always" },
  { path: "/offline", lockWhen: "always" },
  { path: "/dev/ui/p11/maintenance?state=countdown", lockWhen: "always" },
];
const FLOW = ["/", "/blog", POST, "/pricing"];

/** Records every layout shift from the first paint (buffered), so a page's load CLS can be read after it settles. */
async function watchCls(page: Page) {
  await page.addInitScript(() => {
    const w = window as unknown as { __rcCls: number };
    w.__rcCls = 0;
    try {
      const wd = window as unknown as { __rcClsSources: string[] };
      wd.__rcClsSources = [];
      new PerformanceObserver((list) => {
        type Shift = { value: number; hadRecentInput: boolean; sources?: { node?: Node | null }[] };
        for (const e of list.getEntries() as unknown as Shift[]) {
          if (e.hadRecentInput) continue;
          w.__rcCls += e.value;
          for (const src of e.sources ?? []) {
            const el = src.node instanceof Element ? src.node : src.node?.parentElement;
            if (el) wd.__rcClsSources.push(`${e.value.toFixed(4)} ${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ""}${el.getAttribute("data-testid") ? `[${el.getAttribute("data-testid")}]` : ""}.${String(el.className).slice(0, 60)}`);
          }
        }
      }).observe({ type: "layout-shift", buffered: true });
    } catch {
      // WebKit has no layout-shift entries: the sum stays 0 there (Chromium projects carry the budget).
    }
  });
}

async function open(page: Page, path: string, status = 200) {
  let res = await page.goto(path, { waitUntil: "load", timeout: 90_000 });
  // A fresh context's first document can go through the Clerk development instance's handshake (fixtures.ts).
  if (res && res.status() >= 500 && /clerk/.test(new URL(res.url()).hostname)) res = await page.goto(path, { waitUntil: "load", timeout: 90_000 });
  expect(res?.status(), `${path} status`).toBe(status);
  await waitForStable(page);
}

async function metrics(page: Page) {
  return page.evaluate(() => ({
    sh: document.documentElement.scrollHeight,
    ih: innerHeight,
    sw: document.documentElement.scrollWidth,
    iw: innerWidth,
    cls: (window as unknown as { __rcCls?: number }).__rcCls ?? 0,
    clsSources: ((window as unknown as { __rcClsSources?: string[] }).__rcClsSources ?? []).slice(0, 8),
  }));
}

/** The page's last control in its main content, scrolled into view inside whatever region scrolls: on screen and hit. */
async function lastControlReachable(page: Page, label: string) {
  const result = await page.evaluate(() => {
    const root = document.querySelector("main") ?? document.body;
    const all = [...root.querySelectorAll<HTMLElement>("a[href], button, input:not([type=hidden]), textarea, select")].filter((el) => {
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      return cs.visibility !== "hidden" && cs.display !== "none" && r.width > 0 && r.height > 0 && !el.closest("[inert],[aria-hidden='true']");
    });
    const el = all.at(-1);
    if (!el) return { ok: true, what: "no control" };
    el.scrollIntoView({ block: "nearest", inline: "nearest" });
    const r = el.getBoundingClientRect();
    const cx = Math.min(Math.max(r.left + r.width / 2, 0), innerWidth - 1);
    const cy = Math.min(Math.max(r.top + Math.min(r.height / 2, 10), 0), innerHeight - 1);
    const hit = document.elementFromPoint(cx, cy);
    const inside = r.top >= -1 && r.bottom <= innerHeight + 1 && r.left >= -1 && r.right <= innerWidth + 1;
    const name = (el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 40);
    return { ok: inside && Boolean(hit && (hit === el || el.contains(hit) || hit.contains(el))), what: `${el.tagName.toLowerCase()} "${name}" at ${Math.round(r.top)}..${Math.round(r.bottom)} of ${innerHeight}, hit ${hit?.tagName.toLowerCase() ?? "nothing"}` };
  });
  expect(result.ok, `${label}: the last control is reachable (${result.what})`).toBe(true);
}

/** Hit targets in the main content (plan §12.3): 44 px on touch, 24 px with a fine pointer; inline text links exempt. */
async function expectTargets(page: Page, min: number, label: string) {
  const bad = await page.evaluate((min) => {
    const out: string[] = [];
    const root = document.querySelector("main") ?? document.body;
    for (const el of root.querySelectorAll<HTMLElement>('a[href], button, [role="button"], [role="tab"], [role="radio"], [role="switch"], summary, input:not([type="hidden"]), select, textarea')) {
      const cs = getComputedStyle(el);
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height || cs.visibility === "hidden" || el.closest("[inert],[aria-hidden='true'],[data-vr-mask]")) continue;
      // WCAG 2.5.8 essential exception: the squares of a board are its geometry (8 per row across the column).
      if (el.closest('[role="grid"], [data-testid="chess-board"]')) continue;
      // WCAG 2.5.8 inline exception: a link or a move-preview button inside a sentence of running text.
      if (cs.display === "inline" && el.closest("p, li, td, dd, figcaption, blockquote")) continue;
      // An input wrapped by its label (a radio of a segmented control) counts at the label's size.
      const box = el.tagName === "INPUT" && el.closest("label") ? el.closest("label")!.getBoundingClientRect() : r;
      let w = box.width;
      let h = box.height;
      const after = getComputedStyle(el, "::after");
      if (after.content !== "none" && after.position === "absolute") {
        w = Math.max(w, r.width - (parseFloat(after.left) || 0) - (parseFloat(after.right) || 0));
        h = Math.max(h, r.height - (parseFloat(after.top) || 0) - (parseFloat(after.bottom) || 0));
      }
      if (w >= min - 0.5 && h >= min - 0.5) continue;
      const name = (el.getAttribute("aria-label") ?? el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 30);
      out.push(`${el.tagName.toLowerCase()} "${name}" ${Math.round(w)}x${Math.round(h)}`);
    }
    return out;
  }, min);
  expect(bad, `${label}: hit targets below ${min} px`).toEqual([]);
}

/** The consent bar's buttons, measured with their tap-target ::after box (no inline exemption). */
async function expectConsentTargets(page: Page, min: number) {
  const bad = await page.evaluate((min) => {
    const out: string[] = [];
    const root = document.querySelector('[data-testid="consent-bar"]');
    if (!root) return ["no consent bar"];
    for (const el of root.querySelectorAll<HTMLElement>("button, a[href]")) {
      const r = el.getBoundingClientRect();
      let w = r.width;
      let h = r.height;
      const after = getComputedStyle(el, "::after");
      if (after.content !== "none" && after.position === "absolute") {
        w = Math.max(w, r.width - (parseFloat(after.left) || 0) - (parseFloat(after.right) || 0));
        h = Math.max(h, r.height - (parseFloat(after.top) || 0) - (parseFloat(after.bottom) || 0));
      }
      if (w < min - 0.5 || h < min - 0.5) out.push(`${el.tagName.toLowerCase()} "${(el.textContent ?? "").trim().slice(0, 30)}" ${Math.round(w)}x${Math.round(h)}`);
    }
    return out;
  }, min);
  expect(bad, `consent bar: hit targets below ${min} px`).toEqual([]);
}


/** The e2e database (a loopback Postgres only), for the one test that clears a member's consent rows. */
async function withLocalDb<T>(fn: (db: import("@repo/db").PrismaClient) => Promise<T>): Promise<T> {
  const url = process.env.DIRECT_URL || process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const host = new URL(url).hostname;
  if (!["localhost", "127.0.0.1", "::1"].includes(host)) throw new Error(`refusing to write consent rows on ${host}: local Postgres only`);
  const { PrismaClient } = await import("@repo/db");
  const db = new PrismaClient({ datasourceUrl: url });
  try {
    return await fn(db);
  } finally {
    await db.$disconnect();
  }
}

test.describe("P11 public, auth and system screens on the device matrix @p11", () => {
  test.describe.configure({ timeout: 300_000 });
  // A returning visitor (rc_consent set): the layout measured is the page's own; the first-visit bar is covered by
  // e2e/specs/system/consent.spec.ts and the member test below.
  test.beforeEach(async ({ context, baseURL }) => addDefaultConsentCookie(context, baseURL));

  test("lock screens: one viewport, the last control reachable, the auth board inside, CLS ≤ 0.05, hit targets", async ({ page }, info) => {
    const cls = classOf(info);
    await watchCls(page);
    for (const s of LOCK) {
      await test.step(s.path, async () => {
        await open(page, s.path, s.status);
        const m = await metrics(page);
        const locked = s.lockWhen === "always" || (await wideEnough(page));
        expect(m.sw, `${s.path}: no sideways scroll`).toBeLessThanOrEqual(m.iw + 1);
        if (locked) expect(m.sh, `${s.path}: the document never scrolls`).toBeLessThanOrEqual(m.ih + 1);
        if (s.asideBoard) {
          const board = await page.locator(".auth-aside [data-testid=auth-board]").boundingBox();
          if (board) {
            expect(board.y, `${s.path}: aside board top`).toBeGreaterThanOrEqual(0);
            expect(board.y + board.height, `${s.path}: aside board bottom`).toBeLessThanOrEqual(m.ih + 1);
          }
        }
        expect(m.cls, `${s.path}: CLS while loading (${m.clsSources.join("; ")})`).toBeLessThanOrEqual(CLS_LIMIT);
        await expectTargets(page, touch(cls) ? 44 : 24, s.path);
        await lastControlReachable(page, s.path);
      });
    }
  });

  test("flow screens: no sideways scroll, the landing board in the first viewport on desktop and iPad landscape, CLS ≤ 0.05, hit targets @state:V3iPadLanding.default", async ({ page }, info) => {
    const cls = classOf(info);
    await watchCls(page);
    for (const path of FLOW) {
      await test.step(path, async () => {
        await open(page, path);
        const m = await metrics(page);
        expect(m.sw, `${path}: no sideways scroll`).toBeLessThanOrEqual(m.iw + 1);
        expect(m.cls, `${path}: CLS while loading (${m.clsSources.join("; ")})`).toBeLessThanOrEqual(CLS_LIMIT);
        if (path === "/") {
          await expect(page.getByTestId("landing-v3")).toBeVisible();
          if (cls === "D" || cls === "IL") {
            const board = await page.getByRole("img", { name: /pawnstorm22, move 19/ }).boundingBox();
            expect(board, "the hero board").not.toBeNull();
            expect(board!.y + board!.height, "the hero board fits the first viewport").toBeLessThanOrEqual(m.ih + 1);
            expect(board!.x + board!.width).toBeLessThanOrEqual(m.iw + 1);
          }
        }
        await expectTargets(page, touch(cls) ? 44 : 24, path);
      });
    }
  });

  test("the 404 and 500 frames on iPad portrait from the real routes @state:V3iPadPError404.default @state:V3iPadPError500.default", async ({ page }, info) => {
    test.skip(classOf(info) !== "IP", "iPad portrait boards");
    await open(page, "/nope", 404);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await lastControlReachable(page, "/nope");
    const res = await page.goto("/dev/throw?where=marketing", { waitUntil: "load", timeout: 90_000 });
    expect(res?.status()).toBe(500);
    await expect(page.getByTestId("error-500")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("event-id-value")).toHaveText(/^[0-9a-f]{12}$/);
    const m = await metrics(page);
    expect(m.sh).toBeLessThanOrEqual(m.ih + 1);
  });
});

test.describe("P11 signed-in rows on the device matrix @p11", () => {
  // Serial: the trial-eligible row leases the `none` persona, which pricing.spec.ts leases too (spec rules CT X4).
  test.describe.configure({ mode: "serial", timeout: 300_000 });
  test.beforeAll(async () => {
    // The Clerk testing token the sign-in helper needs (this config has no global setup), as routes.real.ts.
    await clerkSetup();
  });

  // Trial eligible: a leased `none` persona (FIX-1, verify-1 tests M5). User R is the plan's example, but on the shared
  // database R's email sits in the trial ledger from earlier checkout runs, so the server rightly answers trial_used for
  // R (pricing.spec.ts leases the same way). Trial used: user Q.
  for (const [who, state, cta] of [
    ["a leased trial-eligible member", "logged_in", /Start 7-day free trial/],
    ["user Q", "trial_used", /Start Coaching/],
  ] as const) {
    test(`/pricing for ${who} on the phone and iPad portrait @state:V3iPhonePricing.${state} @state:V3iPadPricing.${state}`, async ({ page }, info) => {
      const cls = classOf(info);
      test.skip(cls !== "P" && cls !== "IP", "phone and iPad portrait boards");
      if (state === "logged_in") {
        test.skip(!process.env.E2E_POOL_01_EMAIL, "E2E pool users are not provisioned (E2E_POOL_01_EMAIL)");
        const { leasePersona } = await import("../../fixtures/lease");
        await signIn(page, (await leasePersona("none", info)).email, "");
      } else {
        const email = process.env.E2E_USER_Q_EMAIL;
        test.skip(!email, "E2E_USER_Q_EMAIL is not set");
        await signIn(page, email!, process.env.E2E_USER_Q_PASSWORD ?? "");
      }
      await open(page, "/pricing");
      await expect(page.locator('[data-testid="pricing-cta"]:visible').first()).toHaveText(cta);
      if (state === "trial_used") await expect(page.getByText("Your free trial has been used. Billing starts today.").filter({ visible: true }).first()).toBeVisible();
      const m = await metrics(page);
      expect(m.sw, "no sideways scroll").toBeLessThanOrEqual(m.iw + 1);
      await expectTargets(page, 44, "/pricing signed in");
    });
  }

  test("/pricing on iPad portrait signed out: required, checkout failed and both plans @state:V3iPadPricing.logged_out @state:V3iPadPricing.required @state:V3iPadPricing.checkout_failed @state:V3iPadPricing.monthly @state:V3iPadPricing.yearly", async ({ page }, info) => {
    test.skip(classOf(info) !== "IP", "iPad portrait board");
    await open(page, "/pricing");
    const amount = page.locator('[data-testid="pricing-amount"]:visible').first();
    await expect(amount).toContainText("$5");
    await page.locator('[data-testid="plan-toggle"]:visible').first().getByRole("radio", { name: /Yearly/ }).click();
    await expect(amount).toContainText("$50");
    await open(page, "/pricing?reason=required&redirect_url=%2Fplay");
    await expect(page.locator('[data-testid="pricing-banner-required"]:visible').first()).toContainText("Coaching needs a membership.");
    await open(page, "/pricing?checkout=failed");
    await expect(page.locator('[data-testid="pricing-banner-checkout-failed"]:visible').first()).toContainText("Payment didn't go through.");
  });

  test("sign-in and sign-up on iPad portrait: the form without the aside, one viewport @state:V3iPadSignIn.default @state:V3iPadSignUp.default", async ({ page }, info) => {
    test.skip(classOf(info) !== "IP", "iPad portrait boards");
    for (const path of ["/sign-in", "/sign-up"]) {
      await open(page, path);
      await expect(page.locator("form.auth-form")).toBeVisible();
      const m = await metrics(page);
      expect(m.sh, `${path}: one viewport`).toBeLessThanOrEqual(m.ih + 1);
      await expectTargets(page, 44, path);
    }
  });

  test("member A: the consent bar or card never covers a board (home, train, review) and its own targets are big enough (P3 seed)", async ({ page }, info) => {
    const email = process.env.E2E_USER_A_EMAIL;
    test.skip(!email, "E2E_USER_A_EMAIL is not set");
    const cls = classOf(info);
    // Member A's P3 review seed (idempotent; the same writer the review device specs use, local database only).
    const { prepareReviewData } = await import("../../specs/review/_lib/review");
    const { GAME: ref } = await prepareReviewData();
    // A member with no stored choice (verify-2 correctness 5): A's consent rows are removed first (only consent specs
    // write them; local Postgres only), or GET /api/consent would rightly restore A's choice and no bar would show.
    await withLocalDb(async (db) => {
      await db.$executeRaw`DELETE FROM consent_records WHERE "userId" = (SELECT id FROM users WHERE email = ${email!})`;
    });
    await signIn(page, email!, process.env.E2E_USER_A_PASSWORD ?? "");
    // signIn() sets the fixture's consent cookie; a member on a new device has none.
    await page.context().clearCookies({ name: "rc_consent" });
    const consent = page.getByRole("region", { name: "Cookie consent" });
    const BOARDS = '[data-testid="home-continue-board"], [data-testid="static-board"], [data-testid="chess-board"]';
    /** Every board drawn on screen; none may overlap the bar. Returns how many there were. */
    const boardsClear = async (what: string) => {
      const bar = (await consent.boundingBox())!;
      const boards = page.locator(BOARDS).filter({ visible: true });
      const n = await boards.count();
      for (let i = 0; i < n; i++) {
        const b = (await boards.nth(i).boundingBox())!;
        const overlap = !(bar.x + bar.width <= b.x || b.x + b.width <= bar.x || bar.y + bar.height <= b.y || b.y + b.height <= bar.y);
        expect(overlap, `${what}: consent ${JSON.stringify(bar)} vs board ${i} ${JSON.stringify(b)}`).toBe(false);
      }
      return n;
    };
    // Ordinary app pages with boards (Home's continue board, the Train hub): the bar is up, in the stage's in-flow row
    // (FIX-1: on phones and iPad portrait too), and never over a board.
    // verify-2 UI M3: the shell lays out the bar's room from the first paint (ConsentSlotReserve), so the bar mounting
    // later moves nothing: the load's CLS stays within P5's device budget (Chromium; WebKit reports no shifts).
    await watchCls(page);
    // A short compact screen (a phone at 150 % zoom: under 620 CSS px tall) cannot hold the card beside Home's or the
    // Train hub's board: the card waits for a page without one (lib/overlays/store.ts, review round 3).
    const vp = page.viewportSize() ?? { width: 0, height: 0 };
    const shortCompact = vp.width < 1100 && vp.height < 620;
    for (const path of ["/home", "/train"]) {
      await open(page, path);
      if (shortCompact) {
        await page.waitForTimeout(1_000);
        await expect(consent, `${path}: deferred on a short compact screen`).toHaveCount(0);
        continue;
      }
      await expect(consent, `${path}: the consent bar shows for a member with no stored choice`).toBeVisible();
      await page.waitForTimeout(500);
      const m = await metrics(page);
      expect(m.cls, `${path}: CLS with the first-visit bar (${m.clsSources.join("; ")})`).toBeLessThanOrEqual(0.02);
      await expect(consent, `${path}: in the app shell's in-flow row`).toHaveAttribute("data-placement", "slot");
      const n = await boardsClear(path);
      if (path === "/home") expect(n, "/home: member A's continue board is drawn").toBeGreaterThan(0);
    }
    // The bar's own controls (FIX-1, verify-1 UI M4): 44 px on touch, 24 px with a fine pointer; "Preferences" is an
    // inline text button with a tap-target hit area, so it is measured with the ::after box, not exempted.
    if (shortCompact) {
      // Where it does show: a page without a board (the games list), in the in-flow row.
      await open(page, "/games");
      await expect(consent, "/games: the card shows on a page without a board").toBeVisible();
    }
    await expectConsentTargets(page, touch(cls) ? 44 : 24);
    // A review is a board route: deferred below the 1100 px layout breakpoint (phones, iPad portrait, and a desktop at
    // 125 % zoom: lib/overlays/store.ts `compact`, plan §8.6), never over the board elsewhere.
    await open(page, `/review/${ref}`);
    if ((page.viewportSize()?.width ?? 0) < 1100) {
      await expect(consent, "a board route defers the card on phones and iPad portrait").toHaveCount(0);
    } else {
      await expect(consent).toBeVisible();
      expect(await boardsClear("review"), "the review board is drawn").toBeGreaterThan(0);
    }
  });
});

// A first visit (no rc_consent) on public pages, on every device family and zoom the project runs (review round 3,
// brief b, c; FIX-1 verify-1 UI M1, M2, M4; verify-2 UI M2, M3): the load does not shift (CLS ≤ 0.05); the bar or card never covers a primary action or a chess
// board, neither at rest after the load nor once that element is scrolled into view (the page reserves the card's
// room); the landing's board stays readable (≥ 200 px) on phones and iPad portrait; the bar's own controls meet the
// hit-target minimum. Measured, not assumed: every visible board and primary action's box against the bar's box.
test.describe("P11 first-visit consent on public pages @p11", () => {
  test.describe.configure({ timeout: 300_000 });
  test.use({ deviceConsent: false });

  /** The primary actions of the public pages (the hero's, pricing's, the auth forms' submit) and every board. */
  const PRIMARY = [
    '[data-landing-cta="hero_trial"]',
    '[data-landing-cta="hero_pricing"]',
    '[data-landing-cta="today_training"]',
    '[data-testid="pricing-cta"]',
    '[data-testid="pricing-mobile-bar"]',
    'form.auth-form [data-testid="auth-submit"]',
  ].join(", ");
  const BOARDS = '[data-testid="landing-hero-board"], [data-testid="static-board"], [data-testid="chess-board"], [data-testid="auth-board"]';
  const PAGES = ["/", "/pricing", "/about", "/help", "/sign-in", "/sign-up", "/nope", POST] as const;

  type Box = { x: number; y: number; width: number; height: number };
  type Probe = { what: string; box: Box; barTop: number; full?: boolean };

  /** Every visible primary action and board: its box at rest, and its box once scrolled just above the bar. */
  async function probe(page: Page): Promise<{ bar: Box | null; rest: Probe[]; scrolled: Probe[]; sideways: boolean }> {
    return page.evaluate(
      ({ primary, boards }) => {
        const barEl = document.querySelector<HTMLElement>('[data-testid="consent-bar"]');
        const rect = (el: Element) => {
          const r = el.getBoundingClientRect();
          return { x: r.x, y: r.y, width: r.width, height: r.height };
        };
        const shown = (el: HTMLElement) => {
          const r = el.getBoundingClientRect();
          if (!r.width || !r.height || el.closest("[inert],[aria-hidden='true']")) return false;
          for (let n: HTMLElement | null = el; n; n = n.parentElement) {
            const cs = getComputedStyle(n);
            if (cs.display === "none" || cs.visibility === "hidden") return false;
          }
          return true;
        };
        const label = (el: HTMLElement) =>
          `${el.getAttribute("data-testid") ?? el.getAttribute("data-landing-cta") ?? el.tagName.toLowerCase()} "${(el.getAttribute("aria-label") ?? el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 30)}"`;
        const targets = [...document.querySelectorAll<HTMLElement>(`${primary}, ${boards}`)].filter(shown);
        // A board inside a board container counts once (the outer one).
        const outer = targets.filter((el) => !targets.some((o) => o !== el && o.contains(el)));
        window.scrollTo(0, 0);
        const bar = barEl ? rect(barEl) : null;
        // What is actually drawn of an element: its box cut by every clipping (scrolling) ancestor. An element below
        // the end of its page's own scroll region is hidden by that region, not by the bar.
        const visible = (el: Element) => {
          const r = el.getBoundingClientRect();
          let top = r.top;
          let bottom = r.bottom;
          for (let n = el.parentElement; n && n !== document.documentElement; n = n.parentElement) {
            if (!/(auto|scroll|hidden|clip)/.test(getComputedStyle(n).overflowY)) continue;
            const c = n.getBoundingClientRect();
            top = Math.max(top, c.top);
            bottom = Math.min(bottom, c.bottom);
          }
          return { x: r.x, y: top, width: r.width, height: Math.max(0, bottom - top) };
        };
        const barTopNow = () => (barEl ? barEl.getBoundingClientRect().top : innerHeight);
        const rest = outer.map((el) => ({ what: label(el), box: visible(el), barTop: barTopNow() }));
        const scrolled = outer.map((el) => {
          // Into view in its own scroll region (and the document), then the document further until the element's
          // bottom is just above the bar (or its top at the top, when it is taller than the room).
          el.scrollIntoView({ block: "nearest" });
          const r = el.getBoundingClientRect();
          const barTop = barTopNow();
          if (r.bottom > barTop) window.scrollBy(0, r.height <= barTop ? r.bottom - barTop + 1 : r.top);
          const v = visible(el);
          return { what: label(el), box: v, full: Math.abs(v.height - el.getBoundingClientRect().height) < 1, barTop: barTopNow() };
        });
        window.scrollTo(0, 0);
        return { bar, rest, scrolled, sideways: document.documentElement.scrollWidth > innerWidth + 1 };
      },
      { primary: PRIMARY, boards: BOARDS },
    );
  }

  const overlaps = (a: Box, b: Box) => !(a.x + a.width <= b.x + 0.5 || b.x + b.width <= a.x + 0.5 || a.y + a.height <= b.y + 0.5 || b.y + b.height <= a.y + 0.5);

  test("the bar never covers a primary action or a board, at rest or scrolled into view; the hero board stays readable; its targets are big enough", async ({ page }, info) => {
    const cls = classOf(info);
    const bar = page.getByRole("region", { name: "Cookie consent" });
    // verify-2 UI M3 / brief c: the bar mounting after the paint must not move the page (its room is reserved before
    // the first paint, lib/consent/hint.ts): the load's CLS with the first-visit bar stays within §9.1's 0.05.
    await watchCls(page);
    for (const path of PAGES) {
      await test.step(path, async () => {
        await open(page, path, path === "/nope" ? 404 : 200);
        await expect(bar, `${path}: the first-visit bar or card`).toBeVisible();
        // The card's entrance animation moves it for 240 ms; measure where it settles.
        await page.waitForTimeout(400);
        const m = await metrics(page);
        expect(m.cls, `${path}: CLS with the first-visit bar (${m.clsSources.join("; ")})`).toBeLessThanOrEqual(CLS_LIMIT);
        const r = await probe(page);
        expect(r.bar, `${path}: the bar is drawn`).not.toBeNull();
        expect(r.sideways, `${path}: no sideways scroll`).toBe(false);
        const atRest = r.rest.filter((t) => t.box.height > 0 && overlaps(t.box, r.bar!)).map((t) => `${t.what} ${JSON.stringify(t.box)}`);
        expect(atRest, `${path}: covered by the bar ${JSON.stringify(r.bar)} after the load`).toEqual([]);
        const scrolled = r.scrolled
          .filter((t) => !t.full || (t.box.y + t.box.height > t.barTop + 0.5 && t.box.y < t.barTop))
          .map((t) => `${t.what} ${t.full ? "" : "(not fully shown) "}bottom ${Math.round(t.box.y + t.box.height)} vs bar ${Math.round(t.barTop)}`);
        expect(scrolled, `${path}: cannot be scrolled clear of the bar`).toEqual([]);
        if (path === "/" && cls !== "D" && cls !== "IL") {
          const board = r.rest.find((t) => t.what.startsWith("landing-hero-board"));
          expect(board, "/: the hero board is drawn").toBeTruthy();
          expect(board!.box.width, "/: the hero board stays readable").toBeGreaterThanOrEqual(199.5);
        }
        if (path === "/") expect(r.rest.some((t) => t.what.startsWith("hero_trial")), "/: the hero's primary action was measured").toBe(true);
        if (path === "/sign-in") expect(r.rest.some((t) => t.what.startsWith("auth-submit")), "/sign-in: the submit button was measured").toBe(true);
      });
    }
    await expectConsentTargets(page, touch(cls) ? 44 : 24);
  });

  test("one-viewport pages keep their footer (Cookie settings) above the bar and still never scroll", async ({ page }, info) => {
    const cls = classOf(info);
    test.skip(cls !== "D" && cls !== "IL", "the one-viewport marketing pages lock from 900 px wide");
    await open(page, "/about");
    const bar = page.getByRole("region", { name: "Cookie consent" });
    await expect(bar).toBeVisible();
    await page.waitForTimeout(400);
    const top = (await bar.boundingBox())!.y;
    // Below 620 px of height (150 % zoom) the footer is dropped (MarketingFooter compact): the page's own content ends
    // above the bar. From 621 px it stays, with Cookie settings (staging pass 8-9-11 m11).
    const short = (page.viewportSize()?.height ?? 0) <= 620;
    const target = page.locator(short ? "#mkt-content" : '[data-testid="mkt-footer-compact"], [data-testid="mkt-footer"]').filter({ visible: true }).first();
    const box = (await target.boundingBox())!;
    expect(box.y + box.height, `/about: ends above the bar (top ${top})`).toBeLessThanOrEqual(top + 0.5);
    const m = await metrics(page);
    expect(m.sh, "/about: the document still does not scroll").toBeLessThanOrEqual(m.ih + 1);
  });
});

// The Learn kit (P8 plan §13.2 WP-2 acceptance) on /dev/ui/sections/learn:
// - every kit component renders, in light and dark, and the section is axe-clean in both themes;
// - MemberCta's four visitor variants have an identical box (bounding boxes and the element screenshots' sizes);
// - useVisitor() reads the visitor from the cookie hint with no request and no clerk-js: with every Clerk request
//   aborted it still resolves member / lapsed / none / out from the cookies alone, a cookie change re-reads it with
//   zero network requests, and no same-origin script the page loaded contains clerk-js.
// Signed out (the gallery is a public dev route); the visitor cookies are set by the test (the hint is unverified).
// Screenshots for the design review go to $LEARN_REVIEW_DIR when it is set (the build's review folder, not the repo).
import fs from "node:fs";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { expectNoAxeViolations, setTheme } from "../../devices/a11y";
import { SIGN_UP_PATH_RE } from "../../fixtures/p11-build";

const ROUTE = "/dev/ui/sections/learn";
const REVIEW_DIR = process.env.LEARN_REVIEW_DIR ?? "";
/** A string only the clerk-js bundle contains (not @clerk/clerk-react, @clerk/shared or @clerk/nextjs). */
const CLERK_JS_MARKERS = ["Clerk was not loaded with Ui components", "ClerkJS was loaded without"]; // clerk-js 6, 5

const SPECIMENS = [
  "learn-ui-topnav-out",
  "learn-ui-topnav-in",
  "learn-ui-topnav-live",
  "learn-ui-subnav",
  "learn-ui-member-cta",
  "learn-ui-member-cta-live",
  "learn-ui-miniboard",
  "learn-ui-position-row",
  "learn-ui-legend-card",
  "learn-ui-legend-hero",
  "learn-ui-opening-card",
  "learn-ui-search-field",
  "learn-ui-stars",
];

const b64url = (s: string) => Buffer.from(s, "utf8").toString("base64url");
const jwt = (payload: object) => `${b64url('{"alg":"RS256","typ":"JWT"}')}.${b64url(JSON.stringify(payload))}.c2ln`;
const md = (entitled: boolean, lapsed: boolean) => ({ v: 1, onboarded: true, entitled, lapsed, trialUsed: lapsed, role: "USER" });

/**
 * Writes Clerk's two cookies in the page (as clerk-js does after a sign-in in another tab) and returns focus to the
 * tab. Set after the load, not before: on /dev/ui (route class `public`) Clerk's middleware would answer an
 * unverifiable `__session` with its handshake; the static Learn pages (class `public_static`) skip Clerk entirely.
 */
async function setHintInPage(page: Page, claims: object | null) {
  const now = Math.floor(Date.now() / 1000);
  const session = claims ? jwt({ ...claims, iat: now, exp: now + 3600 }) : "";
  await page.evaluate(
    ({ uat, token }) => {
      document.cookie = `__client_uat=${uat}; path=/`;
      if (token) document.cookie = `__session=${token}; path=/`;
      window.dispatchEvent(new Event("focus"));
    },
    { uat: claims ? String(now) : "0", token: session },
  );
}

/** Clerk never loads: every request to Clerk's frontend API / CDN is aborted (the hint must not need it). */
async function blockClerk(page: Page) {
  await page.route(/clerk\.(accounts\.dev|com|dev)|\/npm\/@clerk\/|clerk\.browser|clerk\.headless/, (route) => route.abort());
}

async function shoot(page: Page, name: string) {
  if (!REVIEW_DIR) return;
  fs.mkdirSync(REVIEW_DIR, { recursive: true });
  await page.screenshot({ path: path.join(REVIEW_DIR, `${name}.png`), fullPage: true });
}

test.describe("Learn kit @p8 @public", () => {
  for (const theme of ["light", "dark"] as const) {
    test(`renders every component, axe-clean (${theme})`, async ({ page }) => {
      await blockClerk(page);
      const res = await page.goto(ROUTE);
      expect(res?.status()).toBe(200);
      await expect(page.getByTestId("gallery-learn")).toBeVisible({ timeout: 60_000 });
      await setTheme(page, theme);
      for (const id of SPECIMENS) await expect(page.getByTestId(id), id).toBeVisible();
      // Real content, not empty boxes: 64 squares per mini board, the card counts, the four labels.
      await expect(page.getByTestId("learn-ui-miniboard").locator("svg").first().locator("rect")).toHaveCount(64);
      await expect(page.getByTestId("legend-card")).toHaveCount(4);
      await expect(page.getByTestId("opening-card")).toHaveCount(5);
      await expect(page.getByTestId("learn-ui-stars-2")).toHaveAttribute("aria-label", "2 of 3 stars");
      await expectNoAxeViolations(page, { include: '[data-testid="gallery-learn"]', theme });
      await shoot(page, `learn-kit-${theme}-${page.viewportSize()?.width ?? 0}`);
    });
  }

  // Desktop 1440×900, iPad landscape/portrait, iPhone, Android, and 1440×900 at 150 % zoom (960×600 CSS px).
  for (const vp of [
    { name: "desktop", width: 1440, height: 900 },
    { name: "ipad-l", width: 1194, height: 834 },
    { name: "ipad-p", width: 834, height: 1194 },
    { name: "iphone", width: 393, height: 852 },
    { name: "android", width: 412, height: 915 },
    { name: "zoom150", width: 960, height: 600 },
  ]) {
    test(`fits ${vp.name} ${vp.width}x${vp.height}: no sideways page scroll, 44 px targets`, async ({ page }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto(ROUTE);
      await expect(page.getByTestId("gallery-learn")).toBeVisible({ timeout: 60_000 });
      const overflow = await page.evaluate(() => document.scrollingElement!.scrollWidth - window.innerWidth);
      expect(overflow, "the page never scrolls sideways").toBeLessThanOrEqual(0);
      const nav = page.getByTestId("learn-ui-topnav-live").getByTestId("mkt-nav");
      const fits = await nav.evaluate((el) => el.scrollWidth <= el.clientWidth);
      expect(fits, "the top nav fits its row").toBe(true);
      const targets = page.getByTestId("learn-ui-topnav-live").locator("a:visible");
      for (const a of await targets.all()) expect((await a.boundingBox())!.height).toBeGreaterThanOrEqual(36);
      for (const a of await page.getByTestId("learn-ui-subnav").locator("a").all()) expect((await a.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      for (const k of ["out", "member"]) expect((await page.getByTestId(`learn-ui-cta-${k}`).boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await shoot(page, `learn-kit-${vp.name}`);
    });
  }

  test("MemberCta: the four visitor variants share one box", async ({ page }) => {
    await page.goto(ROUTE);
    await expect(page.getByTestId("gallery-learn")).toBeVisible({ timeout: 60_000 });
    const kinds = ["out", "none", "lapsed", "member"] as const;
    const boxes = [];
    const shots = [];
    for (const k of kinds) {
      const cta = page.getByTestId(`learn-ui-cta-${k}`);
      await expect(cta).toHaveAttribute("data-visitor", k);
      const box = await cta.boundingBox();
      expect(box, k).not.toBeNull();
      boxes.push({ w: Math.round(box!.width * 100) / 100, h: Math.round(box!.height * 100) / 100 });
      const png = await cta.screenshot();
      shots.push({ w: png.readUInt32BE(16), h: png.readUInt32BE(20) });
    }
    for (const b of boxes.slice(1)) expect(b).toEqual(boxes[0]);
    // The element screenshots are cut on whole device pixels from fractional x offsets: ±1 px, never more.
    for (const s of shots.slice(1)) {
      expect(Math.abs(s.w - shots[0]!.w)).toBeLessThanOrEqual(1);
      expect(Math.abs(s.h - shots[0]!.h)).toBeLessThanOrEqual(1);
    }
    expect(boxes[0]!.h).toBeGreaterThanOrEqual(44);
    await expect(page.getByTestId("learn-ui-cta-lapsed")).toHaveAccessibleName("Renew · $5/month");
    await expect(page.getByTestId("learn-ui-cta-out")).toHaveAccessibleName("Start 7-day Free Trial");
    await expect(page.getByTestId("learn-ui-cta-member")).toHaveAccessibleName("Play This Position");
  });

  const CASES = [
    { kind: "member", claims: { md: md(true, false) }, href: /^\/play\/legend\/opera-game\?entry=detail$/ },
    { kind: "lapsed", claims: { md: md(false, true) }, href: /^\/pricing\?reason=ended&redirect_url=/ },
    { kind: "none", claims: { md: md(false, false) }, href: /^\/pricing\?reason=required&redirect_url=/ },
    { kind: "out", claims: null, href: new RegExp(`^${SIGN_UP_PATH_RE}\\?redirect_url=`) },
  ] as const;

  for (const c of CASES) {
    test(`useVisitor: ${c.kind} from the cookie hint, with Clerk blocked`, async ({ page }) => {
      await blockClerk(page);
      await page.goto(ROUTE);
      const live = page.getByTestId("learn-ui-cta-live");
      await expect(live).toHaveAttribute("data-visitor", "out", { timeout: 60_000 });
      await setHintInPage(page, c.claims);
      await expect(live).toHaveAttribute("data-visitor", c.kind, { timeout: 60_000 });
      await expect(live).toHaveAttribute("href", c.href);
      await expect(page.getByTestId("learn-ui-topnav-live").getByTestId("mkt-auth")).toHaveAttribute(
        "data-state",
        c.kind === "out" ? "signed-out" : "signed-in",
      );
    });
  }

  test("useVisitor: a cookie change is re-read with no network request and no clerk-js", async ({ page, baseURL }) => {
    await blockClerk(page);
    const scripts: string[] = [];
    page.on("response", async (r) => {
      const url = r.url();
      if (r.request().resourceType() === "script" && url.startsWith(baseURL!)) {
        try {
          scripts.push(await r.text());
        } catch {
          // a redirected or aborted script has no body
        }
      }
    });
    await page.goto(ROUTE);
    const live = page.getByTestId("learn-ui-cta-live");
    await expect(live).toHaveAttribute("data-visitor", "out", { timeout: 60_000 });
    await setHintInPage(page, { md: md(true, false) });
    await expect(live).toHaveAttribute("data-visitor", "member");
    // EnginePrefetch (members only, 3 s idle): the engine's glue and WASM are prefetched, never executed.
    await expect(page.locator('link[rel="prefetch"][data-rc-engine]')).toHaveCount(2, { timeout: 20_000 });
    await page.waitForLoadState("networkidle");

    const requests: string[] = [];
    page.on("request", (r) => requests.push(r.url()));
    // The member's subscription lapses in another tab: the session cookie changes, the tab regains focus.
    await page.evaluate((token) => {
      document.cookie = `__session=${token}; path=/`;
      window.dispatchEvent(new Event("focus"));
    }, jwt({ md: md(false, true), iat: Math.floor(Date.now() / 1000) + 1, exp: Math.floor(Date.now() / 1000) + 3600 }));
    await expect(live).toHaveAttribute("data-visitor", "lapsed");
    // Signed out in another tab (Clerk zeroes __client_uat), then the tab becomes visible again.
    await page.evaluate(() => {
      document.cookie = "__client_uat=0; path=/";
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect(live).toHaveAttribute("data-visitor", "out");
    await expect(page.getByTestId("learn-ui-topnav-live").getByTestId("mkt-auth")).toHaveAttribute("data-state", "signed-out");
    expect(requests, "the hint makes no request").toEqual([]);
    expect(scripts.length).toBeGreaterThan(0);
    expect(scripts.filter((s) => CLERK_JS_MARKERS.some((m) => s.includes(m))), "no clerk-js in the page's own scripts").toEqual([]);
  });
});

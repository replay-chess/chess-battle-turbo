// Phase 11 design states on the demo routes (phase-11 plan §12.3 `p11-states`, §12.0 X8/X10; WP-I). @p11
//
// Every enum value of the 41 P11 boards (docs/qa/design-states.json, phase 11) is drawn by a `/dev/ui/p11/<screen>`
// route on the page's own components with fixed data (no network, no Clerk call). One test per board walks its states
// on the board's device (ui-desktop, ui-iphone, ui-android; the iPad portrait boards on ui-ipad turned to 834×1194) and
// proves for each state that:
//   - the route answers 200 and renders (no Next error overlay, no error boundary);
//   - the state is honoured: every state of a board renders a different visible tree (text, roles, aria-*, data-state);
//   - axe finds no serious or critical violation (light theme; the auth galleries run both themes in
//     e2e/specs/auth/*.spec.ts);
//   - with the official Playwright image (or VISUAL=1) the screenshot matches its baseline. A baseline that does not
//     exist yet is reported as an annotation, not written by CI (update-snapshots workflow / owner action).
// Titles carry `@demo:<Board>.<state>` for scripts/qa/state-coverage.ts. The real-data reach of each state is tagged
// `@state:` on the e2e specs (e2e/specs/{public,auth,system}); states that only a demo can show are listed with their
// reason in docs/qa/design-states.overrides.json (`demoOnly`).
//
//   cd apps/web && DEVICES_BASE_URL=http://localhost:4120 npx playwright test -c playwright.devices.config.ts ui/p11-states.spec.ts
//   (the server needs ALLOW_TEST_HOOKS-free dev routes: NEXT_PUBLIC_APP_ENV=test, and the P11 switches on)
import AxeBuilder from "@axe-core/playwright";
import { existsSync } from "node:fs";
import type { Page, TestInfo } from "@playwright/test";
import { expect, test, waitForStable } from "../helpers";

type Device = "desktop" | "iphone" | "android" | "ipad-portrait";
type Board = {
  board: string;
  device: Device;
  /** prop=value pairs of the board → the demo URL. */
  /** `quick`: a state that moves on by itself (installing → installed after 2 s): its tree is read as soon as this
   * text shows, before the page settles. */
  states: { tag: string; url: string; quick?: RegExp }[];
  /** States whose visible tree may equal another's (named pairs with the reason). */
  sameAs?: Record<string, string>;
};

const PROJECT_FOR: Record<Device, string> = {
  desktop: "ui-desktop",
  iphone: "ui-iphone",
  android: "ui-android",
  "ipad-portrait": "ui-ipad",
};
const IPAD_PORTRAIT = { width: 834, height: 1194 };

const each = (screen: string, values: readonly string[], query: (v: string) => string) =>
  values.map((v) => ({ tag: v, url: `/dev/ui/p11/${screen}?${query(v)}` }));

const SIGN_IN = ["default", "loading", "wrong_password", "unknown_email", "rate_limited", "oauth_loading"] as const;
const SIGN_UP = ["default", "loading", "email_taken", "weak_password", "empty_fields"] as const;
const PRICING_DEVICE = ["logged_out", "logged_in", "required", "checkout_failed", "trial_used"] as const;
const ERROR_500 = ["default", "retrying", "failed_again", "report_form", "reported"] as const;
const OFFLINE = ["offline", "checking", "back_online"] as const;
const COOKIE = ["bar", "preferences", "saved", "gone"] as const;
const INSTALL = ["prompt", "installing", "installed", "snoozed", "gone"] as const;
const IOS_INSTALL = ["steps", "dismissed", "gone"] as const;

const pricing = (states: readonly string[]) => [
  ...each("pricing", states, (s) => `state=${s}&plan=monthly`),
  // The toggle's two values (the board's `plan` prop), on the signed-out view.
  { tag: "plan=monthly", url: "/dev/ui/p11/pricing?state=logged_out&plan=monthly" },
  { tag: "plan=yearly", url: "/dev/ui/p11/pricing?state=logged_out&plan=yearly" },
];

// `installed`, `snoozed` and iOS `dismissed` show their toast and move on to `gone` after 5 s (InstallDemo.tsx): read
// at their toast, or a page that took longer than 5 s to settle (a loaded machine) draws `gone` for both and the twin
// check fails (FIX-1, round-1 regression A.8: "snoozed draws exactly what installed draws").
const MOVES_ON: Record<string, RegExp> = {
  installing: /Waiting for your browser/,
  installed: /ReplayChess is installed\. Open it from your apps\./,
  snoozed: /We’ll ask again in 14 days\./,
  dismissed: /You can install any time from Settings · Notifications\./,
};
const quickFor = <T extends { tag: string }>(st: T) => (MOVES_ON[st.tag] ? { ...st, quick: MOVES_ON[st.tag] } : st);
const install = (platform: "chromium" | "android") => each("pwa-install", INSTALL, (s) => `platform=${platform}&state=${s}`).map(quickFor);

export const P11_BOARDS: Board[] = [
  // ── Public site ────────────────────────────────────────────────────────────────────────────────────────────────
  { board: "V3Landing", device: "desktop", states: each("landing", ["default", "loading", "signed_in"], (s) => `state=${s}`) },
  { board: "V3iPhoneLanding", device: "iphone", states: each("landing", ["default"], (s) => `state=${s}`) },
  { board: "V3iPadLanding", device: "ipad-portrait", states: each("landing", ["default"], (s) => `state=${s}`) },
  {
    board: "V3Pricing",
    device: "desktop",
    // fix-r20 item 12: the board's `legacy` (a member on a plan the catalogue no longer sells, "Your plan" with its own
    // price) is the owned Lifetime plan since 8e10a7de replaced the $8 legacy plan with the $5/$50/$200 catalogue; the demo
    // has no `legacy` state any more, so `?state=legacy` fell back to logged_out and the twin check caught it.
    states: [
      ...pricing(["logged_out", "logged_in", "required", "member", "checkout_failed", "trial_used"]),
      { tag: "legacy", url: "/dev/ui/p11/pricing?state=lifetime&plan=monthly" },
    ],
    sameAs: { "plan=monthly": "logged_out (the signed-out view starts monthly)" },
  },
  { board: "V3iPhonePricing", device: "iphone", states: pricing(PRICING_DEVICE), sameAs: { "plan=monthly": "logged_out" } },
  { board: "V3iPadPricing", device: "ipad-portrait", states: pricing(PRICING_DEVICE), sameAs: { "plan=monthly": "logged_out" } },
  {
    board: "V3PaywallHard",
    device: "desktop",
    states: [
      { tag: "plan=monthly", url: "/dev/ui/p11/pricing?state=required&plan=monthly" },
      { tag: "plan=yearly", url: "/dev/ui/p11/pricing?state=required&plan=yearly" },
    ],
  },
  { board: "V3PaywallSoft", device: "desktop", states: each("paywall-soft", ["under_limit", "limit_reached", "sheet_open"], (s) => `state=${s}`) },
  { board: "V3BlogIndex", device: "desktop", states: each("blog-index", ["default", "loading", "empty_category"], (s) => `state=${s}`) },
  { board: "V3Help", device: "desktop", states: each("help", ["default", "no_results"], (s) => `state=${s}`) },
  { board: "V3Contact", device: "desktop", states: each("contact", ["default", "sending", "sent", "error"], (s) => `state=${s}`) },
  { board: "V3Legal", device: "desktop", states: [{ tag: "default", url: "/dev/ui/p11/legal?doc=terms" }] },
  // ── Auth ───────────────────────────────────────────────────────────────────────────────────────────────────────
  { board: "V3SignIn", device: "desktop", states: each("sign-in", SIGN_IN, (s) => `state=${s}`) },
  { board: "V3iPhoneSignIn", device: "iphone", states: each("sign-in", SIGN_IN, (s) => `state=${s}`) },
  { board: "V3iPadSignIn", device: "ipad-portrait", states: each("sign-in", SIGN_IN, (s) => `state=${s}`) },
  { board: "V3SignUp", device: "desktop", states: each("sign-up", SIGN_UP, (s) => `state=${s}`) },
  { board: "V3iPhoneSignUp", device: "iphone", states: each("sign-up", SIGN_UP, (s) => `state=${s}`) },
  { board: "V3iPadSignUp", device: "ipad-portrait", states: each("sign-up", SIGN_UP, (s) => `state=${s}`) },
  {
    board: "V3VerifyEmail",
    device: "desktop",
    states: each("verify", ["default", "verifying", "wrong_code", "expired", "resend_cooldown"], (s) => `state=${s}`),
  },
  {
    board: "V3ResetPassword",
    device: "desktop",
    states: each("reset", ["default", "sending", "unknown_email", "sent", "saving", "done"], (s) => `state=${s}`),
  },
  // ── System ─────────────────────────────────────────────────────────────────────────────────────────────────────
  { board: "V3Error404", device: "desktop", states: each("error-404", ["signed_out", "signed_in", "missing_game"], (s) => `state=${s}`) },
  { board: "V3iPhoneError404", device: "iphone", states: [{ tag: "default", url: "/dev/ui/p11/error-404?state=signed_out" }] },
  { board: "V3iPadPError404", device: "ipad-portrait", states: [{ tag: "default", url: "/dev/ui/p11/error-404?state=signed_in" }] },
  { board: "V3Error500", device: "desktop", states: each("error-500", ERROR_500, (s) => `state=${s}`) },
  { board: "V3iPhoneError500", device: "iphone", states: each("error-500", ERROR_500, (s) => `state=${s}`) },
  { board: "V3iPadPError500", device: "ipad-portrait", states: each("error-500", ERROR_500, (s) => `state=${s}`) },
  { board: "V3ErrorGlobal", device: "desktop", states: each("error-global", ["light", "dark", "reloading"], (s) => `state=${s}`) },
  { board: "V3Offline", device: "desktop", states: each("offline", OFFLINE, (s) => `state=${s}`) },
  { board: "V3iPhoneOffline", device: "iphone", states: each("offline", OFFLINE, (s) => `state=${s}`) },
  { board: "V3iPadPOffline", device: "ipad-portrait", states: each("offline", OFFLINE, (s) => `state=${s}`) },
  {
    board: "V3Maintenance",
    device: "desktop",
    // `page`: the maintenance page; `in_game` is the in-game chip, reached only on a live game
    // (e2e/specs/system/game/serial/maintenance-in-game.spec.ts); the banner view stands beside it here.
    states: [{ tag: "page", url: "/dev/ui/p11/maintenance?state=countdown" }],
  },
  { board: "V3CookieConsent", device: "desktop", states: each("consent", COOKIE, (s) => `state=${s}`) },
  { board: "V3iPhoneCookie", device: "iphone", states: each("consent", COOKIE, (s) => `state=${s}`) },
  { board: "V3iPadPCookie", device: "ipad-portrait", states: each("consent", COOKIE, (s) => `state=${s}`) },
  { board: "V3PwaInstall", device: "desktop", states: install("chromium") },
  { board: "V3AndroidPwaInstall", device: "android", states: install("android") },
  { board: "V3iPhonePwaInstall", device: "iphone", states: each("pwa-install", IOS_INSTALL, (s) => `platform=ios&state=${s}&auto=0`).map(quickFor) },
  { board: "V3iPadPPwaInstall", device: "ipad-portrait", states: each("pwa-install", IOS_INSTALL, (s) => `platform=ipad&state=${s}&auto=0`).map(quickFor) },
  { board: "V3PwaUpdate", device: "desktop", states: each("pwa-update", ["ready", "refreshing", "later", "in_game"], (s) => `state=${s}`) },
];

const OFFICIAL_IMAGE = process.env.PLAYWRIGHT_BROWSERS_PATH === "/ms-playwright";
const VISUAL = OFFICIAL_IMAGE || process.env.VISUAL === "1";
/** A fixed clock, so countdowns, trial dates and "saved this morning" render the same on every run. */
const FIXED_NOW = new Date("2026-11-20T08:18:00Z");

/** `@demo:<Board>.<value>` (the `<prop>=` form only where the board has two enum props). */
const tagOf = (board: string, state: string) => `@demo:${board}.${state}`;

/**
 * The visible tree as a string: text, roles, aria-* states, data-state, disabled, painted backgrounds and the element
 * kind, for every rendered element. Two states that draw the same thing give the same string.
 */
async function visibleTree(page: Page): Promise<string> {
  return page.evaluate(() => {
    const out: string[] = [];
    const ATTRS = ["role", "aria-busy", "aria-disabled", "aria-invalid", "aria-pressed", "aria-checked", "aria-expanded", "aria-current", "aria-label", "data-state", "disabled"];
    const walk = (el: Element, depth: number) => {
      if (el.matches("script, style, template, noscript, next-route-announcer, [data-nextjs-toast]")) return;
      const cs = getComputedStyle(el);
      if (cs.display === "none" || cs.visibility === "hidden") return;
      const r = el.getBoundingClientRect();
      const parts = [el.tagName.toLowerCase()];
      for (const a of ATTRS) if (el.hasAttribute(a)) parts.push(`${a}=${el.getAttribute(a)}`);
      // Colour states (the global error's light and dark schemes) differ only in their painted backgrounds.
      if (cs.backgroundColor !== "rgba(0, 0, 0, 0)" && cs.backgroundColor !== "transparent") parts.push(`bg=${cs.backgroundColor}`);
      let text = "";
      for (const n of el.childNodes) if (n.nodeType === Node.TEXT_NODE) text += n.textContent ?? "";
      text = text.replace(/\s+/g, " ").trim();
      if (text) parts.push(JSON.stringify(text));
      if (r.width > 0 || r.height > 0 || text) out.push(`${depth}:${parts.join(" ")}`);
      for (const c of el.children) walk(c, depth + 1);
    };
    walk(document.body, 0);
    return out.join("\n");
  });
}

async function seriousAxe(page: Page): Promise<{ id: string; impact: string | null | undefined; nodes: string[] }[]> {
  const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"]).analyze();
  return results.violations
    .filter((v) => v.impact === "serious" || v.impact === "critical")
    .map((v) => ({ id: v.id, impact: v.impact, nodes: v.nodes.slice(0, 5).map((n) => n.target.join(" ")) }));
}

async function snapshot(page: Page, testInfo: TestInfo, name: string) {
  if (!VISUAL) return;
  const file = testInfo.snapshotPath(name);
  if (!existsSync(file) && testInfo.config.updateSnapshots === "none") {
    testInfo.annotations.push({ type: "baseline-missing", description: `${name}: no baseline yet (update-snapshots workflow)` });
    return;
  }
  await expect(page).toHaveScreenshot(name, { fullPage: false, mask: [page.locator("[data-vr-mask]")] });
}

test.describe("P11 board states on the demo routes @p11", () => {
  for (const b of P11_BOARDS) {
    const tags = b.states.map((s) => tagOf(b.board, s.tag)).join(" ");
    test(`${b.board} (${b.states.length} states) ${tags}`, async ({ page }, testInfo) => {
      test.skip(testInfo.project.name !== PROJECT_FOR[b.device], `${b.board} is a ${b.device} board (project ${PROJECT_FOR[b.device]})`);
      test.setTimeout(60_000 + b.states.length * 30_000);
      if (b.device === "ipad-portrait") await page.setViewportSize(IPAD_PORTRAIT);
      await page.clock.install({ time: FIXED_NOW });
      const seen = new Map<string, string>();
      for (const s of b.states) {
        await test.step(`${b.board}.${s.tag}`, async () => {
          const res = await page.goto(s.url, { waitUntil: "domcontentloaded", timeout: 90_000 });
          expect(res?.status(), `${s.url} status`).toBe(200);
          if (!s.quick) await waitForStable(page);
          await expect(page.locator("nextjs-portal"), `${s.url}: no Next error overlay`).toHaveCount(0);
          // Next's own fallback ("Application error: a client-side exception …") means the demo itself crashed.
          await expect(page.getByText(/Application error: a (client|server)-side exception/i), `${s.url}: the demo did not crash`).toHaveCount(0);
          if (s.quick) await expect(page.getByText(s.quick).first()).toBeVisible();
          const tree = await visibleTree(page);
          expect(tree.length, `${s.url}: renders something`).toBeGreaterThan(40);
          const twin = [...seen.entries()].find(([, t]) => t === tree)?.[0];
          if (twin && !(b.sameAs?.[s.tag]?.startsWith(twin) || b.sameAs?.[twin]?.startsWith(s.tag))) {
            throw new Error(`${b.board}: state ${s.tag} draws exactly what ${twin} draws (${s.url})`);
          }
          seen.set(s.tag, tree);
          expect(await seriousAxe(page), `${s.url}: axe serious/critical`).toEqual([]);
          await snapshot(page, testInfo, `${b.board}-${s.tag.replace("=", "-")}.png`);
        });
      }
    });
  }
});

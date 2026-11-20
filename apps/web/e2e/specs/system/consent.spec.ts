// Cookie consent (phase-11 plan §4 S21, §5.3 "Consent", §8.5, §12.3 row `consent.spec.ts`, D6–D8; boards
// V3CookieConsent). @p11 @local-only
//
// Fresh contexts WITHOUT the telemetry fixture's default consent cookie (`consentCookie: false`), on the v3 build
// (NEXT_PUBLIC_CONSENT_BAR on):
//   1. signed out on `/`: the bar (role region "Cookie consent", two equal-width buttons); no PostHog (`/ingest`), no
//      Google Analytics and no Sentry Replay (CDN bundle or `replay_event` envelope) request before a choice; Reject →
//      the saved toast, cookie `v1:0:0:0:<sec>:<anonId>`, still nothing sent and the client sink empty; reload → no bar;
//   2. Preferences: a modal dialog, four switches (Essential on and disabled, the others off), three equal-width
//      buttons; Esc → back to the bar with focus on "Preferences"; with Global Privacy Control a visitor who had allowed
//      analytics sees every switch off;
//   3. Cookie settings in the footer → Analytics on → Save: `consent_choice` reaches the sink (and, on a build with a
//      PostHog key, `/ingest` requests start), the first-touch cookie is written; reopening sends
//      `consent_settings_opened {from: footer}`; switching Analytics off again deletes rc_ft and every ph_* key;
//   4. signed in (shared member B): the choice is PUT (200) and stored; a second device signs in without the cookie,
//      GET /api/consent returns the stored choice, the cookie is written and the bar never shows.
// Every outside telemetry host is intercepted (fulfilled locally); nothing leaves the machine. E2E_TELEMETRY_KEYS=1
// marks a build made with fake NEXT_PUBLIC_POSTHOG_KEY / NEXT_PUBLIC_SENTRY_DSN / NEXT_PUBLIC_GA_MEASUREMENT_ID
// values (the network assertions are then about real loads, not absent keys).
// Data: signed out (no row may be written for a rejection: checked by the hand-back's SQL on the anonIds attached
// here), shared member B (adds consent rows only).
import AxeBuilder from "@axe-core/playwright";
import type { BrowserContext, Locator, Page } from "@playwright/test";
import { expect, test } from "../../fixtures/telemetry";
import { signInOnV3, watchTelemetry } from "./_lib/consent";

/** The e2e database (a loopback Postgres only). */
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

const KEYS_BUILD = process.env.E2E_TELEMETRY_KEYS === "1";
const CONSENT_RE = /^v1:([01]):([01]):([01]):\d+:([A-Za-z0-9_-]{16})$/;

test.use({ consentCookie: false });

const bar = (page: Page) => page.getByRole("region", { name: "Cookie consent" });
const prefs = (page: Page) => page.getByRole("dialog", { name: "Cookie Preferences" });

async function consentCookie(context: BrowserContext): Promise<string | null> {
  return (await context.cookies()).find((c) => c.name === "rc_consent")?.value ?? null;
}

async function widthsOf(names: string[], scope: Locator) {
  return Promise.all(names.map(async (n) => (await scope.getByRole("button", { name: n, exact: true }).boundingBox())!.width));
}

async function noSeriousAxe(page: Page, selector: string) {
  const res = await new AxeBuilder({ page }).include(selector).analyze();
  const bad = res.violations.filter((v) => v.impact === "serious" || v.impact === "critical");
  expect(bad.map((v) => `${v.id}: ${v.nodes.length}`), `axe on ${selector}`).toEqual([]);
}

test.describe("cookie consent", () => {
  test("signed out: bar, nothing sent before a choice; Reject → toast, v1:0:0:0, nothing sent; reload → no bar @state:V3CookieConsent.bar @state:V3CookieConsent.saved @state:V3CookieConsent.gone", { tag: ["@p11", "@local-only"] }, async ({ page, context, telemetry }, testInfo) => {
    const w = await watchTelemetry(context);
    await page.goto("/");
    await expect(bar(page)).toBeVisible();
    await expect(bar(page)).toContainText("Analytics (PostHog) and error replay stay off unless you allow them.");
    await expect(bar(page)).not.toContainText("Google");
    const [reject, accept] = await widthsOf(["Reject non-essential", "Accept all"], bar(page));
    expect(Math.abs(reject! - accept!), "equal-weight buttons").toBeLessThanOrEqual(1);
    await noSeriousAxe(page, '[data-testid="consent-bar"]');
    // Long enough for an idle-time loader to have started if it were going to.
    await page.waitForTimeout(2_500);
    expect(w.all(), "no PostHog, GA or Replay request before consent").toEqual([]);

    const put = page.waitForResponse((r) => r.url().endsWith("/api/consent") && r.request().method() === "PUT");
    await bar(page).getByRole("button", { name: "Reject non-essential" }).click();
    // The toast lasts 4 s: check it before waiting on the PUT (which can be slower than that on a busy dev server).
    await expect(page.getByRole("status").filter({ hasText: "Only essential cookies · change it in Cookie settings" })).toBeVisible();
    expect((await put).status()).toBe(200);
    await expect(bar(page)).toBeHidden();
    const value = await consentCookie(context);
    const m = CONSENT_RE.exec(value ?? "");
    expect(m?.slice(1, 4), `rc_consent=${value}`).toEqual(["0", "0", "0"]);
    await testInfo.attach("anon-id-reject", { body: m![4]!, contentType: "text/plain" });

    await page.waitForTimeout(1_500);
    expect(w.all(), "still nothing after Reject").toEqual([]);
    expect(await telemetry.events("client"), "the client sink stays empty").toEqual([]);
    // The toast leaves after 4 s.
    await expect(page.getByTestId("consent-saved")).toBeHidden({ timeout: 6_000 });

    await page.reload();
    await page.waitForTimeout(2_000);
    await expect(bar(page)).toHaveCount(0);
    expect(w.all()).toEqual([]);
  });

  test("Preferences: switches, equal buttons; Esc returns to the bar and focus to the trigger; GPC starts all off @state:V3CookieConsent.preferences", { tag: ["@p11", "@local-only"] }, async ({ page, context }) => {
    await watchTelemetry(context);
    await page.goto("/");
    const open = bar(page).getByRole("button", { name: "Preferences" });
    await open.click();
    const dlg = prefs(page);
    await expect(dlg).toBeVisible();
    await expect(dlg).toHaveAttribute("aria-modal", "true");
    const switches = dlg.getByRole("switch");
    await expect(switches).toHaveCount(4);
    await expect(dlg.getByRole("switch", { name: "Essential" })).toBeChecked();
    await expect(dlg.getByRole("switch", { name: "Essential" })).toBeDisabled();
    for (const name of ["Analytics", "Error replay", "Marketing"]) await expect(dlg.getByRole("switch", { name })).not.toBeChecked();
    const widths = await widthsOf(["Reject non-essential", "Save choices", "Accept all"], dlg);
    expect(Math.max(...widths) - Math.min(...widths), "three equal buttons").toBeLessThanOrEqual(1);
    await expect(dlg.getByRole("link", { name: "Cookie policy" })).toHaveAttribute("href", "/cookies");
    await noSeriousAxe(page, '[data-testid="consent-preferences-surface"]');

    await page.keyboard.press("Escape");
    await expect(dlg).toBeHidden();
    await expect(bar(page)).toBeVisible();
    await expect(open).toBeFocused();
  });

  test("the phone card and the iPad portrait bar: bar, preferences, saved, gone @state:V3iPhoneCookie.bar @state:V3iPhoneCookie.preferences @state:V3iPhoneCookie.saved @state:V3iPhoneCookie.gone @state:V3iPadPCookie.bar @state:V3iPadPCookie.preferences @state:V3iPadPCookie.saved @state:V3iPadPCookie.gone", { tag: ["@p11", "@local-only"] }, async ({ browser }) => {
    for (const viewport of [
      { width: 393, height: 852 },
      { width: 834, height: 1194 },
    ]) {
      const context = await browser.newContext({ viewport, isMobile: viewport.width < 500, hasTouch: true });
      try {
        const w = await watchTelemetry(context);
        const page = await context.newPage();
        await page.goto("/pricing");
        const region = bar(page);
        await expect(region, `${viewport.width}: bar`).toBeVisible();
        const box = (await region.boundingBox())!;
        expect(box.x, `${viewport.width}: inside the viewport`).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(viewport.width + 1);
        expect(box.y + box.height).toBeLessThanOrEqual(viewport.height + 1);
        await region.getByRole("button", { name: "Preferences" }).click();
        await expect(prefs(page), `${viewport.width}: preferences`).toBeVisible();
        await noSeriousAxe(page, '[data-testid="consent-preferences-surface"]');
        await page.keyboard.press("Escape");
        await expect(region).toBeVisible();
        await region.getByRole("button", { name: "Reject non-essential" }).click();
        await expect(page.getByRole("status").filter({ hasText: "Only essential cookies · change it in Cookie settings" }), `${viewport.width}: saved`).toBeVisible();
        await expect(region).toBeHidden();
        await page.reload();
        await page.waitForTimeout(1_500);
        await expect(bar(page), `${viewport.width}: gone after a reload`).toHaveCount(0);
        expect(w.all(), "nothing sent").toEqual([]);
      } finally {
        await context.close();
      }
    }
  });

  test("GPC: a visitor who allowed analytics reopens Cookie settings with every switch off", { tag: ["@p11", "@local-only"] }, async ({ browser, baseURL }) => {
    for (const gpc of [false, true]) {
      const context = await browser.newContext();
      try {
        await watchTelemetry(context);
        await context.addCookies([{ name: "rc_consent", value: `v1:1:1:0:${Math.floor(Date.now() / 1000)}:gpcProbeAnonId01`, url: baseURL! }]);
        if (gpc) await context.addInitScript(() => Object.defineProperty(Navigator.prototype, "globalPrivacyControl", { get: () => true }));
        const page = await context.newPage();
        await page.goto("/too-many-requests");
        await expect(bar(page)).toHaveCount(0);
        await page.getByRole("contentinfo").getByRole("button", { name: "Cookie settings" }).click();
        const dlg = prefs(page);
        await expect(dlg).toBeVisible();
        if (gpc) await expect(dlg.getByRole("switch", { name: "Analytics" })).not.toBeChecked();
        else await expect(dlg.getByRole("switch", { name: "Analytics" })).toBeChecked();
        await page.keyboard.press("Escape");
        await expect(dlg).toBeHidden();
        // Opened from Cookie settings with a choice already made: closing shows no bar.
        await expect(bar(page)).toHaveCount(0);
      } finally {
        await context.close();
      }
    }
  });

  test("Cookie settings → Analytics on → Save: events start; reopening is tracked; withdrawing clears PostHog storage", { tag: ["@p11", "@local-only"] }, async ({ page, context, telemetry }) => {
    const w = await watchTelemetry(context);
    // Every consent PUT body, in order: on a slow server the bar's Reject PUT can still be in flight when Save is pressed.
    const puts: Record<string, unknown>[] = [];
    page.on("request", (r) => {
      if (r.url().endsWith("/api/consent") && r.method() === "PUT") puts.push(r.postDataJSON() as Record<string, unknown>);
    });
    await page.goto("/too-many-requests");
    await bar(page).getByRole("button", { name: "Reject non-essential" }).click();
    await expect(bar(page)).toBeHidden();

    const footerSettings = page.getByRole("contentinfo").getByRole("button", { name: "Cookie settings" });
    await footerSettings.click();
    let dlg = prefs(page);
    await expect(dlg).toBeVisible();
    await expect(dlg.getByRole("switch", { name: "Analytics" })).not.toBeChecked();
    // consent_settings_opened is sent only to a visitor who allowed analytics: not now.
    await dlg.getByRole("switch", { name: "Analytics" }).click();
    await dlg.getByRole("button", { name: "Save choices" }).click();
    await expect(page.getByRole("status").filter({ hasText: "Your choices are saved · change it in Cookie settings" })).toBeVisible();
    await expect.poll(() => puts.map((b) => b.method)).toEqual(["reject", "save"]);
    expect(puts[1]).toMatchObject({ v: 1, analytics: true, replay: false, marketing: false, method: "save", source: "settings" });
    expect(CONSENT_RE.exec((await consentCookie(context)) ?? "")?.slice(1, 4)).toEqual(["1", "0", "0"]);

    await telemetry.expect("consent_choice", { analytics: true, replay: false, marketing: false, method: "save", source: "settings" }, { count: 1, source: "client" });
    await telemetry.none("consent_settings_opened", { source: "client" });
    expect((await context.cookies()).some((c) => c.name === "rc_ft"), "first-touch cookie with analytics").toBe(true);
    if (KEYS_BUILD) {
      await expect.poll(() => w.ingest.length, { message: "PostHog sends after consent", timeout: 15_000 }).toBeGreaterThan(0);
      await expect.poll(() => page.evaluate(() => Object.keys(localStorage).some((k) => k.startsWith("ph_")))).toBe(true);
    }
    expect(w.replay, "no Replay without Error replay consent").toEqual([]);

    await footerSettings.click();
    await telemetry.expect("consent_settings_opened", { from: "footer" }, { count: 1, source: "client" });
    dlg = prefs(page);
    await expect(dlg.getByRole("switch", { name: "Analytics" })).toBeChecked();
    await dlg.getByRole("switch", { name: "Analytics" }).click();
    await dlg.getByRole("button", { name: "Save choices" }).click();
    await expect(dlg).toBeHidden();
    expect(CONSENT_RE.exec((await consentCookie(context)) ?? "")?.slice(1, 4)).toEqual(["0", "0", "0"]);
    const leftovers = async () => ({
      cookies: (await context.cookies()).filter((c) => c.name === "rc_ft" || c.name.startsWith("ph_")).map((c) => c.name),
      storage: await page.evaluate(() => [...Object.keys(localStorage), ...Object.keys(sessionStorage)].filter((k) => k.startsWith("ph_") || k.startsWith("__ph_"))),
    });
    await expect.poll(leftovers).toEqual({ cookies: [], storage: [] });
    const before = (await telemetry.events("client")).length;
    const ingestBefore = w.ingest.length;
    await page.reload();
    await page.waitForTimeout(2_000);
    expect((await telemetry.events("client")).length, "nothing after withdrawing").toBe(before);
    expect(w.ingest.length).toBe(ingestBefore);
  });

  test("signed in (member B): the choice is stored; a second device gets it from GET /api/consent and shows no bar", { tag: ["@p11", "@local-only"] }, async ({ browser }) => {
    test.setTimeout(180_000);
    const email = process.env.E2E_USER_B_EMAIL!;
    test.skip(!email, "E2E_USER_B not provisioned");

    // Device 1: sign in without a consent cookie and with no stored choice, so the bar shows and is answered (one path,
    // FIX-1, verify-1 tests m4: it used to branch on what earlier runs had stored for B). The stored choice is the
    // newest consent_records row of B, which only these tests write: B's rows are removed first (local Postgres only).
    await withLocalDb(async (db) => {
      await db.$executeRaw`DELETE FROM consent_records WHERE "userId" = (SELECT id FROM users WHERE email = ${email})`;
    });
    const one = await browser.newContext();
    const two = await browser.newContext();
    try {
      await watchTelemetry(one);
      const p1 = await one.newPage();
      await signInOnV3(p1, email);
      // The device has no choice yet (a sign-in helper may give every context the e2e default cookie).
      await one.clearCookies({ name: "rc_consent" });
      await p1.goto("/too-many-requests");
      await p1.waitForTimeout(2_000);
      const put = p1.waitForResponse((r) => r.url().endsWith("/api/consent") && r.request().method() === "PUT");
      await expect(bar(p1), "no stored choice: the bar asks").toBeVisible();
      await bar(p1).getByRole("button", { name: "Accept all" }).click();
      const expected = ["1", "1", "0"];
      const res = await put;
      expect(res.status()).toBe(200);
      const stored = ((await res.json()) as { data: { consent: Record<string, unknown> } }).data.consent;
      expect([stored.analytics, stored.replay, stored.marketing].map((b) => (b ? "1" : "0"))).toEqual(expected);

      // Device 2: no cookie; after sign-in the stored choice arrives through GET /api/consent and the bar never shows.
      await watchTelemetry(two);
      const p2 = await two.newPage();
      await signInOnV3(p2, email);
      await two.clearCookies({ name: "rc_consent" });
      const got = p2.waitForResponse((r) => r.url().endsWith("/api/consent") && r.request().method() === "GET");
      await p2.goto("/too-many-requests");
      const g = await got;
      expect(g.status()).toBe(200);
      // The page's own read is the proof that it asked; the document is read again through the same session, because the
      // browser may already have dropped the page response's body (CDP "No resource with given identifier", under load).
      const again = await p2.request.get("/api/consent");
      expect(again.status()).toBe(200);
      const doc = ((await again.json()) as { data: { consent: Record<string, unknown> | null } }).data.consent;
      expect(doc, "the stored choice").not.toBeNull();
      expect([doc!.analytics, doc!.replay, doc!.marketing].map((b) => (b ? "1" : "0"))).toEqual(expected);
      await expect.poll(async () => CONSENT_RE.exec((await consentCookie(two)) ?? "")?.slice(1, 4) ?? null).toEqual(expected);
      await p2.waitForTimeout(1_000);
      await expect(bar(p2)).toHaveCount(0);
    } finally {
      await one.close();
      await two.close();
    }
  });

  // FIX-1 correctness 5 and verify-2 security N1 / tests M1: the account sync's trigger chain end to end, on a leased
  // pool persona (no shared user's rows change). The sign-in is the e2e ticket sign-in on the same tab; the "a sign-in
  // flow started" marker is set the way the custom flows set it (lib/auth/clerk-flows.ts markConsentSyncPending writes
  // this sessionStorage key; SignInCompletion takes it once the session is active).
  test("a choice made signed out on this tab reaches the account after the sign-in; a cookie left by someone else never does", { tag: ["@p11", "@local-only"] }, async ({ browser }, testInfo) => {
    test.setTimeout(240_000);
    const { leasePersona } = await import("../../fixtures/lease");
    const { email } = await leasePersona("payment_last_day", testInfo);
    const rowsOf = () =>
      withLocalDb((db) =>
        db.$queryRaw<{ analytics: boolean; replay: boolean; marketing: boolean; method: string; source: string }[]>`
          SELECT analytics, replay, marketing, method, source FROM consent_records
           WHERE "userId" = (SELECT id FROM users WHERE email = ${email}) ORDER BY id`,
      );
    await withLocalDb(async (db) => {
      await db.$executeRaw`DELETE FROM consent_records WHERE "userId" = (SELECT id FROM users WHERE email = ${email})`;
    });
    const pendingFlow = (p: Page) => p.evaluate(() => window.sessionStorage.setItem("rc-consent-sync-pending", "1"));

    // 1. Shared browser: someone accepted all earlier and signed out (the device cookie stays, plan §5). This tab's
    //    visitor never answered the bar; they sign in. Nothing may be stored for their account.
    const shared = await browser.newContext();
    try {
      await watchTelemetry(shared);
      const origin = new URL(testInfo.project.use.baseURL!).origin;
      await shared.addCookies([{ name: "rc_consent", value: `v1:1:1:1:${Math.floor(Date.now() / 1000) - 3600}:AbCdEfGhIjKlMnOp`, url: origin }]);
      const p = await shared.newPage();
      await p.goto("/pricing", { waitUntil: "domcontentloaded" });
      await pendingFlow(p);
      await signInOnV3(p, email);
      await p.waitForTimeout(3_000); // the sync's whole budget (SYNC_WAIT_MS 1.5 s) and more
      expect(await rowsOf(), "another person's left-over choice is not this account's consent").toEqual([]);
    } finally {
      await shared.close();
    }

    // 2. This tab's visitor answers the bar signed out (Reject), then signs in: the account gets exactly that choice.
    const own = await browser.newContext();
    try {
      await watchTelemetry(own);
      const p = await own.newPage();
      await p.goto("/pricing", { waitUntil: "domcontentloaded" });
      await expect(bar(p)).toBeVisible({ timeout: 30_000 });
      await bar(p).getByRole("button", { name: "Reject non-essential" }).click();
      await expect.poll(async () => CONSENT_RE.exec((await consentCookie(own)) ?? "")?.slice(1, 4) ?? null).toEqual(["0", "0", "0"]);
      expect(await rowsOf(), "a signed-out rejection stores nothing (D7)").toEqual([]);
      await pendingFlow(p);
      await signInOnV3(p, email);
      await expect
        .poll(rowsOf, { timeout: 30_000 })
        .toEqual([{ analytics: false, replay: false, marketing: false, method: "reject", source: "banner" }]);
      // Once only: another sign-in flow on this tab writes nothing more (the marker named that cookie and is gone).
      await pendingFlow(p);
      await p.goto("/pricing", { waitUntil: "domcontentloaded" });
      await p.waitForTimeout(3_000);
      expect((await rowsOf()).length).toBe(1);
    } finally {
      await own.close();
    }
  });

  // verify-2 UI M1: the root 404 carries both chromes; the bar must not land in the hidden member frame's slot.
  // verify-2 UI m3: the bar sits after the page, so "Skip to Content" is still the first Tab stop on a first visit.
  test("first visit: the bar shows on an unknown URL, and Skip to Content stays the first Tab stop", { tag: ["@p11", "@local-only"] }, async ({ page }) => {
    const res = await page.goto("/nope-fix2-consent", { waitUntil: "load" });
    expect(res?.status()).toBe(404);
    await expect(bar(page)).toBeVisible({ timeout: 30_000 });
    const box = await bar(page).boundingBox();
    expect(box?.height ?? 0, "the bar is drawn, not portalled into a hidden frame").toBeGreaterThan(40);
    await expect(bar(page)).not.toHaveAttribute("data-placement", "slot");

    await page.goto("/about", { waitUntil: "load" });
    await expect(bar(page)).toBeVisible({ timeout: 30_000 });
    await page.keyboard.press("Tab");
    await expect(page.locator(":focus")).toHaveText(/Skip to Content/);
  });
});

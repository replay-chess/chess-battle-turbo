// The launch edge on a NEXT_PUBLIC_LAUNCH_EDGE=on build (phase-13 plan §4 S3 and S5, §5.5, §7.1 R3–R5, §11.3, §12.2
// authorisation rows; QA package). Runs only in the `launch-edge*` projects (playwright.config.ts `--project=launch-edge`
// or E2E_LAUNCH_EDGE=1), whose web server is `next start` of the edge build with PRELAUNCH_ALLOWLIST = member B's Clerk
// user id (e2e/scripts/launch-edge-server.ts):
//   $B/build-e2e.sh NEXT_DIST_DIR=.next-p13edge NEXT_PUBLIC_LAUNCH_EDGE=on
//   $B/pw.sh qa-launch-edge E2E_WEB_BUILD=1 NEXT_DIST_DIR=.next-p13edge -- --project=launch-edge e2e/specs/launch/launch-edge.spec.ts
//
// The host is the request's `x-forwarded-host` (what Vercel sets): the browser stays on localhost (the Clerk development
// instance's cookies), and every same-origin request of the page carries the lane's or www's host.
//   1. S3 · the lane: anonymous and a signed-in member who is not on the list get the 404 page (the P11 404, no sign of a
//      staging site, one viewport) and the `not_found` envelope on APIs; the allow-listed member gets the app.
//   2. The signed-in rows of test/authz/launch-edge.ts, over HTTP with the member's session (tombstones, gate order,
//      the cross-site refusal on the lane).
//   3. S5 · a returning legacy browser: an old localStorage key is removed on the first load and the welcome toast shows
//      once, where the kit's toaster puts it (top-right beside the shell on desktop, bottom-centre over the tab bar,
//      top-centre outside the shell), inside the viewport; with consent, one `system_legacy_migrated`.
// Data: members B and C of the run's database (rc-p13 `replay`: letter rows with Clerk ids, FOUNDATION's load), the
// Clerk development instance (sign-in only, no user created or changed).
import type { APIResponse, Page } from "@playwright/test";
import { ErrorEnvelope } from "@repo/contracts/http/envelope";
import { E2E_CANONICAL_HOST, E2E_PRELAUNCH_HOST, PRELAUNCH_ALLOWED_LETTER, PRELAUNCH_OTHER_LETTER } from "../../personas/p13";
import { LAUNCH_EDGE_HOSTS, LAUNCH_EDGE_ROWS, type LaunchEdgeActor, type LaunchEdgeRow } from "../../../test/authz/launch-edge";
import type { Telemetry } from "../../fixtures/telemetry";
import { e2eDatabaseUrl, expect, test } from "../review/_lib/review";

const WELCOME = "ReplayChess has a new look. Your account and games came with you.";

/**
 * Puts the browser in a returning legacy browser's storage state (the old site's key, no clean-up marker, no welcome
 * marker, optionally no consent cookie) while NO app page is running: from `/robots.txt`, a same-origin text document
 * with no script. The next navigation is then the build's first load. (FINISH, 2026-12-19: the old setup changed the
 * storage under a live app page and waited for `rc:migrated:v1`, which the sign-in page's own pass had already set, since
 * the marker is per origin. That live page then took the seeded key itself and, when its consent bar was not asking
 * (deferred on a short screen, or the consent cookie written back by the page after `clearCookies`), showed the welcome
 * before the reload, so the reloaded page had nothing left to show: the S5 consent cases failed 1 run in 3.)
 */
async function prepareLegacyStorage(page: Page, opts: { clearConsent?: boolean } = {}): Promise<void> {
  const res = await page.goto("/robots.txt", { waitUntil: "domcontentloaded", timeout: 120_000 });
  expect(res?.headers()["content-type"] ?? "", "/robots.txt is a plain text document (no app script runs)").toContain("text/plain");
  if (opts.clearConsent) await page.context().clearCookies({ name: "rc_consent" });
  await page.evaluate(() => {
    for (const k of Object.keys(localStorage)) if (k.startsWith("rc:migrated") || k.startsWith("rc:legacy-welcome")) localStorage.removeItem(k);
    sessionStorage.removeItem("rc:legacy-reloaded");
    localStorage.setItem("chess-data-store", JSON.stringify({ state: { games: [] }, version: 0 }));
  });
}
/** The signed-in rows of the matrix for one actor (each must pin a status). */
function rowsOf(actor: LaunchEdgeActor, layer?: LaunchEdgeRow["layer"]): LaunchEdgeRow[] {
  const rows = LAUNCH_EDGE_ROWS.filter((r) => r.actor === actor && (!layer || r.layer === layer));
  for (const r of rows) expect(r.status, `${r.id} pins a status`).toBeDefined();
  return rows;
}

/** Every same-origin request of the page goes to `host` (and says nothing about the real origin in its referrer). */
async function useHost(page: Page, baseURL: string, host: string): Promise<void> {
  const origin = new URL(baseURL).origin;
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.route(
    (url) => url.origin === origin,
    async (route) => {
      const headers: Record<string, string> = { ...route.request().headers(), "x-forwarded-host": host };
      delete headers.referer;
      await route.continue({ headers });
    },
  );
}

/**
 * The Clerk development instance's dev-browser cookie, set by one plain load on the real origin: without it Clerk's
 * middleware answers a signed-out document with a handshake redirect built from the forwarded host (a production
 * instance has no dev browser; the lane's real host resolves there).
 */
async function clerkDevBrowser(page: Page): Promise<void> {
  await page.goto("/sign-in", { waitUntil: "domcontentloaded", timeout: 120_000 });
  await page.waitForFunction(() => (window as unknown as { Clerk?: { loaded?: boolean } }).Clerk?.loaded === true, null, { timeout: 60_000 });
}

async function call(page: Page, baseURL: string, row: LaunchEdgeRow): Promise<APIResponse> {
  return page.request.fetch(`${baseURL}${row.path}`, {
    method: row.method,
    headers: {
      "x-forwarded-host": LAUNCH_EDGE_HOSTS[row.host],
      accept: "application/json",
      ...(row.crossSite ? { Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" } : { "Sec-Fetch-Site": "same-origin" }),
    },
    data: row.method === "POST" ? {} : undefined,
    failOnStatusCode: false,
    maxRedirects: 0,
  });
}

async function expectRow(page: Page, baseURL: string, row: LaunchEdgeRow): Promise<void> {
  const res = await call(page, baseURL, row);
  expect(res.status(), `${row.id} status`).toBe(row.status);
  if (row.outcome === "gone") {
    expect(res.headers()["x-rc-reload"], row.id).toBe("1");
    expect(ErrorEnvelope.parse(await res.json()).error.code, row.id).toBe("gone");
  }
  if (row.outcome === "lane_404" && row.path.startsWith("/api/")) {
    expect(ErrorEnvelope.parse(await res.json()).error.code, row.id).toBe("not_found");
    expect(res.headers()["cache-control"], row.id).toContain("no-store");
  }
  if (row.crossSite) expect(ErrorEnvelope.parse(await res.json()).error.code, row.id).toBe("forbidden");
}

/** The P11 root 404, inside one viewport, with nothing of the lane on it. */
async function expectLaneNotFound(page: Page, frame: "marketing" | "shell"): Promise<void> {
  const visible = page.locator("[data-nf-frame]:visible");
  await expect(visible.getByRole("heading", { level: 1, name: "Page Not Found" })).toBeVisible();
  await expect(page.getByTestId(frame === "marketing" ? "nf-frame-marketing" : "nf-frame-shell")).toBeVisible();
  const text = await page.locator("body").innerText();
  expect(text).not.toMatch(/next\.playchess\.tech|staging|pre-launch|allow-list/i);
  const fits = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);
  expect(fits, "no horizontal scroll on the 404").toBe(true);
}

test.describe("launch edge: the next. lane, tombstones and the authorisation rows @launch-edge", () => {
  test.setTimeout(240_000);
  // The lane's 404s are the point of the test: the browser logs each one.
  test.use({ consoleGuard: "report" });

  test("anonymous on the lane: the 404 page for every document, the envelope for APIs, sign-in open @launch-device @state:V3Error404.signed_out", async ({ page, baseURL }) => {
    await clerkDevBrowser(page);
    await useHost(page, baseURL!, E2E_PRELAUNCH_HOST);
    for (const path of ["/", "/home", "/pricing", "/play"]) {
      const res = await page.goto(path, { waitUntil: "domcontentloaded", timeout: 120_000 });
      expect(res?.status(), path).toBe(404);
      expect(res?.headers()["x-robots-tag"], path).toMatch(/noindex/);
      expect(res?.headers()["cache-control"], path).toMatch(/no-store/);
      await expectLaneNotFound(page, "marketing");
    }
    const signIn = await page.goto("/sign-in", { waitUntil: "domcontentloaded", timeout: 120_000 });
    expect(signIn?.status()).toBe(200);
    await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
    const apiRows = LAUNCH_EDGE_ROWS.filter((r) => r.actor === "anonymous" && r.host === "next" && r.path.startsWith("/api/") && r.outcome === "lane_404");
    expect(apiRows.length).toBeGreaterThanOrEqual(3);
    for (const row of apiRows) await expectRow(page, baseURL!, row);
    const robots = await page.request.get("/robots.txt", { headers: { "x-forwarded-host": E2E_PRELAUNCH_HOST } });
    const text = await robots.text();
    expect(text).toMatch(/^Disallow: \/\s*$/m);
    expect(text, "the lane lists no sitemap").not.toMatch(/Sitemap:/i);
    // www's robots.txt cannot be told apart here: every non-production build disallows all (P11, app/robots.ts).
  });

  test("a signed-in member who is not on the list: the same 404 as a stranger @state:V3Error404.signed_in", async ({ page, baseURL, member }) => {
    await member(PRELAUNCH_OTHER_LETTER);
    const rows = rowsOf("otherMember");
    expect(rows.length).toBeGreaterThanOrEqual(4);
    for (const row of rows) await expectRow(page, baseURL!, row);
    await useHost(page, baseURL!, E2E_PRELAUNCH_HOST);
    const res = await page.goto("/home", { waitUntil: "domcontentloaded", timeout: 120_000 });
    expect(res?.status()).toBe(404);
    await expectLaneNotFound(page, "shell");
    await expect(page.getByTestId("home")).toHaveCount(0);
    // The same member on www: the gate never runs there.
    await useHost(page, baseURL!, E2E_CANONICAL_HOST);
    const home = await page.goto("/home", { waitUntil: "domcontentloaded", timeout: 120_000 });
    expect(home?.status()).toBe(200);
    await expect(page.getByTestId("home")).toBeVisible({ timeout: 120_000 });
  });

  test("the allow-listed member: the app on the lane, tombstones after the gate, cross-site mutations still refused", async ({ page, baseURL, member }) => {
    await member(PRELAUNCH_ALLOWED_LETTER);
    const rows = rowsOf("allowListed");
    expect(rows.length).toBeGreaterThanOrEqual(4);
    for (const row of rows) await expectRow(page, baseURL!, row);
    await useHost(page, baseURL!, E2E_PRELAUNCH_HOST);
    const res = await page.goto("/home", { waitUntil: "domcontentloaded", timeout: 120_000 });
    expect(res?.status()).toBe(200);
    expect(res?.headers()["x-robots-tag"]).toMatch(/noindex/);
    await expect(page.getByTestId("home")).toBeVisible({ timeout: 120_000 });
    const games = await page.goto("/games", { waitUntil: "domcontentloaded", timeout: 120_000 });
    expect(games?.status()).toBe(200);
  });
});

test.describe("launch edge: a returning legacy browser (S5) @launch-edge", () => {
  test.setTimeout(240_000);

  /**
   * A browser that still holds the old site's store and has never loaded the new build: the old key in, the new build's
   * once-per-device markers out (signing in loaded the new build once already). The next load is the "first" one.
   */
  async function seedLegacyKey(page: Page): Promise<void> {
    await prepareLegacyStorage(page);
  }

  async function toastBox(page: Page) {
    const toast = page.getByTestId("toast-info").filter({ hasText: WELCOME });
    await expect(toast).toBeVisible({ timeout: 60_000 });
    const vp = page.viewportSize()!;
    // Sonner slides the toast in: measure once it has stopped moving (two reads 250 ms apart agree).
    let last = "";
    await expect
      .poll(
        async () => {
          const b = await toast.boundingBox();
          const now = b ? `${Math.round(b.x)},${Math.round(b.y)}` : "none";
          const settled = now === last;
          last = now;
          return settled;
        },
        { timeout: 5_000, intervals: [250] },
      )
      .toBe(true);
    const box = (await toast.boundingBox())!;
    expect(box.x, "inside the viewport (left)").toBeGreaterThanOrEqual(0);
    expect(box.y, "inside the viewport (top)").toBeGreaterThanOrEqual(0);
    expect(box.x + box.width, "inside the viewport (right)").toBeLessThanOrEqual(vp.width + 1);
    expect(box.y + box.height, "inside the viewport (bottom)").toBeLessThanOrEqual(vp.height + 1);
    return { box, vp };
  }

  test("a member's first load after the switch: old key removed, the toast once where the shell puts it, one event @launch-device", async ({ page, member, telemetry }) => {
    await member(PRELAUNCH_ALLOWED_LETTER);
    await seedLegacyKey(page);
    await page.goto("/home", { waitUntil: "domcontentloaded", timeout: 120_000 });
    await expect(page.getByTestId("home")).toBeVisible({ timeout: 120_000 });
    const { box, vp } = await toastBox(page);
    const tabbar = await page.locator("[data-rc-tabbar] nav:visible").count();
    if (tabbar > 0) {
      // Bottom-centre, above the tab bar.
      expect(Math.abs(box.x + box.width / 2 - vp.width / 2), "centred").toBeLessThanOrEqual(24);
      expect(box.y + box.height / 2, "lower half").toBeGreaterThan(vp.height / 2);
      const bar = (await page.locator("[data-rc-tabbar] nav:visible").first().boundingBox())!;
      expect(box.y + box.height, "above the tab bar").toBeLessThanOrEqual(bar.y + 1);
    } else {
      // Top-right beside the shell.
      expect(box.x + box.width, "right edge").toBeGreaterThan(vp.width * 0.75);
      expect(box.y, "top").toBeLessThan(vp.height / 3);
    }
    await test.info().attach("welcome-toast", { body: await page.screenshot(), contentType: "image/png" });
    expect(await page.evaluate(() => localStorage.getItem("chess-data-store"))).toBeNull();
    // Kept keys stay (still read by v3 surfaces, N4).
    await telemetry.expect(
      "system_legacy_migrated",
      { had_legacy_sw: false, legacy_caches_deleted_count: 0, legacy_keys_deleted_count: 1 },
      { source: "client", count: 1 },
    );
    // Once per device: the next load shows nothing.
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("home")).toBeVisible({ timeout: 120_000 });
    await page.waitForTimeout(3_000);
    await expect(page.getByTestId("toast-info").filter({ hasText: WELCOME })).toHaveCount(0);
    await telemetry.expect("system_legacy_migrated", undefined, { source: "client", count: 1 });
  });

  test("a signed-out visitor on a public page: the toast top-centre outside the shell @launch-device", async ({ page }) => {
    await page.goto("/terms", { waitUntil: "domcontentloaded", timeout: 120_000 });
    await seedLegacyKey(page);
    await page.goto("/pricing", { waitUntil: "domcontentloaded", timeout: 120_000 });
    const { box, vp } = await toastBox(page);
    expect(Math.abs(box.x + box.width / 2 - vp.width / 2), "centred").toBeLessThanOrEqual(24);
    expect(box.y, "top").toBeLessThan(vp.height / 3);
  });
});

// The state every returning legacy browser is really in (verify-1 tests F3, UI F1): the old site never set `rc_consent`,
// so the first load of the new build shows the consent bar AND has the welcome to give. The toast waits for a choice
// (it covered the bar's buttons on phones and iPad portrait), and the event waits for analytics consent.
test.describe("launch edge: a returning legacy browser with no consent choice yet (S5) @launch-edge", () => {
  test.setTimeout(240_000);
  test.use({ consentCookie: false });
  // One member per project: an Accept writes the member's account choice (P10 user_settings.consent), which would hide
  // the bar from a parallel project signed in as the same member. Accept, then Reject, in order within a project.
  test.describe.configure({ mode: "serial" });
  // WebKit: the local stack answers the consent write with the pre-existing 421 "access control checks" error (the same
  // line as phase12/regression.md's webkit console-guard reds, a branch without P13), so these run on the Chromium
  // projects: desktop 100 % and 125 % (top-right toast) and Android (bottom-centre above the tab bar: the placement
  // that covered the bar's buttons). The hold itself does not depend on the engine or the placement.
  test.skip(({ browserName }) => browserName === "webkit", "WebKit's local 421 on the consent write (pre-existing; see above)");
  const LETTER_BY_PROJECT: Record<string, string> = { "launch-edge": "D", "launch-edge-desktop@125": "E", "launch-edge-android": "F" };
  const letterOf = (project: string) => LETTER_BY_PROJECT[project] ?? "G";

  /**
   * A legacy member has never chosen: no account-stored choice either (user_settings.consent, P10), so the bar asks.
   * The member's stored choice is read first and put back after the test (verify-1 re-run tests N4: the Accept and
   * Reject clicks store a choice through the product, which other specs and manual checks as D–G would inherit).
   */
  let savedConsent: { letter: string; value: string | null } | null = null;
  const nameOf = (letter: string) => `TestPlayer${letter} E2E`;
  test.beforeEach(async () => {
    const letter = letterOf(test.info().project.name);
    const { PrismaClient } = await import("@repo/db");
    const db = new PrismaClient({ datasourceUrl: e2eDatabaseUrl() });
    try {
      const rows = await db.$queryRaw<{ consent: string | null }[]>`SELECT consent::text AS consent FROM user_settings WHERE "userId" = (SELECT id FROM users WHERE name = ${nameOf(letter)})`;
      savedConsent = { letter, value: rows[0]?.consent ?? null };
      await db.$executeRaw`UPDATE user_settings SET consent = NULL WHERE "userId" = (SELECT id FROM users WHERE name = ${nameOf(letter)})`;
    } finally {
      await db.$disconnect();
    }
  });
  test.afterEach(async () => {
    if (!savedConsent) return;
    const { letter, value } = savedConsent;
    savedConsent = null;
    const { PrismaClient } = await import("@repo/db");
    const db = new PrismaClient({ datasourceUrl: e2eDatabaseUrl() });
    try {
      await db.$executeRaw`UPDATE user_settings SET consent = ${value}::jsonb WHERE "userId" = (SELECT id FROM users WHERE name = ${nameOf(letter)})`;
    } finally {
      await db.$disconnect();
    }
  });

  /** The page records, every 50 ms, whether the welcome and the consent "saved" confirmation were ever up together. */
  async function watchToasts(page: Page): Promise<void> {
    await page.evaluate((welcome) => {
      const w = window as unknown as { __rcToasts?: { saved: boolean; welcome: boolean; both: boolean } };
      w.__rcToasts = { saved: false, welcome: false, both: false };
      const tick = () => {
        const saved = document.querySelector('[data-testid="consent-saved"]') !== null;
        const shown = [...document.querySelectorAll('[data-testid="toast-info"]')].some((n) => (n.textContent ?? "").includes(welcome));
        const t = w.__rcToasts!;
        t.saved ||= saved;
        t.welcome ||= shown;
        t.both ||= saved && shown;
      };
      setInterval(tick, 50);
    }, WELCOME);
  }
  const toastsSeen = (page: Page) => page.evaluate(() => (window as unknown as { __rcToasts: { saved: boolean; welcome: boolean; both: boolean } }).__rcToasts);

  /** Signed in as the project's member, no consent cookie, the legacy key back in and the device markers out: reload. */
  async function legacyFirstLoad(page: Page, member: (letter: string) => Promise<unknown>, path = "/home", testId = "home"): Promise<void> {
    await member(letterOf(test.info().project.name));
    // signIn() adds the e2e default consent cookie (e2e/fixtures/auth.ts); a legacy browser has none. Cleared (with the
    // storage prepared) where no app page can write it back.
    await prepareLegacyStorage(page, { clearConsent: true });
    await page.goto(path, { waitUntil: "domcontentloaded", timeout: 120_000 });
    await expect(page.getByTestId(testId)).toBeVisible({ timeout: 120_000 });
  }

  test("the bar first, its buttons usable; the toast and the one event only after Accept @launch-device", async ({ page, member, telemetry }) => {
    await legacyFirstLoad(page, member);
    await acceptFlow(page, telemetry);
  });

  /** The bar asks, nothing covers it; Accept → the bar's own confirmation, then (never at the same time) the welcome. */
  async function acceptFlow(page: Page, telemetry: Telemetry): Promise<void> {
    const bar = page.getByTestId("consent-bar");
    await expect(bar).toBeVisible({ timeout: 60_000 });
    // The clean-up ran (the old key is gone) but the welcome waits for the choice.
    await expect.poll(() => page.evaluate(() => localStorage.getItem("chess-data-store")), { timeout: 30_000 }).toBeNull();
    await page.waitForTimeout(2_000);
    const toast = page.getByTestId("toast-info").filter({ hasText: WELCOME });
    await expect(toast).toHaveCount(0);
    await telemetry.none("system_legacy_migrated", { source: "client" });
    // The bar's buttons are on top (nothing covers them) and take the tap.
    const accept = page.getByTestId("consent-accept");
    const b = (await accept.boundingBox())!;
    const onTop = await page.evaluate(
      ({ x, y }) => document.elementFromPoint(x, y)?.closest('[data-testid="consent-accept"]') !== null,
      { x: b.x + b.width / 2, y: b.y + b.height / 2 },
    );
    expect(onTop, "the Accept button is the element at its own centre").toBe(true);
    await watchToasts(page);
    await accept.click();
    await expect(bar).toBeHidden({ timeout: 30_000 });
    await expect(toast).toBeVisible({ timeout: 30_000 });
    // One notice at a time: the consent confirmation came first and was gone before the welcome (verify-1 re-run U1).
    expect(await toastsSeen(page)).toEqual({ saved: true, welcome: true, both: false });
    await telemetry.expect(
      "system_legacy_migrated",
      { had_legacy_sw: false, legacy_caches_deleted_count: 0, legacy_keys_deleted_count: 1 },
      { source: "client", count: 1 },
    );
  }

  // The iPad portrait placement (where UI F1 was seen) at its size on Chromium: the WebKit projects cannot run these
  // locally (the 421 above), so the bar and the toast are checked at 810 × 1080 here (verify-1 re-run tests N4).
  test("iPad portrait size: the bar first, then the confirmation, then the toast; nothing overlaps @launch-device", async ({ page, member, telemetry }) => {
    test.skip(test.info().project.name !== "launch-edge", "one Chromium project sizes itself to iPad portrait");
    await page.setViewportSize({ width: 810, height: 1080 });
    await legacyFirstLoad(page, member);
    await acceptFlow(page, telemetry);
  });

  // A short compact screen (a laptop at 150 % zoom, 960 × 600): the overlay store defers the bar on Home to the next
  // page, so the welcome does not wait for a bar that is not there (verify-1 re-run U2); the bar asks on the next page.
  test("short screen on Home: the bar is deferred, the toast shows on this first load; the bar asks on the next page @launch-device", async ({ page, member, telemetry }) => {
    test.skip(test.info().project.name !== "launch-edge", "one Chromium project sizes itself to a short laptop screen");
    await page.setViewportSize({ width: 960, height: 600 });
    await legacyFirstLoad(page, member);
    const toast = page.getByTestId("toast-info").filter({ hasText: WELCOME });
    await expect(toast).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId("consent-bar")).toHaveCount(0);
    // No consent yet: the toast shows, the event waits.
    await telemetry.none("system_legacy_migrated", { source: "client" });
    await page.goto("/games", { waitUntil: "domcontentloaded", timeout: 120_000 });
    await expect(page.getByTestId("consent-bar")).toBeVisible({ timeout: 60_000 });
    await expect(toast).toHaveCount(0);
  });

  test("Reject: the toast shows after the choice, and no event is ever sent @launch-device", async ({ page, member, telemetry }) => {
    await legacyFirstLoad(page, member);
    await expect(page.getByTestId("consent-bar")).toBeVisible({ timeout: 60_000 });
    const toast = page.getByTestId("toast-info").filter({ hasText: WELCOME });
    await expect(toast).toHaveCount(0);
    await watchToasts(page);
    await page.getByTestId("consent-reject").click();
    await expect(toast).toBeVisible({ timeout: 30_000 });
    expect(await toastsSeen(page)).toEqual({ saved: true, welcome: true, both: false });
    await page.waitForTimeout(2_000);
    await telemetry.none("system_legacy_migrated", { source: "client" });
  });
});

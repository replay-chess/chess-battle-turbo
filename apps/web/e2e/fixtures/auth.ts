import { test as base, type Page, type BrowserContext, type Browser, type Request } from "@playwright/test";
import { clerk, setupClerkTestingToken } from "@clerk/testing/playwright";
import { addDefaultConsentCookie } from "./telemetry";

type PlayerFixture = { context: BrowserContext; page: Page };

type AuthFixtures = {
  authedPage: Page;
  /** Signed in as E2E user R, who has no membership and has never had a trial. */
  nonMemberPage: Page;
  playerA: PlayerFixture;
  playerB: PlayerFixture;
  playerC: PlayerFixture;
  playerD: PlayerFixture;
  playerE: PlayerFixture;
  playerF: PlayerFixture;
  playerG: PlayerFixture;
  playerH: PlayerFixture;
  playerI: PlayerFixture;
  playerJ: PlayerFixture;
  playerK: PlayerFixture;
  playerL: PlayerFixture;
  playerM: PlayerFixture;
  playerN: PlayerFixture;
  playerO: PlayerFixture;
  playerP: PlayerFixture;
};

type MeBody = { data?: { user?: { onboarded?: boolean } } };

/**
 * GET /api/me (it provisions a first-time user, plan §8.5) and reports whether the viewer finished onboarding.
 * Retries 5xx and 429 a few times: a busy `next dev` or Neon wake-up answers 500/502/503 now and then. Replaces the
 * Phase 0 POST /api/user/sync (CT X17). Makes no onboarding call (phase-04 plan §3, testing X17): the letter users
 * are provisioned onboarded (e2e/scripts/provision-test-users.ts), pool users get their persona's state, and the
 * fresh-user fixture walks the real onboarding.
 */
export async function ensureViewer(page: Page): Promise<{ onboarded: boolean }> {
  return page.evaluate(async () => {
    const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
    let last = 0;
    for (let attempt = 0; attempt < 4; attempt++) {
      const meRes = await fetch("/api/me", { headers: { Accept: "application/json" }, cache: "no-store" });
      last = meRes.status;
      if (meRes.status >= 500 || meRes.status === 429) {
        await delay(1000 * (attempt + 1));
        continue;
      }
      if (!meRes.ok) throw new Error(`GET /api/me failed: ${meRes.status}`);
      const body = (await meRes.json()) as MeBody;
      return { onboarded: body.data?.user?.onboarded !== false };
    }
    throw new Error(`GET /api/me failed after 4 attempts (last status ${last})`);
  });
}

/**
 * Mints a fresh session token so it carries the claims Clerk holds now (after a provisioning or persona write changed
 * `publicMetadata`; a session token otherwise keeps its claims until it refreshes, ≤ 60 s). Only `getToken({skipCache})`:
 * a `session.reload()` racing clerk-js's own refresh logs "@clerk/nextjs: Invalid state" (a console-guard failure).
 */
export async function refreshSessionClaims(page: Page): Promise<void> {
  // A fresh token can make the page read the viewer again; a spec that navigates on at once would leave that read in
  // flight (WebKit page error, see pendingViewerReads).
  const viewerReads = pendingViewerReads(page);
  await page.evaluate(async () => {
    const clerk = (window as unknown as { Clerk?: { session?: { getToken?: (o: { skipCache: boolean }) => Promise<unknown> } } }).Clerk;
    await clerk?.session?.getToken?.({ skipCache: true });
  });
  await viewerReads.settled();
}

/**
 * Signs `email` in again on a clean context (no Clerk cookies): the new session's token is minted from the claims Clerk
 * holds now. The persona fixtures call it after a reset, which rewrote the pool user's claims (onboarded, membership)
 * while the first sign-in's token still carried the previous lease's for up to 60 s (regression: lease-stale-claims).
 * Not refreshSessionClaims(): see provisionLetterOnboarded (regression: webkit-claims-refresh-signed-out).
 */
export async function signInFresh(page: Page, email: string): Promise<void> {
  // Leave the app first: a live clerk-js writes its session cookies back from memory, so cookies cleared under it came
  // back before the next document and the ticket sign-in failed "You're already signed in" (REGRESSION-6 r3,
  // drill-sheet.spec). The page is idle here (the sign-in and the reset have settled their reads).
  await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => undefined);
  await page.goto("about:blank");
  await page.context().clearCookies();
  await signIn(page, email, "");
}

/**
 * A registered fixture user (letters A–S, the admin, a pool user) whose row says "not onboarded" (a fresh database:
 * the first sign-in just created it) is provisioned onboarded the way provision-test-users.ts does it (the row's
 * onboarding columns and the Clerk claims; `ensureUnentitledRow` creates pool rows onboarded too), then signed in
 * again so the session's token carries the new claims. A P4 persona leased afterwards writes its own onboarding state
 * over it. Throwaway users are refused: they walk the real onboarding (fresh-user fixture) or a spec provisions them
 * explicitly.
 *
 * A new sign-in, not refreshSessionClaims(): on WebKit the in-page getToken({skipCache}) right after a ticket sign-in
 * was answered 401 "signed_out" by Clerk's development FAPI once a run under the full suite's load (REGRESSION-6 r2
 * after a persona lease, r3 here: a pool user whose last persona was `onboarding-fresh`), failing the fixture (and its
 * teardown then hung to the test timeout). The ticket sign-in is the path every spec takes hundreds of times a run
 * (regression: webkit-claims-refresh-signed-out).
 */
async function provisionLetterOnboarded(page: Page, email: string): Promise<void> {
  const { roleOfEmail } = await import("./users");
  const role = roleOfEmail(email);
  if (role === null || role === "throwaway") {
    throw new Error(`${email} is not onboarded and is not a registered fixture user: use the fresh-user fixture`);
  }
  await markOnboardedForE2E(email);
  await signInFresh(page, email);
}

/** A local Postgres or the Neon dev branch: the only databases the sign-in fixtures write to. */
const provisioningHost = (host: string): boolean =>
  ["localhost", "127.0.0.1", "::1", "postgres"].includes(host) || /^ep-fancy-dust-b8b3dp81(-pooler)?\./.test(host);

/**
 * Stores the analytics choice of one E2E user on the account (`user_settings.consent`). Server events are sent only for
 * an account whose stored choice allows analytics (docs/native/BACKEND-COMPLIANCE.md C1), and the default consent cookie
 * is this browser's answer, not the account's. Written to the database, not through PUT /api/consent, whose burst limit
 * is per IP. Without a database of the run (a deployed site) it does nothing: the server sink is not there either.
 */
export async function storeAccountConsent(email: string, analytics: boolean): Promise<void> {
  const url = process.env.DIRECT_URL || process.env.DATABASE_URL;
  if (!url || !URL.canParse(url) || !provisioningHost(new URL(url).hostname)) return;
  const { PrismaClient } = await import("@repo/db");
  const db = new PrismaClient({ datasourceUrl: url });
  const consent = JSON.stringify({ v: 1, analytics, replay: analytics, marketing: false, at: new Date().toISOString(), source: "banner" });
  try {
    await db.$executeRaw`
      INSERT INTO user_settings ("userId", consent, "updatedAt")
      SELECT id, ${consent}::jsonb, (now() AT TIME ZONE 'UTC') FROM users WHERE lower(email) = lower(${email})
      ON CONFLICT ("userId") DO UPDATE SET consent = EXCLUDED.consent`;
  } finally {
    await db.$disconnect();
  }
}

/**
 * Marks one E2E user onboarded through the database and Clerk (provision-test-users `provisionOnboarded`): for the
 * letter users, and for the throwaway users of flows that need an onboarded account without walking onboarding
 * (tournament joiners). Guarded like the persona tool: a local Postgres or the Neon dev branch only.
 */
export async function markOnboardedForE2E(email: string): Promise<void> {
  const { PrismaClient } = await import("@repo/db");
  const { provisionOnboarded } = await import("../scripts/provision-test-users");
  const url = process.env.DIRECT_URL || process.env.DATABASE_URL;
  if (!url) throw new Error("DIRECT_URL / DATABASE_URL is not set: source apps/web/.env.test (never production)");
  const host = new URL(url).hostname;
  if (!provisioningHost(host)) {
    throw new Error(`refusing to provision onboarding columns on ${host}: only a local Postgres or the Neon dev branch`);
  }
  const db = new PrismaClient({ datasourceUrl: url });
  try {
    await provisionOnboarded(db, email);
  } finally {
    await db.$disconnect();
  }
}

/**
 * Linux WebKit (WPE/GTK, libsoup) refuses cookies with `Domain=localhost`, and
 * clerk-js writes `__client_uat` with exactly that domain on http://localhost
 * (its cookie-domain probe returns the bare hostname for localhost). The
 * host-only `__session` is stored and `__client_uat` is not, so Clerk's backend
 * sees "session token but no client_uat" and treats every fetch and RSC request
 * as signed out (`GET /api/me` → 401). Chromium and macOS WebKit accept the
 * domain cookie, and no real deployment is served from bare `localhost`, so
 * only the Linux CI runner is affected (sign-off D3).
 *
 * Test-only shim: on WebKit at http://localhost, `document.cookie` writes drop a
 * `Domain=localhost` attribute, so the cookie is stored host-only, which is what
 * Chromium effectively does. Clerk's own writes, refreshes and removals then
 * behave as they do in Chromium. (Adding a host-only `__client_uat` from the
 * test does not work: clerk-js deletes it on its next client update.)
 * Reproduced and verified in the Playwright 1.58.2 Linux image (FIX-B).
 */
export async function allowLocalhostDomainCookies(page: Page): Promise<void> {
  const context = page.context();
  if (context.browser()?.browserType().name() !== "webkit") return;
  if ((context as { __rcLocalhostCookieShim?: boolean }).__rcLocalhostCookieShim) return;
  (context as { __rcLocalhostCookieShim?: boolean }).__rcLocalhostCookieShim = true;
  await context.addInitScript(() => {
    if (location.hostname !== "localhost") return;
    const desc = Object.getOwnPropertyDescriptor(Document.prototype, "cookie");
    if (!desc?.get || !desc.set) return;
    const { get, set } = desc;
    Object.defineProperty(Document.prototype, "cookie", {
      configurable: true,
      enumerable: desc.enumerable,
      get() {
        return get.call(this);
      },
      set(value: string) {
        set.call(this, String(value).replace(/;\s*domain=\.?localhost\s*(?=;|$)/gi, ""));
      },
    });
  });
}

async function waitForClerk(page: Page): Promise<void> {
  const loaded = () =>
    page.waitForFunction(() => (window as unknown as { Clerk?: { loaded?: boolean } }).Clerk?.loaded === true, null, {
      timeout: 45_000,
    });
  try {
    await loaded();
  } catch {
    await page.reload({ waitUntil: "domcontentloaded", timeout: 60_000 });
    await loaded();
  }
}

export type SignInOptions = {
  /**
   * "letter" (default): a registered fixture user (letter, admin, pool) must be onboarded; a fresh row is
   * provisioned onboarded (above).
   * "as-is": leave the account's onboarding state alone (pool personas, the fresh-user fixture, tournament joiners
   * that call markOnboardedForE2E themselves).
   */
  onboarding?: "letter" | "as-is";
  /**
   * Where to go after the sign-in. Default: stay on the sign-in page (CLERK_PAGE; "/" before Phase 11) — every caller
   * navigates on itself; "as-is" users who are not onboarded stay wherever that leads.
   */
  landing?: string;
};

/**
 * Phase 11 (plan D2): on a NEXT_PUBLIC_PUBLIC_V3 build `/` is the static landing and loads no clerk-js, so the ticket
 * sign-in starts on /pricing, which mounts Clerk on every build (off: the root provider; on: the pricing layout's
 * AppProviders) and, unlike /sign-in, never navigates away by itself once the visitor is signed in.
 */
const CLERK_PAGE = "/pricing";

/** The project's baseURL, or undefined outside a test (global setup, scripts). */
function projectBaseURL(): string | undefined {
  try {
    return base.info().project.use.baseURL;
  } catch {
    return undefined;
  }
}

/**
 * Phase 11 (plan §12.0 X6, D6): on a NEXT_PUBLIC_CONSENT_BAR build every signed-in context gets the e2e default consent
 * cookie (analytics + error replay allowed), unless the spec set its own rc_consent first (the consent specs). Harmless
 * on switches-off builds, which never read the cookie.
 */
async function ensureConsentCookie(page: Page): Promise<void> {
  const context = page.context();
  if ((await context.cookies()).some((c) => c.name === "rc_consent")) return;
  await addDefaultConsentCookie(context, projectBaseURL());
}

export async function signIn(page: Page, email: string, password: string, opts: SignInOptions = {}) {
  await allowLocalhostDomainCookies(page);
  await setupClerkTestingToken({ page });
  await ensureConsentCookie(page);
  // Retry goto once — dev server may be compiling
  try {
    await page.goto(CLERK_PAGE, { timeout: 60_000, waitUntil: "domcontentloaded" });
  } catch {
    await page.waitForTimeout(2000);
    await page.goto(CLERK_PAGE, { timeout: 60_000, waitUntil: "domcontentloaded" });
  }
  // Ticket-based sign-in (a sign-in token minted with CLERK_SECRET_KEY). It
  // signs the test user in directly, so Clerk's Device Trust second factor
  // never interrupts automated runs. `password` stays in the signature for
  // callers that still pass it.
  void password;
  // @clerk/testing's signIn waits for window.Clerk with a short internal timeout; on a busy `next dev` or a cold
  // Vercel function the script can take longer, which failed the fixture now and then ("window.Clerk undefined",
  // FIX-B). Wait for it here with a real budget, reloading once if it never shows.
  await waitForClerk(page);
  const viewerReads = pendingViewerReads(page);
  await clerk.signIn({ page, emailAddress: email });

  // Make sure the users row exists (GET /api/me provisions it): far more reliable than waiting for UI redirects
  // under parallel load. A letter user whose fresh row is not onboarded is provisioned onboarded (no onboarding call).
  const viewer = await ensureViewer(page);
  // The account's own choice says what the browser's cookie says, so the server's events reach the sink (or do not).
  const cookie = (await page.context().cookies()).find((c) => c.name === "rc_consent");
  await storeAccountConsent(email, /^v1:1:/.test(cookie?.value ?? ""));
  if (!viewer.onboarded && (opts.onboarding ?? "letter") === "letter") await provisionLetterOnboarded(page, email);

  // A not-yet-onboarded letter user was sent to /onboarding by middleware before the provisioning: go on.
  const landing = opts.landing ?? "/";
  if (page.url().includes("/onboarding") && (opts.onboarding ?? "letter") === "letter") {
    await page.goto(landing, { timeout: 60_000, waitUntil: "domcontentloaded" });
  } else if (opts.landing && new URL(page.url()).pathname !== opts.landing) {
    // Without `landing` the page stays where the sign-in left it (CLERK_PAGE since Phase 11; `/` before): a member
    // sent on to "/" here would be redirected to /home and record a home view the spec did not make (home.spec T1).
    await page.goto(landing, { timeout: 60_000, waitUntil: "domcontentloaded" });
  }
  // The signed-in page reads the viewer (UserSync's GET /api/me). A spec that navigates on at once leaves the page
  // while that read is in flight, and WebKit logs the refused load as a page error ("…/api/me due to access control
  // checks."), failing the console guard of a test that did nothing wrong (regression: webkit-signin-me-abort).
  await viewerReads.settled();
}

/** The page surface pendingViewerReads uses (a Playwright Page; a fake in the unit test). */
export type ViewerReadsPage = Pick<Page, "on" | "off" | "waitForTimeout" | "evaluate" | "waitForLoadState">;

/** How long the page must make no viewer read before it counts as settled (UserSync starts its read in the effect pass after Clerk loads). */
export const VIEWER_QUIET_MS = 750;
/** How long a production build's service-worker registration may take to show up (SW_LOAD_FALLBACK_MS 4 s + the register call). */
export const SW_SETTLE_MS = 8_000;

/** A production build registers /sw.js on every page (`next dev` never does): CI, E2E_WEB_BUILD=1, a deployed site. */
export function registersServiceWorker(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(env.CI) || env.E2E_WEB_BUILD === "1" || Boolean(env.E2E_BASE_URL);
}

/** The running project blocks service workers (the devices config): no registration will ever show up. */
function serviceWorkersBlocked(): boolean {
  try {
    return base.info().project.use.serviceWorkers === "block";
  } catch {
    return false; // outside a test (global setup, scripts)
  }
}

/**
 * Tracks the page's GET /api/me reads (or the `paths` given); `settled()` waits (≤ 15 s) until none is in flight and none
 * started for VIEWER_QUIET_MS, then (production builds) until the page's service-worker registration exists, then stops
 * tracking.
 *
 * WebKit logs a load that a page being left had started, or starts, as a page error ("…/api/me due to access control
 * checks.", "…/sw.js due to access control checks."), whether or not the app handles it. A sign-in on `/` followed at
 * once by the spec's next `goto` left both behind now and then: the viewer read UserSync starts once Clerk reports the
 * session (it can begin after the reads this helper had seen were done), and the registration a production build starts
 * at `load` (regression: webkit-signin-late-reads; webkit-iphone connected.spec and friend-full on the r5 build).
 *
 * `settled(ms, { quiet: true })` first lets the whole page go quiet (`networkidle`, ≤ 10 s): after the P4 lease's
 * claims refresh the page's read starts a moment later (UserSync / qk.me, once Clerk has the new token) and Clerk's own
 * FAPI fetches were cut and reported the same way (lichess.spec on Linux WebKit, about 1 run in 15; regression:
 * webkit-lease-me-cut). The app cannot avoid that report: WebKit cuts the loads before the old document sees
 * `beforeunload` or `pagehide` (aborting the reads from those events was tried and changed nothing, 6 of 30 runs still
 * failed). Only the P4 lease asks for it: signIn's callers continue as soon as the viewer reads are quiet
 * (in-game-auth.spec reads a 3 s chip on another page right after; a networkidle wait there hid it).
 *
 * App Router payload requests (`?_rsc=`) are tracked whatever `paths` says: when a spec leaves a page while a soft
 * navigation's payload is still streaming, WebKit fails the stream with "TypeError: Load failed", React throws it into
 * the route's error boundary, and Next's onCaughtError logs it with a bare console.error (an `?_rsc` fetch cut before
 * its answer is the separate, excused "Failed to fetch RSC payload … TypeError: Load failed"). Reproduced by holding the
 * second half of a soft navigation's payload in a proxy and leaving: WebKit logs exactly "TypeError: Load failed" from
 * Next's onCaughtError, with app/error.tsx rendered (regression: webkit-rsc-stream-cut, CI 43653740138 connected.spec,
 * the page on /onboarding/plan after the lease's claims refresh).
 *
 * `paths`: a page's own reads of the same kind, for a spec that leaves the page right after causing them: the Train hub
 * refetches today's plan and the badges when the tab comes back into view (day-rollover.spec; regression:
 * webkit-train-today-cut, "…/api/train/today due to access control checks." on WebKit).
 */
export function pendingViewerReads(page: ViewerReadsPage, opts: { swRegistration?: boolean; paths?: readonly string[] } = {}) {
  const pending = new Set<Request>();
  let lastActivity = Date.now();
  const paths = new Set(opts.paths ?? ["/api/me"]);
  // App Router payloads (`?_rsc=`: a soft navigation, a refresh, a prefetch) count as reads too: a navigation whose
  // payload was still streaming when the spec left the page threw WebKit's "TypeError: Load failed" into the error
  // boundary that Next then logs bare with console.error (connected.spec after the P4 lease's claims refresh, on
  // /onboarding/plan; regression: webkit-rsc-stream-cut).
  const isMe = (r: Request) => {
    const u = new URL(r.url());
    return paths.has(u.pathname) || u.searchParams.has("_rsc");
  };
  const onRequest = (r: Request) => {
    if (!isMe(r)) return;
    pending.add(r);
    lastActivity = Date.now();
  };
  const onDone = (r: Request) => {
    if (!pending.delete(r)) return;
    lastActivity = Date.now();
  };
  page.on("request", onRequest);
  page.on("requestfinished", onDone);
  page.on("requestfailed", onDone);
  const swRegistration = opts.swRegistration ?? (registersServiceWorker() && !serviceWorkersBlocked());
  return {
    async settled(timeoutMs = 15_000, opts: { quiet?: boolean } = {}) {
      const until = Date.now() + timeoutMs;
      try {
        if (opts.quiet) await page.waitForLoadState("networkidle", { timeout: 10_000 }).catch(() => undefined);
        while (Date.now() < until && (pending.size > 0 || Date.now() - lastActivity < VIEWER_QUIET_MS)) await page.waitForTimeout(50);
        if (swRegistration) {
          const swUntil = Math.min(until, Date.now() + SW_SETTLE_MS);
          while (Date.now() < swUntil) {
            const registered = await page
              .evaluate(async () => ("serviceWorker" in navigator ? Boolean(await navigator.serviceWorker.getRegistration()) : true))
              .catch(() => true);
            if (registered) break;
            await page.waitForTimeout(100);
          }
        }
      } finally {
        page.off("request", onRequest);
        page.off("requestfinished", onDone);
        page.off("requestfailed", onDone);
      }
    },
  };
}

function playerFixture(envKey: string) {
  return async ({ browser }: { browser: Browser }, use: (r: PlayerFixture) => Promise<void>) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await signIn(page, process.env[`E2E_USER_${envKey}_EMAIL`]!, process.env[`E2E_USER_${envKey}_PASSWORD`]!);
    await use({ context, page });
    await context.close();
  };
}

export const test = base.extend<AuthFixtures>({
  nonMemberPage: async ({ page }, use) => {
    test.skip(!process.env.E2E_USER_R_EMAIL, "E2E_USER_R (non-member) not provisioned");
    await signIn(page, process.env.E2E_USER_R_EMAIL!, process.env.E2E_USER_R_PASSWORD!);
    await use(page);
  },
  authedPage: async ({ page }, use) => {
    await signIn(page, process.env.E2E_USER_A_EMAIL!, process.env.E2E_USER_A_PASSWORD!);
    await use(page);
  },

  playerA: playerFixture("A"),
  playerB: playerFixture("B"),
  playerC: playerFixture("C"),
  playerD: playerFixture("D"),
  playerE: playerFixture("E"),
  playerF: playerFixture("F"),
  playerG: playerFixture("G"),
  playerH: playerFixture("H"),
  playerI: playerFixture("I"),
  playerJ: playerFixture("J"),
  playerK: playerFixture("K"),
  playerL: playerFixture("L"),
  playerM: playerFixture("M"),
  playerN: playerFixture("N"),
  playerO: playerFixture("O"),
  playerP: playerFixture("P"),
});

export { expect } from "@playwright/test";

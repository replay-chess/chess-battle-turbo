// Request budgets of the P5 screens (phase-05 plan §12.4 `request-budget.spec.ts`, §9.6 "First paint requests",
// "Invocations for a 10-item drill"; cdl §2, opt §2.4). @p5
//
//   first paint   shared member A (asserts request counts only, writes nothing): /home, /train and /train/bank render
//                 from the RSC seed: no `/api/*` read while the page loads and settles. The hub may send its one
//                 silent `PATCH /api/train/prefs` when the browser's zone differs from the stored one (§5.3 W8); the
//                 contexts here use the member's stored zone (UTC), so none is expected either.
//   a 10-item drill  leased `bank-member`, an explicit 10-card drill solved first try: from opening the runner to its
//                 done block the app makes at most 5 function invocations (the page render, ≤ 3 attempt batches, the
//                 end call); no `/api` read at all.
//
// P6 (phase-06 plan §12.4 `request-budget.spec.ts` "the weakness step", §5.7, §9.3, §9.4): the leased `weak-member`
// (54 real CC0 games graded by the e2e worker, its READY profile): 0 `/api/*` reads during the first paint of
// /train/weakness, at most one POST per view (TR-13, the profile seen once), and its RSC flight ≤ 12 KB. @p6
import type { Page, Request } from "@playwright/test";
import { DEVICES, expect, gotoOk, itemsById, poolUserEmail, serverClock, sessionPayload, solveAndGradeAll, test, trainDb, waitForSession } from "./weakness/_lib/weakness";
import { poolSlot } from "../fixtures/users";

// The drill leases `bank-member`, which bank.spec.ts also leases: both files run serially.
test.describe.configure({ mode: "serial" });
test.use({ ...DEVICES["desktop-1440"], timezoneId: "UTC" });

/** Phase 11's maintenance-notice read on mount (plan §5.2 S20): one public, CDN-cached GET per (app) page load. */
const NOTICE_READ = "/api/system/notice";

/** App requests that run a server function: documents, RSC payloads and /api (not static assets, not third parties). */
function isInvocation(r: Request, origin: string): boolean {
  const u = new URL(r.url());
  if (u.origin !== origin) return false;
  if (u.pathname.startsWith("/_next/static") || u.pathname.startsWith("/_next/image") || /\.(js|css|png|svg|woff2?|ico|json|webmanifest)$/.test(u.pathname)) return false;
  // A router prefetch of the shell's nav links is the shell's cost on every page (P1), not the drill's: counted apart.
  if (r.headers()["next-router-prefetch"] === "1") return false;
  // So is the (app) layout's maintenance-notice read on mount (P11 §5.2 S20; FIX-1): a public, CDN-cached GET.
  if (u.pathname === NOTICE_READ) return false;
  return r.resourceType() === "document" || u.pathname.startsWith("/api/") || r.headers()["rsc"] === "1" || u.searchParams.has("_rsc");
}

async function settle(page: Page): Promise<void> {
  await page.waitForLoadState("load");
  await page.waitForTimeout(2_500);
}

test.describe("P5 request budgets", { tag: ["@p5"] }, () => {
  test("0 /api reads at first paint of /home, /train and /train/bank", async ({ member, page }) => {
    test.setTimeout(300_000);
    await member("A");
    for (const [path, ready] of [
      ["/home", '[data-testid="home"][data-state]'],
      ["/train", '[data-testid="train-hub"]:not([data-state="loading"])'],
      ["/train/bank", '[data-testid="train-bank"][data-state]'],
    ] as const) {
      await test.step(path, async () => {
        const api: string[] = [];
        const onReq = (r: Request) => {
          const u = new URL(r.url());
          if (u.pathname.startsWith("/api/") && u.pathname !== "/api/socket-token" && r.method() === "GET") api.push(u.pathname);
        };
        page.on("request", onReq);
        await gotoOk(page, path);
        await expect(page.locator(ready).first()).toBeVisible({ timeout: 120_000 });
        await settle(page);
        page.off("request", onReq);
        // Phase 11 (plan §5.2 S20; FIX-1): the (app) layout's notice sync reads GET /api/system/notice once on mount (a
        // public, CDN-cached read, not the page's data); anything else is still a seeding miss.
        expect(
          api.filter((p) => p === NOTICE_READ).length,
          `${path}: at most one notice read`,
        ).toBeLessThanOrEqual(1);
        expect(
          api.filter((p) => p !== NOTICE_READ),
          `${path}: the first paint is seeded`,
        ).toEqual([]);
      });
    }
  });

  // §9.4 "RSC flight for /train, /home ≤ 12 KB" (FIX-1: asserted). A client navigation between the two fetches the
  // route's own flight (the shared (app) layout is not resent): DTOs only, never Prisma rows. The flight is read through
  // a route (the browser keeps no body of a streamed RSC response), so service workers are blocked for this test.
  test.describe(() => {
    test.use({ serviceWorkers: "block" });
    test("the RSC flight of /train and /home is ≤ 12 KB", async ({ member, page, baseURL }) => {
      test.setTimeout(300_000);
      await member("A");
      const origin = new URL(baseURL!).origin;
      const sizes = new Map<string, number>();
      await page.route(
        (url) => url.origin === origin && (url.pathname === "/train" || url.pathname === "/home") && url.searchParams.has("_rsc"),
        async (route) => {
          const req = route.request();
          if (req.headers()["rsc"] !== "1" || req.headers()["next-router-prefetch"] === "1") return route.continue();
          const res = await route.fetch();
          const body = await res.body();
          sizes.set(new URL(req.url()).pathname, body.length);
          await route.fulfill({ response: res, body });
        },
      );
      // By href, not by name: a destination's accessible name carries its badge ("Train , new weakness profile" while
      // P6's lights-up is unseen; verify-2 correctness 6), which an exact name never matched.
      const flight = async (from: string, to: string, ready: string): Promise<number> => {
        await gotoOk(page, from);
        await settle(page);
        sizes.delete(to);
        await page.getByRole("navigation").locator(`a[href="${to}"]`).filter({ visible: true }).first().click();
        await expect(page.locator(ready).first()).toBeVisible({ timeout: 120_000 });
        await expect.poll(() => sizes.get(to) ?? 0, { timeout: 60_000, message: `${to}: its RSC flight was fetched` }).toBeGreaterThan(0);
        return sizes.get(to)!;
      };
      const train = await flight("/home", "/train", '[data-testid="train-hub"]:not([data-state="loading"])');
      expect(train, `/train flight ${train} B`).toBeLessThanOrEqual(12 * 1024);
      const home = await flight("/train", "/home", '[data-testid="home"][data-state]');
      expect(home, `/home flight ${home} B`).toBeLessThanOrEqual(12 * 1024);
      test.info().annotations.push({ type: "rsc-flight", description: `/train ${train} B, /home ${home} B` });
    });
  });

  // fix-r6 (2026-12-17): a graded bank card is sent at once (lib/offline/outbox.ts noteEnqueued `now`), so the
  // next page reads the new rating and counts; the outbox no longer waits for 3 cards or 4 s. The budget is therefore
  // the page plus one W1 flush per card, and still no read.
  test("a 10-item drill costs at most 11 function invocations (the page and one flush per graded card)", async ({ persona, page, reviewDb, baseURL }, testInfo) => {
    test.setTimeout(420_000);
    await persona("bank-member");
    const db = trainDb(reviewDb);
    const userId = await db.userId(poolUserEmail(testInfo));
    const keys = (await db.raw.$queryRaw<{ k: string }[]>`
      SELECT "itemKey" AS k FROM training_cards WHERE "userId" = ${userId} AND deck = 'BANK' ORDER BY id LIMIT 10`).map((r) => r.k);
    expect(keys).toHaveLength(10);

    const origin = new URL(baseURL!).origin;
    const calls: string[] = [];
    page.on("request", (r) => {
      if (isInvocation(r, origin)) calls.push(`${r.method()} ${new URL(r.url()).pathname}`);
    });
    await gotoOk(page, `/train/bank/session?cards=${keys.join(",")}`);
    const ref = await waitForSession(page);
    // The test's own payload read is not the app's: drop it from the count.
    const payload = await sessionPayload(page.request, ref);
    expect(payload.items).toHaveLength(10);
    expect(await solveAndGradeAll(page, itemsById(payload), 10)).toBe(10);
    await expect(page.getByTestId("trainer-done").filter({ visible: true })).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => db.attemptsOfSession(ref), { timeout: 30_000 }).toBe(10);
    await page.waitForTimeout(2_000);
    const reads = calls.filter((c) => c.startsWith("GET /api/"));
    expect(reads, "no /api read during the drill").toEqual([]);
    expect(calls.length, `function invocations: ${calls.join(", ")}`).toBeLessThanOrEqual(11);
    testInfo.annotations.push({ type: "invocations", description: calls.join(", ") });
  });

  // regression (P8 FIX-3): the first-paint test above failed only between 00:00 and 04:00 UTC, when letter A's open
  // training day had been opened in UTC and A's stored zone was Asia/Calcutta: the server pins the day to the zone it
  // began in until it ends, the hub recomputed the day in the new zone, judged the seeded plan stale and refetched it on
  // every mount and focus. This case builds that state at a fixed server instant (`serverClock`), so it runs the same at
  // any hour: a day opened in New York at 21:15 EDT Friday, the zone moved to Asia/Calcutta (06:45 IST Saturday, the
  // next training day there), then the first paint of /train.
  test("/train first paint on a day pinned by a zone change: 0 /api reads", { tag: ["@local-only"] }, async ({ member, page, baseURL }, testInfo) => {
    test.setTimeout(300_000);
    const email = poolUserEmail(testInfo);
    await member(email);
    const t0 = new Date("2026-10-31T01:15:00Z");
    const { resetPersona } = await import("../../scripts/dev/personas");
    await resetPersona(String(poolSlot(testInfo.parallelIndex, 0)), "day-rollover", { now: t0, log: () => undefined });
    const clock = await serverClock(page, baseURL!);
    const ready = '[data-testid="train-hub"]:not([data-state="loading"])';
    clock.set(t0);
    await gotoOk(page, "/train");
    await expect(page.locator(ready).first()).toBeVisible({ timeout: 120_000 });
    await expect(page.getByTestId("train-header")).toContainText("Friday");
    // The hub is visible before the page has hydrated: its own notice read can still be to come, and was then counted
    // with the next page's (CI run 53246538382: 2 notice reads).
    await settle(page);
    const patched = await page.evaluate(async () => {
      const r = await fetch("/api/train/prefs", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ timeZone: "Asia/Calcutta" }) });
      return r.status;
    });
    expect(patched, "PATCH /api/train/prefs").toBe(200);

    clock.set(new Date(t0.getTime() + 5 * 60_000));
    const api: string[] = [];
    const onReq = (r: Request) => {
      const u = new URL(r.url());
      if (u.pathname.startsWith("/api/") && u.pathname !== "/api/socket-token" && r.method() === "GET") api.push(u.pathname);
    };
    page.on("request", onReq);
    await gotoOk(page, "/train");
    await expect(page.locator(ready).first()).toBeVisible({ timeout: 120_000 });
    // The server kept Friday (New York's day, until 04:00 EDT); in Asia/Calcutta it is already Saturday's day.
    await expect(page.getByTestId("train-header")).toContainText("Friday");
    await settle(page);
    page.off("request", onReq);
    // Phase 11's notice read on mount, as in the first-paint test above (the base's FIX-1 exempted it there only).
    expect(api.filter((p) => p === NOTICE_READ).length, "/train: at most one notice read").toBeLessThanOrEqual(1);
    expect(
      api.filter((p) => p !== NOTICE_READ),
      "/train: the first paint is seeded, the pinned day is today's",
    ).toEqual([]);
  });
});

test.describe("P6 request budgets", { tag: ["@p6"] }, () => {
  test.use({ serviceWorkers: "block" });

  test("/train/weakness: 0 /api reads at first paint, ≤ 1 POST per view, RSC flight ≤ 12 KB", async ({ weak, page, baseURL }) => {
    test.setTimeout(600_000);
    await weak("weak-member");
    const origin = new URL(baseURL!).origin;
    const reads: string[] = [];
    const posts: string[] = [];
    const onReq = (r: Request) => {
      const u = new URL(r.url());
      if (u.origin !== origin || !u.pathname.startsWith("/api/") || u.pathname === "/api/socket-token") return;
      if (r.method() === "GET") reads.push(u.pathname);
      else posts.push(`${r.method()} ${u.pathname}`);
    };
    page.on("request", onReq);
    await gotoOk(page, "/train/weakness");
    await expect(page.locator('[data-testid="weakness"][data-status="ready"]')).toBeVisible({ timeout: 120_000 });
    await settle(page);
    page.off("request", onReq);
    expect(reads.filter((p) => p === NOTICE_READ).length, "at most one notice read (P11 §5.2)").toBeLessThanOrEqual(1);
    expect(
      reads.filter((p) => p !== NOTICE_READ),
      "the first paint is seeded",
    ).toEqual([]);
    expect(posts.length, `≤ 1 POST per view: ${posts.join(", ")}`).toBeLessThanOrEqual(1);
    for (const p of posts) expect(p).toBe("POST /api/train/weakness/seen");

    let flight = 0;
    await page.route(
      (url) => url.origin === origin && url.pathname === "/train/weakness" && url.searchParams.has("_rsc"),
      async (route) => {
        const req = route.request();
        if (req.headers()["rsc"] !== "1" || req.headers()["next-router-prefetch"] === "1") return route.continue();
        const res = await route.fetch();
        const body = await res.body();
        flight = body.length;
        await route.fulfill({ response: res, body });
      },
    );
    await gotoOk(page, "/train");
    await settle(page);
    await page.getByTestId("nav-item-weakness").click();
    await expect(page.locator('[data-testid="weakness"][data-status="ready"]')).toBeVisible({ timeout: 120_000 });
    await expect.poll(() => flight, { timeout: 60_000, message: "/train/weakness: its RSC flight was fetched" }).toBeGreaterThan(0);
    expect(flight, `/train/weakness flight ${flight} B`).toBeLessThanOrEqual(12 * 1024);
    test.info().annotations.push({ type: "rsc-flight", description: `/train/weakness ${flight} B` });
  });
});

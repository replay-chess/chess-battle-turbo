// Request budgets of the P10 pages (phase-10 plan §12.5 `request-budget.spec.ts` "extend P1's", §5.7 "First-paint
// request budget", §9.6). Kept in the account folder (not P5/P6's request-budget.spec.ts) so the parallel phase
// branches never edit one shared spec. Hard loads, each settled 2.5 s after `load`:
//   - `/@{u}` (own profile), `/settings/board`: no `/api/*` read before `load`; all of the page's reads ≤ 3;
//   - `/settings/membership`: the only read before `load` may be `GET /api/billing/details` (the billing card, the
//     one provider-backed read); the plan card is painted from the RSC with no provider call (the upstream mock's
//     request log shows no subscription read for the view);
//   - none of the three pages GETs the legacy provider-backed routes (`/api/subscription`, `/api/customer-portal`).
// Not counted, as in request-budget.spec.ts: P11's notice read (`/api/system/notice`, public and CDN-cached) and the
// socket token. Members are pool users leased to P10 personas (rows written by the persona writers).
import { mergeTests, type Page, type Request } from "@playwright/test";
import { expect, signIn, signInFresh, test as authTest } from "../../fixtures/auth";
import { withE2eDb } from "../../fixtures/db";
import { test as leaseTest } from "../../fixtures/lease";
import { upstream } from "../../mocks/upstream-client";
import { userRowByEmail } from "./_profile";
import { P10 } from "./_settings";

const test = mergeTests(authTest, leaseTest);
test.describe.configure({ mode: "serial" });

const NOT_COUNTED = new Set(["/api/system/notice", "/api/socket-token"]);
const PROVIDER_BACKED_LEGACY = ["/api/subscription", "/api/customer-portal"];

type Seen = { path: string; method: string; beforeLoad: boolean };

/** Hard-loads `path`, waits for `ready`, settles, and returns the app's `/api/*` requests (method, before `load`). */
async function load(page: Page, path: string, ready: string): Promise<Seen[]> {
  const seen: Seen[] = [];
  let loaded = false;
  const origin = new URL(page.url()).origin;
  const onReq = (r: Request) => {
    const u = new URL(r.url());
    if (u.origin !== origin || !u.pathname.startsWith("/api/") || NOT_COUNTED.has(u.pathname)) return;
    seen.push({ path: u.pathname, method: r.method(), beforeLoad: !loaded });
  };
  page.on("request", onReq);
  await page.goto(path, { waitUntil: "load" });
  loaded = true;
  await expect(page.locator(ready).first()).toBeVisible({ timeout: 60_000 });
  await page.waitForTimeout(2_500);
  page.off("request", onReq);
  return seen;
}

function legacyProviderGets(seen: Seen[]): Seen[] {
  return seen.filter((s) => s.method === "GET" && PROVIDER_BACKED_LEGACY.some((p) => s.path === p || s.path.startsWith(`${p}/`)));
}

test.describe("P10 request budgets", { tag: [P10, "@local-only"] }, () => {
  test("first paint of /@{u}, /settings/board and /settings/membership", async ({ page, leasePersona }) => {
    test.setTimeout(240_000);
    const me = await leasePersona("p10-profile");
    const row = await userRowByEmail(me.email);
    await signIn(page, me.email, "", { landing: "/settings/board" });

    const profile = await load(page, `/@${row!.username}`, '[data-testid="profile"]');
    expect(profile.filter((s) => s.beforeLoad), "/@u: the first paint is seeded by the RSC").toEqual([]);
    expect(profile.length, `/@u: ${profile.map((s) => `${s.method} ${s.path}`).join(", ")}`).toBeLessThanOrEqual(3);
    expect(legacyProviderGets(profile)).toEqual([]);

    const board = await load(page, "/settings/board", '[data-testid="settings-shell"]');
    expect(board.filter((s) => s.beforeLoad), "/settings/board: the first paint is seeded").toEqual([]);
    expect(board.length, `/settings/board: ${board.map((s) => `${s.method} ${s.path}`).join(", ")}`).toBeLessThanOrEqual(3);
    expect(legacyProviderGets(board)).toEqual([]);

    const paid = await leasePersona("p10-paid-monthly", 1);
    await signInFresh(page, paid.email);
    const before = (await upstream.state()).requests.length;
    const membership = await load(page, "/settings/membership", '[data-testid="mb-plan"]');
    const early = membership.filter((s) => s.beforeLoad).map((s) => `${s.method} ${s.path}`);
    expect(early.filter((x) => x !== "GET /api/billing/details"), "/settings/membership: only the billing card reads before load").toEqual([]);
    expect(membership.length, `/settings/membership: ${membership.map((s) => `${s.method} ${s.path}`).join(", ")}`).toBeLessThanOrEqual(3);
    expect(legacyProviderGets(membership)).toEqual([]);
    // This member's subscription only: the billing fake is shared by the run, and another worker's membership spec reads
    // its own subscription meanwhile (CI run 53001453692: a GET of another member's subscription counted here).
    const subscriptionId = (
      await withE2eDb((db) => db.$queryRawUnsafe<{ id: string | null }[]>(`SELECT "subscriptionId" AS id FROM users WHERE lower(email) = lower($1)`, paid.email))
    )[0]?.id;
    expect(subscriptionId, "p10-paid-monthly has a subscription").toBeTruthy();
    const subscriptionReads = (await upstream.state()).requests
      .slice(before)
      .filter((q) => q.provider === "billing" && /\/subscriptions/.test(q.path) && (q.path.includes(subscriptionId!) || q.path.includes(encodeURIComponent(subscriptionId!))));
    expect(subscriptionReads, "the plan card makes no provider call").toEqual([]);
  });
});

// Admin access (phase-12 plan §12.3 `admin/access.spec.ts` @smoke, §4.9, §11.1, §11.2; owner test step 1, second
// half). With `admin-v3` on (every e2e server):
//   - a member (shared user A, DB role USER) sees "You need admin access" in place on /admin and on every v3 admin page,
//     with `noindex`, and no admin data; the admin APIs answer 403 `forbidden`;
//   - signed out: /admin goes to sign-in with the return path; the APIs answer 401 `unauthorized`;
//   - the leased admin (`p12-admin`, local role ADMIN, Clerk claim USER) gets the v3 shell and its nav; the legacy
//     /admin/chess-positions URL lands on /admin/positions.
// The admin `forbidden` state of the V4Admin board is the member view here. Data: rc-p12 `replay` (users A and pool
// user 01-04 leased to p12-admin).
import { expect, openAdmin, P12, signInAdmin, test } from "./_admin";

test.describe.configure({ mode: "serial" });

const ADMIN_PAGES = ["/admin", "/admin/positions", "/admin/legends", "/admin/reports"] as const;
const ADMIN_APIS: readonly [string, string, unknown?][] = [
  ["GET", "/api/admin/metrics"],
  ["GET", "/api/admin/health"],
  ["GET", "/api/admin/activity"],
  ["GET", "/api/admin/positions"],
  ["POST", "/api/admin/positions", {}],
  ["PATCH", "/api/admin/positions/cnotarealrow0000000000000000", { blurb: "x" }],
  ["DELETE", "/api/admin/positions/cnotarealrow0000000000000000"],
  ["GET", "/api/admin/legends"],
  ["POST", "/api/admin/legends", { name: "Nobody Here", era: "Modern", bio: "x" }],
  ["PATCH", "/api/admin/legends/cnotarealrow0000000000000000", { bio: "x" }],
  ["POST", "/api/admin/uploads", { kind: "legend-portrait", legendRef: "cnotarealrow0000000000000000", contentType: "image/jpeg", bytes: 1000, width: 512, height: 512 }],
  ["GET", "/api/admin/reports?status=open"],
  ["POST", "/api/admin/reports/cnotarealrow0000000000000000/resolve", { action: "dismiss" }],
  ["POST", "/api/admin/users/cnotarealrow0000000000000000/suspend", { suspended: true, reason: "x" }],
];

test.describe("admin access", { tag: [P12, "@smoke", "@state:V4Admin.forbidden"] }, () => {
  test("a member sees the forbidden view on every admin page; the APIs answer 403", async ({ authedPage: page }) => {
    test.setTimeout(180_000);
    for (const path of ADMIN_PAGES) {
      const res = await page.goto(path, { waitUntil: "domcontentloaded", timeout: 60_000 });
      expect(res?.status(), `${path} renders in place`).toBe(200);
      const view = page.getByTestId("admin-forbidden");
      await expect(view).toBeVisible({ timeout: 60_000 });
      await expect(view.getByRole("heading", { name: "You need admin access" })).toBeVisible();
      await expect(view).toContainText("Ask an owner to make you an admin.");
      await expect(view.getByRole("link", { name: "Back to the App" })).toHaveAttribute("href", "/home");
      await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
      // fix-r16 item 4: no admin chrome either (the nav listed Dashboard, Positions, Legends, Tournaments, Reports).
      await expect(page.getByTestId("admin-shell")).toHaveCount(0);
      await expect(page.getByRole("navigation", { name: /admin/i })).toHaveCount(0);
      // No admin data reaches a member.
      await expect(page.getByTestId("admin-tiles")).toHaveCount(0);
      await expect(page.getByTestId("positions-table")).toHaveCount(0);
      await expect(page.getByTestId("legends-table")).toHaveCount(0);
      await expect(page.getByTestId("reports-table")).toHaveCount(0);
    }
    for (const [method, url, body] of ADMIN_APIS) {
      const res = await page.request.fetch(url, { method, ...(body !== undefined ? { data: body } : {}), failOnStatusCode: false });
      expect(res.status(), `${method} ${url} as a member`).toBe(403);
      expect((await res.json()).error.code).toBe("forbidden");
    }
  });

  test("signed out: /admin goes to sign-in and back; the APIs answer 401", async ({ page }) => {
    await page.goto("/admin/positions", { waitUntil: "domcontentloaded", timeout: 60_000 });
    await expect(page).toHaveURL(/\/sign-in\?/, { timeout: 60_000 });
    expect(decodeURIComponent(page.url())).toContain("/admin/positions");
    for (const [method, url, body] of ADMIN_APIS) {
      const res = await page.request.fetch(url, { method, ...(body !== undefined ? { data: body } : {}), failOnStatusCode: false });
      expect(res.status(), `${method} ${url} signed out`).toBe(401);
      expect((await res.json()).error.code).toBe("unauthorized");
    }
  });

  test("the admin gets the v3 shell; the legacy positions URL lands on /admin/positions", async ({ page, leasePersona }) => {
    test.setTimeout(180_000);
    await signInAdmin(page, leasePersona);
    await openAdmin(page, "/admin");
    const nav = page.getByTestId("admin-nav");
    for (const name of ["Dashboard", "Positions", "Legends", "Tournaments", "Reports", "Back to the app"]) {
      await expect(nav.getByRole("link", { name })).toBeVisible();
    }
    await expect(nav.getByRole("link", { name: "Dashboard" })).toHaveAttribute("aria-current", "page");
    await expect(page.getByTestId("admin-forbidden")).toHaveCount(0);
    await expect(page.getByTestId("admin-tiles")).toBeVisible();
    await page.goto("/admin/chess-positions", { waitUntil: "domcontentloaded", timeout: 60_000 });
    await expect(page).toHaveURL(/\/admin\/positions$/, { timeout: 60_000 });
    await expect(page.getByTestId("positions-table")).toBeVisible({ timeout: 60_000 });
    const metrics = await page.request.get("/api/admin/metrics");
    expect(metrics.status()).toBe(200);
    expect(metrics.headers()["cache-control"]).toContain("no-store");
  });
});

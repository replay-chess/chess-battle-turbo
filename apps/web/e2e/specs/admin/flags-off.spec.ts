// `admin-v3` off (phase-12 plan §7.10; interface check D-A, D-B; build plan P12-G1 "flags off: /admin is today's
// page"). Runs only in the `flags-off` project (its own server with FLAGS_OVERRIDE …,admin-v3:off; playwright.config.ts
// FLAGS_OFF_SPECS matches every `flags-off.spec.ts`):
//   - the admin (leased `p12-admin`, local role ADMIN) gets today's pages: the legacy dashboard, the legacy positions
//     editor at /admin/chess-positions (no redirect), the legacy legends page, and (P12-G2) the legacy tournaments list
//     and /admin/tournaments/create (no redirect to /new); no v3 shell;
//   - the new URLs /admin/positions, /admin/reports, /admin/tournaments/new and /admin/tournaments/<slug>/edit answer
//     404, and the v3 admin APIs 404 for the admin;
//   - a member (shared user A) is sent away from /admin by today's admin layout.
// Data: rc-p12 `replay`.
import { expect, P12, signInAdmin, test } from "./_admin";

test.describe.configure({ mode: "serial" });

test.describe("admin-v3 off", { tag: [P12] }, () => {
  test("the admin gets today's console; the new URLs and APIs are 404", async ({ page, leasePersona }) => {
    test.setTimeout(240_000);
    await signInAdmin(page, leasePersona, "/admin");
    // Today's pages, read as the signed-in admin's documents (their legacy client code, e.g. the marketing Navbar's
    // signed-in branch, is exactly the base's and is not exercised here).
    for (const [url, heading] of [
      ["/admin", "Dashboard"],
      ["/admin/chess-positions", "Chess Positions"],
      ["/admin/legends", "Manage Legends"],
      ["/admin/tournaments", "Tournaments"],
      ["/admin/tournaments/create", "Create Tournament"],
    ] as const) {
      const res = await page.request.get(url, { maxRedirects: 0, timeout: 120_000 });
      expect(res.status(), `${url} is served in place (no redirect)`).toBe(200);
      const html = await res.text();
      expect(html, `${url}: today's page`).toMatch(new RegExp(`<h1[^>]*>${heading}</h1>`));
      expect(html, `${url}: no v3 shell`).not.toContain('data-testid="admin-shell"');
    }
    for (const url of ["/admin/positions", "/admin/reports", "/admin/tournaments/new", "/admin/tournaments/sunday-fischer-cup-4yp/edit"]) {
      const res = await page.request.get(url, { maxRedirects: 0, failOnStatusCode: false, timeout: 120_000 });
      expect(res.status(), `${url} is not served`).toBe(404);
    }
    for (const url of ["/api/admin/metrics", "/api/admin/positions", "/api/admin/reports?status=open", "/api/admin/tournaments"]) {
      const res = await page.request.get(url, { failOnStatusCode: false });
      expect(res.status(), `${url} with admin-v3 off`).toBe(404);
    }
  });

  test("a member is sent home by today's layout", async ({ authedPage: page }) => {
    await page.goto("/admin", { waitUntil: "domcontentloaded", timeout: 120_000 });
    // Today's layout redirects to "/", which sends a signed-in member on to their start page.
    await expect(page).not.toHaveURL(/\/admin/, { timeout: 120_000 });
    await expect(page.getByTestId("admin-forbidden")).toHaveCount(0);
  });
});

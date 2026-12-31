// Account area access rules (phase-10 plan §11.1 access matrix, §11.2, §12.5 account-authz, D14). Non-member R
// (read-only shared letter; nothing is written): the member-only review batch answers 402 `subscription_required`;
// Settings › Account opens (it is where non-members land: `/settings/board` sends R there); the Account APIs answer
// R's own data. Guest: `/settings/account` → sign-in with `redirect_url`; every account API → 401. Every WP5 test hook
// answers 404 without `x-e2e-token` (signed in or not). Data: letter R and a signed-out context, rc-p10-dev-pg.
// Not covered here: R's `/@R` page (shared letters get no username until the owner runs backfill B8 on their rows).
import { expect, test } from "../../fixtures/auth";
import { P10 } from "./_account";

const ACCOUNT_APIS: { method: "get" | "post" | "patch" | "delete"; path: string; data?: unknown }[] = [
  { method: "get", path: "/api/me/preferences" },
  { method: "get", path: "/api/me/export" },
  { method: "post", path: "/api/me/export" },
  { method: "get", path: "/api/me/export/download" },
  { method: "get", path: "/api/me/deletion-preview" },
  { method: "delete", path: "/api/me", data: { confirm: "anyone" } },
  { method: "get", path: "/api/usernames/availability?u=someone_new" },
  { method: "patch", path: "/api/me/username", data: { username: "someone_new" } },
];

const HOOKS: { method: "get" | "post"; path: string; data?: unknown }[] = [
  { method: "get", path: "/api/dev/jobs?mine=1" },
  { method: "get", path: "/api/dev/account-deletions/latest" },
  { method: "post", path: "/api/dev/fixtures/game", data: { opponent: "someone_new", fixture: "1500-blitz-01" } },
  { method: "get", path: "/api/dev/notifications" },
];

test.describe("account authz", { tag: [P10, "@smoke"] }, () => {
  test("guest: sign-in redirect, 401 on every account API, 404 on every hook", async ({ browser, baseURL }) => {
    const ctx = await browser.newContext();
    const page = await ctx.newPage();
    const res = await page.request.get("/settings/account", { maxRedirects: 0 });
    expect([302, 303, 307, 308]).toContain(res.status());
    const to = new URL(res.headers().location!, baseURL);
    expect(to.pathname).toMatch(/^\/sign-in/);
    expect(to.searchParams.get("redirect_url")).toMatch(/\/settings\/account$/);
    for (const api of ACCOUNT_APIS) {
      const r = await page.request[api.method](api.path, { data: api.data, maxRedirects: 0 });
      expect(r.status(), `${api.method.toUpperCase()} ${api.path}`).toBe(401);
    }
    for (const hook of HOOKS) {
      const r = await page.request[hook.method](hook.path, { data: hook.data });
      expect(r.status(), `${hook.method.toUpperCase()} ${hook.path} without the token`).toBe(404);
    }
    await ctx.close();
  });

  test("non-member R: 402 on member APIs, Account opens, member sections send R to Account, hooks stay 404", async ({ nonMemberPage: page }) => {
    const batch = await page.request.post("/api/me/games/review-batch", {
      data: { refs: ["c0000000000000000000000000"] },
      headers: { "Idempotency-Key": crypto.randomUUID(), "content-type": "application/json" },
    });
    expect(batch.status()).toBe(402);
    expect(((await batch.json()) as { error?: { code?: string } }).error?.code).toBe("subscription_required");

    await page.goto("/settings/board", { waitUntil: "domcontentloaded" });
    await expect(page).toHaveURL(/\/settings\/account$/);
    await expect(page.getByTestId("account-section")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("account-export-request")).toBeVisible();
    await expect(page.getByTestId("account-delete-open")).toBeVisible();

    const exportStatus = await page.request.get("/api/me/export");
    expect(exportStatus.status()).toBe(200);
    expect(exportStatus.headers()["cache-control"] ?? "").toMatch(/private/);
    const preview = await page.request.get("/api/me/deletion-preview");
    expect(preview.status()).toBe(200);
    expect(preview.headers()["cache-control"] ?? "").toContain("no-store");

    for (const hook of HOOKS) {
      const r = await page.request[hook.method](hook.path, { data: hook.data });
      expect(r.status(), `${hook.method.toUpperCase()} ${hook.path} without the token`).toBe(404);
    }
  });
});

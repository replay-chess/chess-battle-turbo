import type { Locator, Page } from "@playwright/test";
import { test, expect } from "../../fixtures";

// Cross-tab sign-out (plan §8.6, session-guard (d); core3-fix A): a member signed in on two tabs signs out from tab 1's
// account menu. Tab 2 (on a member page) must leave the member's private pages: it goes to "/" (the rc-auth
// `signed_out` broadcast) and stays there, signed out. Regression (dev 6eaf7b22, Clerk Core 3): tab 2 followed the
// broadcast to "/" while the shared session cookie was still valid (tab 1's Clerk sign-out had not finished), so the
// landing rule sent it to /home, which rendered the member's Home from the server; clerk-js then found no session but
// the sign-out intent the broadcast had set kept the watcher quiet, and the page stayed until a manual reload.

async function openLayer(target: Locator, open: () => Promise<void>) {
  await expect(async () => {
    if (!(await target.isVisible())) await open();
    await expect(target).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000, intervals: [500, 1_000, 2_000] });
}

const pathOf = (page: Page) => new URL(page.url()).pathname;

test.describe("cross-tab sign-out @p1", () => {
  test("Sign Out in tab 1: tab 2 on /train leaves the member pages for / and stays signed out", async ({ authedPage: page }) => {
    test.setTimeout(180_000);
    await page.goto("/play", { waitUntil: "domcontentloaded", timeout: 60_000 });
    await expect(page.getByTestId("app-shell")).toBeVisible({ timeout: 30_000 });

    const second = await page.context().newPage();
    await second.goto("/train", { waitUntil: "domcontentloaded", timeout: 60_000 });
    await expect(second.getByTestId("app-shell")).toBeVisible({ timeout: 60_000 });
    // Both tabs' Clerk is up (the watcher and the broadcast listener are mounted with it).
    for (const p of [page, second]) {
      await p.waitForFunction(() => Boolean((window as unknown as { Clerk?: { user?: unknown } }).Clerk?.user), null, { timeout: 60_000 });
    }

    await page.bringToFront();
    await openLayer(page.getByTestId("account-menu"), () => page.getByTestId("shell-account-button").click());
    await page.getByTestId("account-item-signout").click();
    await page.waitForURL((url) => url.pathname === "/", { timeout: 30_000, waitUntil: "domcontentloaded" });

    // Tab 2: on "/" promptly, signed out.
    await expect.poll(() => pathOf(second), { timeout: 20_000, message: "tab 2 leaves /train for /" }).toBe("/");
    await second.waitForLoadState("domcontentloaded");
    // ...and it stays there: no landing redirect to /home, no member page, no app shell (private data) on screen.
    const deadline = Date.now() + 8_000;
    while (Date.now() < deadline) {
      expect(pathOf(second), "tab 2 stays on / (never /home or another member page)").toBe("/");
      await new Promise((r) => setTimeout(r, 500));
    }
    await expect(second.getByTestId("app-shell")).toHaveCount(0);
    await expect(second.getByTestId("home")).toHaveCount(0);
    expect((await second.request.get("/api/me")).status(), "tab 2's cookies are signed out").toBe(401);
    await second.close();
  });
});

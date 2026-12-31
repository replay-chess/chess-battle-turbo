// Lost requests (fix-r3, staging 2026-12-04, five QA passes: requests that reach no function after the connection is
// up — POST /api/challenges and DELETE /api/challenges/<code> aborted by the client at 15.0 s while an immediate retry
// answered in ~1 s, /api/me/search cut off at 8 s twice, an in-app move frozen for 4–10 s). Each case LOSES the first
// request (the route handler never answers it, exactly what the browser sees when a request is lost on the way) and
// lets everything after it through:
//   - challenge create from the Friend tab: the hedged second attempt (same Idempotency-Key) makes the link well before
//     the old 15 s failure, and exactly one link exists;
//   - cancel on the share page: the hedge cancels it; a cancel that fails says so (it used to show nothing);
//   - palette search: results before the old 8 s cut-off;
//   - an in-app navigation whose router fetch is lost: the hairline shows at once and the watchdog's full load lands.
// Data: user K's own links (created and cancelled here).
import type { Page, Route } from "@playwright/test";
import { clearLiveGames } from "../play/_lib/queue";
import { clickReady, expect, gotoOk, pageFetch, test } from "../play/_lib/challenge";

/** Loses the first `count` requests matching (never answered); the rest go through. Returns the lost count. */
async function loseFirst(page: Page, url: string | RegExp, accept: (route: Route) => boolean, count = 1) {
  let lost = 0;
  await page.route(url, async (route) => {
    if (lost < count && accept(route)) {
      lost++;
      return; // never fulfilled, continued or aborted: a lost request
    }
    await route.continue();
  });
  return () => lost;
}

test.describe("lost requests @p9 @p11", () => {
  test.beforeEach(async () => {
    await clearLiveGames(["K"]);
  });

  test("challenge create and cancel survive a lost first request (hedge, same key, one link)", async ({ playerK }, testInfo) => {
    testInfo.setTimeout(150_000);
    const page = playerK.page;
    await gotoOk(page, "/play?tab=friend");
    await expect(page.locator('[data-testid="play-hub"][data-ready]')).toHaveCount(1, { timeout: 90_000 });
    const keys: string[] = [];
    page.on("request", (r) => {
      if (r.url().endsWith("/api/challenges") && r.method() === "POST") keys.push(r.headers()["idempotency-key"] ?? "");
    });
    const lostCreate = await loseFirst(page, "**/api/challenges", (r) => r.request().method() === "POST");
    const t0 = Date.now();
    await clickReady(page, "hub-cta");
    await page.waitForURL(/\/play\/friend\/[A-Z0-9]+$/, { timeout: 14_000 });
    expect(Date.now() - t0, "well before the old 15 s failure").toBeLessThan(12_000);
    expect(lostCreate()).toBe(1);
    expect(keys.length).toBe(2);
    expect(keys[0]).toBe(keys[1]);
    await expect(page.getByTestId("hub-error")).toHaveCount(0);
    const code = page.url().split("/").pop()!;

    const lostCancel = await loseFirst(page, new RegExp(`/api/challenges/${code}$`), (r) => r.request().method() === "DELETE");
    const t1 = Date.now();
    await clickReady(page, "challenge-cancel");
    await expect(page.getByTestId("challenge-cancelled")).toBeVisible({ timeout: 14_000 });
    expect(Date.now() - t1).toBeLessThan(12_000);
    expect(lostCancel()).toBe(1);
    const pub = await pageFetch<{ data: { status: string } }>(page, `/api/challenges/${code}`);
    expect(pub.body.data.status).toBe("cancelled");
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

  test("a cancel that fails says so on the share page", async ({ playerK }, testInfo) => {
    testInfo.setTimeout(120_000);
    const page = playerK.page;
    const made = await pageFetch<{ data: { code: string } }>(page, "/api/challenges", {
      method: "POST",
      headers: { "Idempotency-Key": crypto.randomUUID() },
      body: { startFrom: "start", tc: "10+0", color: "random", rated: false },
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const code = made.body.data.code;
    await gotoOk(page, `/play/friend/${code}`);
    await page.route(new RegExp(`/api/challenges/${code}$`), (route) =>
      route.request().method() === "DELETE" ? route.continue({ headers: { ...route.request().headers(), "x-rc-fault": "500" } }) : route.continue(),
    );
    await clickReady(page, "challenge-cancel");
    await expect(page.getByTestId("challenge-cancel-error")).toContainText("Couldn't cancel", { timeout: 20_000 });
    await expect(page.getByTestId("challenge-cancel-error")).not.toContainText("connection");
    await page.unrouteAll({ behavior: "ignoreErrors" });
    const del = await pageFetch(page, `/api/challenges/${code}`, { method: "DELETE" });
    expect(del.status).toBe(204);
  });

  test("a slow cancel shows its busy state at once (disabled, Cancelling…)", async ({ playerK }, testInfo) => {
    testInfo.setTimeout(120_000);
    const page = playerK.page;
    const made = await pageFetch<{ data: { code: string } }>(page, "/api/challenges", {
      method: "POST",
      headers: { "Idempotency-Key": crypto.randomUUID() },
      body: { startFrom: "start", tc: "10+0", color: "random", rated: false },
    });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    const code = made.body.data.code;
    await gotoOk(page, `/play/friend/${code}`);
    // The answer takes 2.5 s (a slow network), under the hedge deadline.
    await page.route(new RegExp(`/api/challenges/${code}$`), async (route) => {
      if (route.request().method() !== "DELETE") return route.continue();
      await new Promise((r) => setTimeout(r, 2_500));
      await route.continue();
    });
    await clickReady(page, "challenge-cancel");
    const button = page.locator('[data-testid="challenge-cancel"]:visible').first();
    await expect(button).toBeDisabled({ timeout: 500 });
    await expect(button).toHaveAttribute("aria-busy", "true");
    await expect(button).toContainText("Cancelling…");
    await expect(page.getByTestId("challenge-cancelled")).toBeVisible({ timeout: 14_000 });
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

  test("palette search answers through the hedge before the old 8 s cut-off", async ({ playerK }, testInfo) => {
    testInfo.setTimeout(120_000);
    const page = playerK.page;
    await page.goto("/play", { waitUntil: "domcontentloaded", timeout: 60_000 });
    await expect(page.getByTestId("app-shell")).toBeVisible({ timeout: 30_000 });
    // Every endpoint the palette may search through (the member search, the public one, the legacy legend search).
    const lost = await loseFirst(page, /\/api\/(me\/search|search|legends\/search|legends)(\?|$)/, () => true);
    const palette = page.getByTestId("command-palette");
    await expect(async () => {
      if (!(await palette.isVisible())) await page.keyboard.press("ControlOrMeta+K");
      await expect(palette).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 30_000, intervals: [500, 1_000, 2_000] });
    const t0 = Date.now();
    await page.getByTestId("command-palette-input").fill("kasparov");
    await expect(page.getByTestId("palette-legends-loading")).toBeVisible({ timeout: 5_000 });
    await expect(page.getByTestId("palette-legends-loading")).toBeHidden({ timeout: 7_500 });
    await expect(palette).toContainText(/Kasparov/i);
    expect(Date.now() - t0).toBeLessThan(8_000);
    expect(lost()).toBe(1);
    await expect(page.getByTestId("palette-search-error")).toHaveCount(0);
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

  test("an in-app move whose router request is lost shows progress at once and still lands", async ({ playerK }, testInfo) => {
    testInfo.setTimeout(120_000);
    const page = playerK.page;
    await gotoOk(page, "/home");
    await expect(page.locator('[data-testid="nav-item-train"]:visible').first()).toBeVisible({ timeout: 60_000 });
    // The router's RSC fetch for /train is lost; the full page load the watchdog makes goes through.
    const lost = await loseFirst(page, /\/train(\?|$)/, (r) => r.request().headers()["rsc"] === "1");
    await page.locator('[data-testid="nav-item-train"]:visible').first().click();
    await expect(page.getByTestId("route-hairline")).toBeVisible({ timeout: 1_500 });
    await page.waitForURL((u) => u.pathname === "/train", { timeout: 20_000 });
    await expect(page.locator("main#main")).not.toBeEmpty({ timeout: 30_000 });
    expect(lost()).toBe(1);
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

  // fix-r13 (dev 6707e9a3: after the Phase 12 merge the shell hydrated after its nav links were clickable, and the
  // hairline + watchdog only listened once it had: a navigation clicked right after a load had neither). A SLOW (not lost)
  // move clicked at the first moment the link exists shows the hairline and lands by the router, with no full reload.
  test("a slow in-app move clicked right after load shows progress and lands without a reload", async ({ playerK }, testInfo) => {
    testInfo.setTimeout(120_000);
    const page = playerK.page;
    await page.route(/\/train(\?|$)/, async (route) => {
      if (route.request().headers()["rsc"] === "1") await new Promise((r) => setTimeout(r, 2_500));
      await route.continue().catch(() => undefined);
    });
    let documents = 0;
    page.on("request", (r) => {
      if (r.resourceType() === "document") documents++;
    });
    await page.goto("/home", { waitUntil: "domcontentloaded" });
    const link = page.locator('[data-testid="nav-item-train"]:visible').first();
    await link.waitFor({ timeout: 60_000 });
    const before = documents;
    await link.click();
    await expect(page.getByTestId("route-hairline")).toBeVisible({ timeout: 1_500 });
    await page.waitForURL((u) => u.pathname === "/train", { timeout: 20_000 });
    await expect(page.getByTestId("route-hairline")).toHaveCount(0, { timeout: 5_000 });
    expect(documents - before, "the router landed it: no full page load").toBe(0);
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });
});

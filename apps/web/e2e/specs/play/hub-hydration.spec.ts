// A click before hydration is never lost (fix-r5 F13; staging 2026-12-16: a click on Create Challenge Link right after
// the Friend tab loaded did nothing, no POST; the second click worked). The page's scripts are held back until checked, so the
// server's markup is on screen without its handlers; the CTA of each of the hub's four tabs must be disabled with the
// pending look then (lib/hooks/useHydrated.ts), and a click on it lands once the page is live: Create Challenge Link
// makes its link with ONE click. Data: member A's real CHL-1 route; the link is cancelled at the end.
import type { Page } from "@playwright/test";
import { dbFixtureUnavailable, endStaleLiveGames } from "../../fixtures/db";
import { expect, test } from "./_lib/challenge";
import { signIn } from "../../fixtures/auth";
import { poolEmail, poolSlot } from "../../fixtures/users";

/**
 * Holds every Next chunk back until `release()` (fix-r8: a fixed 3 s hold raced the server's stream under load: the
 * hold ran out while the document was still streaming, so the page had hydrated before the server-markup checks ran,
 * reg-5920 hub-hydration:23), so the page stays server markup until the test has looked at it; served `no-store`, so
 * the next navigation asks again (an immutable chunk from the memory cache would hydrate the next tab at once).
 */
async function holdScripts(page: Page): Promise<{ release: () => void; hold: () => void }> {
  let open: Promise<void> = Promise.resolve();
  let release = () => {};
  const hold = () => {
    open = new Promise<void>((r) => (release = r));
  };
  hold();
  await page.route("**/_next/static/chunks/**", async (route) => {
    await open;
    const res = await route.fetch();
    await route.fulfill({ response: res, headers: { ...res.headers(), "cache-control": "no-store" } });
  });
  return { release: () => release(), hold };
}

test.describe("the hub's primary action before hydration @p9", () => {
  // fix-r9: the held chunks are routed in the page; once the app's service worker controls the context it answers the
  // chunks from its cache and the route never sees them, so the page hydrated at once on a later tab (the flake: a
  // hydrated, disabled-for-another-reason CTA with no pending look). Seen the same way in legend-resign-reload.spec.
  test.use({ serviceWorkers: "block" });
  // fix-r9: this worker's own pool member, not member A. A is also the member of challenge.spec, which a second worker
  // runs at the same time: its live game made this hub's CTA "finish your game first" (disabled for that reason, no
  // pending look), so the server-markup check failed only when the two overlapped (reg fin-p9).
  test("each tab's CTA is disabled and pending until the page is live; one click then creates the link", async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const email = poolEmail(poolSlot(testInfo.parallelIndex, 0));
    await signIn(page, email, "");
    if (!dbFixtureUnavailable()) await endStaleLiveGames([email]);
    const scripts = await holdScripts(page);
    for (const tab of ["online", "bot", "legend"] as const) {
      scripts.hold();
      await page.goto(`/play?tab=${tab}`, { waitUntil: "domcontentloaded" });
      const cta = page.getByTestId("hub-cta");
      await expect(cta, `${tab}: server markup`).toBeDisabled();
      await expect(cta).toHaveAttribute("aria-busy", "true");
      scripts.release();
      await expect(page.locator('[data-testid="play-hub"][data-ready]')).toHaveCount(1, { timeout: 60_000 });
      await expect(cta).not.toHaveAttribute("aria-busy", "true");
    }

    scripts.hold();
    await page.goto("/play?tab=friend", { waitUntil: "domcontentloaded" });
    const cta = page.getByTestId("hub-cta");
    await expect(cta).toBeDisabled();
    const posts: string[] = [];
    page.on("request", (r) => {
      if (r.method() === "POST" && new URL(r.url()).pathname === "/api/challenges") posts.push(r.url());
    });
    // One click, as early as the button takes it: Playwright waits for it to be enabled (hydrated), then clicks.
    const clicked = cta.click({ timeout: 60_000 });
    scripts.release();
    await clicked;
    await page.waitForURL(/\/play\/friend\/[A-Z0-9]+/, { timeout: 60_000 });
    expect(posts.length, "one click, one create").toBe(1);
    await page.unroute("**/_next/static/chunks/**");
    await page.getByTestId("challenge-cancel").click({ timeout: 60_000 });
    await expect(page.getByTestId("challenge-share")).toHaveAttribute("data-state", "cancelled", { timeout: 30_000 });
  });

  // fix-r14b item 8 (staging ba5b27d0: Legend/Bot/Friend/Online clicked within ~2.5 s of a full load did nothing; a
  // second click worked). The tabs are URL state: before hydration a tab is a submit button of a GET form, so the click
  // loads /play?tab=<tab>; after hydration it switches in place with no load.
  test("a tab clicked before the page is live opens that tab; after hydration it switches without a load", async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const email = poolEmail(poolSlot(testInfo.parallelIndex, 0));
    await signIn(page, email, "");
    if (!dbFixtureUnavailable()) await endStaleLiveGames([email]);
    const scripts = await holdScripts(page);
    scripts.hold();
    await page.goto("/play?tab=bot", { waitUntil: "domcontentloaded" });
    await expect(page.locator('[data-testid="play-hub"][data-ready]'), "server markup, not live yet").toHaveCount(0);
    await page.getByTestId("hub-tab-friend").click();
    // "commit": the held scripts keep the new document from its load event.
    await page.waitForURL((u) => u.pathname === "/play" && u.searchParams.get("tab") === "friend", { timeout: 30_000, waitUntil: "commit" });
    scripts.release();
    await expect(page.locator('[data-testid="play-hub"][data-ready]')).toHaveCount(1, { timeout: 60_000 });
    await expect(page.getByTestId("hub-tab-friend")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("hub-panel-friend")).toBeVisible();
    // Live: a click switches in place (no document load).
    let documents = 0;
    page.on("request", (r) => {
      if (r.resourceType() === "document") documents++;
    });
    await page.getByTestId("hub-tab-online").click();
    await expect(page.getByTestId("hub-tab-online")).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("hub-panel-online")).toBeVisible();
    await page.waitForTimeout(1_000);
    expect(documents, "a live tab switches without a load").toBe(0);
    await page.unroute("**/_next/static/chunks/**");
  });

  // fix-r15 item 3 (staging 179a75a8: a script-dispatched click before hydration was lost 4 of 5 times; real mouse input
  // worked): a focused tab activated from the keyboard (Enter, then Space on a fresh load) opens it before hydration too,
  // and so does a script's click() (the button's own activation, no React needed).
  test("before hydration, Enter or Space on a focused tab and a script's click() open that tab", async ({ page }, testInfo) => {
    test.setTimeout(180_000);
    const email = poolEmail(poolSlot(testInfo.parallelIndex, 0));
    await signIn(page, email, "");
    if (!dbFixtureUnavailable()) await endStaleLiveGames([email]);
    const scripts = await holdScripts(page);
    const opened = (tab: string) =>
      page.waitForURL((u) => u.pathname === "/play" && u.searchParams.get("tab") === tab, { timeout: 30_000, waitUntil: "commit" });
    for (const [key, tab] of [["Enter", "friend"], ["Space", "online"]] as const) {
      scripts.hold();
      await page.goto("/play?tab=bot", { waitUntil: "domcontentloaded" });
      await expect(page.locator('[data-testid="play-hub"][data-ready]'), "server markup, not live yet").toHaveCount(0);
      const tabEl = page.locator(`[data-testid="hub-tab-${tab}"]`).first();
      await tabEl.waitFor({ timeout: 60_000 });
      await tabEl.focus();
      const landed = opened(tab);
      await page.keyboard.press(key);
      await landed;
    }
    scripts.hold();
    await page.goto("/play?tab=bot", { waitUntil: "domcontentloaded" });
    await expect(page.locator('[data-testid="play-hub"][data-ready]')).toHaveCount(0);
    const legend = page.locator('[data-testid="hub-tab-legend"]').first();
    await legend.waitFor({ timeout: 60_000 });
    const landed = opened("legend");
    await legend.evaluate((el) => (el as HTMLButtonElement).click());
    await landed;
    scripts.release();
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });
});


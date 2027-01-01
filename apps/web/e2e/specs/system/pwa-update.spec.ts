// The update prompt (phase-11 plan S23, §8.8, D13; §12.3 `pwa-update.spec.ts` (WP-E's half), `sw-on`).
//
// A real P2 bot game on the production build: the test hook `window.__rcTestSw.waiting()` (test-hook registry
// `test-sw`, test builds only) stands in for a deploy's waiting worker. While the game is live only the panel chip
// "Update ready · installs after this game" shows; after the resign the card "A new version is ready" comes, and
// Refresh reloads the tab (drafts event first). Later collapses the card to "Update ready" and reopens it. A
// ChunkLoadError that outlived P1's retries reloads the page once, never twice within a minute.
import { ChessBoardHelper } from "../../fixtures/chess-board";
import { expect, test } from "../review/_lib/review";
import { signInMember, swControlled } from "./_lib/sw";

const CARD = "pwa-update-card";
const CHIP = "chip-update";

test.describe("update prompt @p11 @prod-build", () => {
  test.use({ consoleGuard: "report" });

  test("deferred during a live bot game, shown after it ends, Refresh reloads @state:V3PwaUpdate.in_game @state:V3PwaUpdate.ready", async ({ page, telemetry }) => {
    test.setTimeout(300_000);
    // Member O: a bot game of its own (one tab plays a bot game at a time per member).
    await signInMember(page, "O");
    await swControlled(page);

    await page.goto("/play", { timeout: 180_000 });
    await page.getByTestId("start-game-button").click();
    await page.waitForURL(/\/game\//, { timeout: 120_000 });
    await expect(page.getByTestId("game-board-container")).toBeVisible({ timeout: 120_000 });
    await expect.poll(() => page.evaluate(() => typeof (window as unknown as { __rcTestSw?: unknown }).__rcTestSw), { timeout: 30_000 }).toBe("object");

    // A new version arrives mid-game: the chip only.
    await page.evaluate(() => (window as unknown as { __rcTestSw: { waiting(): void } }).__rcTestSw.waiting());
    await expect(page.getByTestId(CHIP).filter({ visible: true })).toHaveText("Update ready · installs after this game");
    await expect(page.getByTestId(CARD)).toHaveCount(0);
    await telemetry.expect("pwa_update_shown", { source: "sw", deferred_in_game: true }, { source: "client", count: 1, timeout: 15_000 });

    // The game ends: the card replaces the chip.
    await new ChessBoardHelper(page).resign();
    await expect(page.getByTestId("game-result")).toBeVisible({ timeout: 30_000 });
    await expect(page.getByTestId(CHIP)).toHaveCount(0);
    const card = page.getByTestId(CARD);
    await expect(card).toBeVisible();
    await expect(card).toHaveAttribute("role", "status");
    await expect(card).toContainText("A new version is ready");
    await expect(card).toContainText("Refreshing takes a second. Nothing you’re doing is lost.");
    // The card never takes focus.
    expect(await page.evaluate(() => document.activeElement?.closest('[data-testid="pwa-update-card"]') !== null)).toBe(false);

    // Refresh: drafts are asked for, then the tab reloads.
    await page.evaluate(() => {
      (window as unknown as { __beforeReload?: number }).__beforeReload = 1;
      window.addEventListener("rc:save-drafts", () => sessionStorage.setItem("e2e.drafts", "saved"));
    });
    await card.getByRole("button", { name: "Refresh" }).click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __beforeReload?: number }).__beforeReload ?? 0).catch(() => -1), { timeout: 30_000 }).toBe(0);
    expect(await page.evaluate(() => sessionStorage.getItem("e2e.drafts"))).toBe("saved");
    await expect(page.getByTestId(CARD)).toHaveCount(0);
    await telemetry.expect("pwa_update_applied", { deferred_in_game: true }, { source: "client", count: 1 });
  });

  test("Later collapses to Update ready and reopens; a ChunkLoadError reloads once @state:V3PwaUpdate.later", async ({ page, telemetry }) => {
    test.setTimeout(180_000);
    await signInMember(page, "N");
    await expect.poll(() => page.evaluate(() => typeof (window as unknown as { __rcTestSw?: unknown }).__rcTestSw), { timeout: 30_000 }).toBe("object");
    await page.evaluate(() => (window as unknown as { __rcTestSw: { waiting(): void } }).__rcTestSw.waiting());
    const card = page.getByTestId(CARD);
    await expect(card).toBeVisible();
    await card.getByRole("button", { name: "Later" }).click();
    await telemetry.expect("pwa_update_later", {}, { source: "client", count: 1 });
    const later = page.getByTestId("pwa-update-later");
    await expect(later.getByRole("button", { name: "Update ready" })).toBeVisible();
    expect(await page.evaluate(() => sessionStorage.getItem("rc.update.later"))).toBe("1");
    await later.getByRole("button", { name: "Update ready" }).click();
    await expect(card).toBeVisible();

    // A chunk the deploy removed: one reload, then no more within the guard window.
    await page.goto("/home", { waitUntil: "domcontentloaded" });
    await expect.poll(() => page.evaluate(() => typeof (window as unknown as { __rcTestSw?: unknown }).__rcTestSw), { timeout: 30_000 }).toBe("object");
    const chunkError = (url = "/_next/static/chunks/99999.js") =>
      page.evaluate((url) => {
        (window as unknown as { __beforeReload?: number }).__beforeReload = 1;
        const e = new Error(`Loading chunk 99999 failed.\n(error: ${url})`);
        e.name = "ChunkLoadError";
        void Promise.reject(e);
      }, url);
    // A chunk of a third-party bundle (Clerk's UI, cut when the visitor leaves the page) is no deploy: no reload, no card
    // (regression: webkit-clerk-chunk-reload, the reload replaced the visitor's navigation).
    await chunkError("https://example.clerk.accounts.dev/npm/@clerk/ui@1.48.0/dist/framework_ui.js");
    await page.waitForTimeout(1_500);
    expect(await page.evaluate(() => (window as unknown as { __beforeReload?: number }).__beforeReload ?? 0), "no reload").toBe(1);
    await expect(page.getByTestId(CARD)).toHaveCount(0);

    await chunkError();
    await expect.poll(() => page.evaluate(() => (window as unknown as { __beforeReload?: number }).__beforeReload ?? 0).catch(() => -1), { timeout: 30_000 }).toBe(0);
    await page.waitForLoadState("domcontentloaded");
    await expect.poll(() => page.evaluate(() => typeof (window as unknown as { __rcTestSw?: unknown }).__rcTestSw), { timeout: 30_000 }).toBe("object");
    await chunkError();
    // The guard holds: no second reload, the card offers the update instead.
    await expect(page.getByTestId(CARD)).toBeVisible({ timeout: 15_000 });
    expect(await page.evaluate(() => (window as unknown as { __beforeReload?: number }).__beforeReload ?? 0)).toBe(1);
  });
});

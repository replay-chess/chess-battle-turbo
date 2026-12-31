// fix-r11 item 3 (staging 380c3cda: after ~22 games in 6 minutes, Restart did nothing visible: POST /api/games answered
// 429 rate_limited, bucket create-game, retry after ~200 s). A refused Rematch / Restart says why beside the buttons (the
// standard rate-limit row with the wait; one line for any other refusal), and the buttons stay usable: once the server
// accepts again, the next press starts the game.
// Data: the leased `learn-fresh` persona; the create-game window of its user is filled on the local database (the real
// limiter answers the 429), then emptied; a 503 is the page's own route.
import { expect, type Page } from "@playwright/test";
import { refreshSessionClaims, signIn, test } from "../../fixtures/auth";
import { ChessBoardHelper } from "../../fixtures/chess-board";
import { dbFixtureUnavailable, withE2eDb } from "../../fixtures/db";
import { leasePersona } from "../../fixtures/lease";
import { poolEmail, poolSlot } from "../../fixtures/users";

test.describe.configure({ mode: "serial" });
const gameRef = (page: Page) => new URL(page.url()).pathname.split("/")[2]!;
const isCreate = (r: import("@playwright/test").Response) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/games";

async function fillWindow(email: string, full: boolean) {
  await withE2eDb(async (db) => {
    const [u] = await db.$queryRaw<{ id: string }[]>`SELECT "googleId" AS id FROM users WHERE email = ${email}`;
    const key = `rl:create-game:c:${u!.id}`;
    if (full) {
      await db.$executeRaw`INSERT INTO rate_limit_windows (key, count, "resetAt") VALUES (${key}, 999, now() + interval '200 seconds')
                           ON CONFLICT (key) DO UPDATE SET count = 999, "resetAt" = now() + interval '200 seconds'`;
    } else await db.$executeRaw`DELETE FROM rate_limit_windows WHERE key = ${key}`;
  });
}

for (const vp of [{ width: 1280, height: 800 }, { width: 360, height: 740 }]) {
  test(`Restart on a finished legend game at ${vp.width}: a 429 shows the wait, a 503 the error; the next press works`, { tag: ["@p8", "@local-only"] }, async ({ page }, testInfo) => {
    test.skip(!!dbFixtureUnavailable(), "needs the local database");
    test.setTimeout(240_000);
    await page.setViewportSize(vp);
    const email = poolEmail(poolSlot(testInfo.parallelIndex, 0));
    await signIn(page, email, "");
    await leasePersona("learn-fresh", testInfo);
    await refreshSessionClaims(page);
    await fillWindow(email, false);
    await page.goto("/play/legend/opera-game?entry=legend");
    await page.waitForURL(/\/game\/[^/?]+$/, { timeout: 120_000, waitUntil: "commit" });
    const ref = gameRef(page);
    await page.getByTestId("study-ready").click({ timeout: 60_000 });
    const board = new ChessBoardHelper(page);
    await board.waitForBoard();
    await board.resign();
    const restart = page.getByTestId("legend-restart-over").filter({ visible: true }).first();
    await expect(restart).toBeVisible({ timeout: 30_000 });

    // 429 from the real limiter.
    await fillWindow(email, true);
    const limited = page.waitForResponse(isCreate, { timeout: 60_000 });
    await restart.click();
    expect((await limited).status()).toBe(429);
    const row = page.getByTestId("create-game-429").filter({ visible: true }).first();
    await expect(row).toBeVisible({ timeout: 10_000 });
    await expect(row).toContainText(/Too many requests\. Try again in \d:\d\d/);
    await expect(restart).toBeEnabled();
    await page.screenshot({ path: testInfo.outputPath(`restart-429-${vp.width}.png`) });

    // A 503 (the page's own route): the error line, the button still usable.
    await fillWindow(email, false);
    await page.route("**/api/games", (route) =>
      route.request().method() === "POST"
        ? route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: { code: "unavailable", message: "x", requestId: "req_e2e" } }) })
        : route.continue(),
    );
    await restart.click();
    await expect(page.getByTestId("create-game-error").filter({ visible: true }).first()).toContainText("The new game didn't start", { timeout: 30_000 });
    await expect(page.getByTestId("create-game-429")).toHaveCount(0);
    await expect(restart).toBeEnabled();
    await page.unroute("**/api/games");

    // The server accepts again: the next press starts the new game.
    const created = page.waitForResponse(isCreate, { timeout: 60_000 });
    await restart.click();
    expect((await created).status()).toBe(201);
    await page.waitForURL((u) => /^\/game\/[^/]+$/.test(u.pathname) && !u.pathname.endsWith(ref), { timeout: 60_000 });
  });
}

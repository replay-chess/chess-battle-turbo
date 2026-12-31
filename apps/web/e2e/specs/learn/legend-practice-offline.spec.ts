// A legend game finished while offline (phase-08 plan §12.3 `legend-practice-offline.spec.ts`, S3 `saved_offline`):
// persona `learn-fresh` plays Kasparov's 24.Rxd4 and resigns with the network down. The result card says "Saved
// offline · the coach will review it when you're back online"; P2's complete retries (1 s / 4 s / 15 s) never reach
// the server; once the browser is back online exactly one `complete` reaches the server and the teaser fills in.
import { expect, mergeTests, type Page, type TestInfo } from "@playwright/test";
import { refreshSessionClaims, signIn, test as authTest } from "../../fixtures/auth";
import { test as telemetryTest } from "../../fixtures/telemetry";
import { ChessBoardHelper } from "../../fixtures/chess-board";
import { leasePersona } from "../../fixtures/lease";
import { poolEmail, poolSlot } from "../../fixtures/users";

const test = mergeTests(authTest, telemetryTest);
test.describe.configure({ mode: "serial" });
// While the browser is offline the app shell's realtime socket keeps retrying and Chromium itself logs each attempt
// ("WebSocket connection to '…/socket.io/…' failed: … net::ERR_INTERNET_DISCONNECTED"); how many depends on the
// reconnect backoff against the 22 s window. Only that offline socket error is excused (as P2's game fixtures excuse
// socket failures, fixtures/games.ts GAME_CONSOLE_ALLOW); every other console error still fails the test.
test.use({ allowConsole: [/^WebSocket connection to 'ws:\/\/[^']*\/socket\.io\/[^']*' failed: .*net::ERR_INTERNET_DISCONNECTED/] });

async function lease(page: Page, testInfo: TestInfo, name: string): Promise<void> {
  await signIn(page, poolEmail(poolSlot(testInfo.parallelIndex, 0)), "");
  await leasePersona(name, testInfo);
  await refreshSessionClaims(page);
}

test(
  "finish offline → Saved offline → online → exactly one complete",
  { tag: ["@p8", "@local-only", "@state:V3TryGameOver.saved_offline"] },
  async ({ page, context }, testInfo) => {
    test.setTimeout(240_000);
    await lease(page, testInfo, "learn-fresh");
    const reached: number[] = [];
    page.on("requestfinished", async (req) => {
      if (req.method() === "POST" && /\/api\/games\/[^/]+\/complete$/.test(new URL(req.url()).pathname)) reached.push((await req.response())?.status() ?? 0);
    });
    const helper = new ChessBoardHelper(page);
    await page.goto("/play/legend/kasparov-topalov-1999?entry=detail");
    await page.waitForURL(/\/game\/[^/?]+$/, { timeout: 60_000 });
    await helper.waitForBoard();
    await page.getByTestId("study-ready").click();
    await helper.waitForTurn("w", 30_000);
    await helper.makeMove("d1", "d4");
    await helper.waitForTurn("w", 60_000);

    await context.setOffline(true);
    await helper.resign();
    await expect(helper.gameResult()).toContainText("Defeat", { timeout: 15_000 });
    await expect(page.getByTestId("legend-teaser")).toHaveAttribute("data-teaser", "saved_offline");
    await expect(page.getByTestId("legend-teaser-head")).toHaveText("Saved offline · the coach will review it when you're back online");
    // P2's retries run out while offline (1 + 4 + 15 s): none of them reaches the server.
    await page.waitForTimeout(22_000);
    expect(reached).toEqual([]);

    await context.setOffline(false);
    await expect(page.getByTestId("legend-teaser-head")).toHaveText("You found 24.Rxd4, the move Kasparov played.", { timeout: 30_000 });
    await expect.poll(() => reached.length, { timeout: 10_000 }).toBe(1);
    expect(reached).toEqual([200]);
    const ref = new URL(page.url()).pathname.split("/")[2]!;
    const snap = await page.request.get(`/api/games/${ref}`);
    expect(((await snap.json()) as { data: { snapshot: { status: string } } }).data.snapshot.status).toBe("COMPLETED");
  },
);

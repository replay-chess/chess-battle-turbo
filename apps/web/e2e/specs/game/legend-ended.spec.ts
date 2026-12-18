// A legend game after it ended (fix-r8 A2, A6):
//   - A2 (reg-5920, new-game-intent.spec legend case; staging 59201199): resigned, then reloaded at once, the game
//     rendered as IN PROGRESS (no Restart / Rematch) for good: the resign did not bump the local rev, so the reload
//     took the server's in-progress snapshot over the journal that held the end, and the end was never sent. Now the
//     reload shows the finished game at once and the server gets the result.
//   - A6 (staging 59201199): opened later ("already ended"), the line read "Engine 2200 won by resignation"; it names
//     the legend's part the engine plays (Topalov), as the result card does.
// Data: the leased `learn-fresh` persona; the game is created and ended through the real routes; the end time is moved
// back on the local database only to reach the "already ended" state (older than ALREADY_ENDED_AFTER_MS).
import { expect, type Page } from "@playwright/test";
import { refreshSessionClaims, signIn, test } from "../../fixtures/auth";
import { ChessBoardHelper } from "../../fixtures/chess-board";
import { dbFixtureUnavailable, withE2eDb } from "../../fixtures/db";
import { leasePersona } from "../../fixtures/lease";
import { poolEmail, poolSlot } from "../../fixtures/users";

test.describe.configure({ mode: "serial" });
const gameRef = (page: Page) => new URL(page.url()).pathname.split("/")[2]!;

test("a resigned legend game reloaded at once is finished; opened later it names the legend's side", { tag: ["@p8", "@local-only"] }, async ({ page }, testInfo) => {
  test.skip(!!dbFixtureUnavailable(), "needs the local database");
  test.setTimeout(300_000);
  await signIn(page, poolEmail(poolSlot(testInfo.parallelIndex, 0)), "");
  await leasePersona("learn-fresh", testInfo);
  await refreshSessionClaims(page);

  await page.goto("/play/legend/kasparov-topalov-1999?entry=catalogue");
  await page.waitForURL(/\/game\/[^/?]+$/, { timeout: 120_000, waitUntil: "commit" });
  const ref = gameRef(page);
  await page.getByTestId("study-ready").click({ timeout: 60_000 });
  const board = new ChessBoardHelper(page);
  await board.waitForBoard();
  await board.resign();
  await expect(board.gameResult()).toBeVisible({ timeout: 30_000 });

  // A2: reload at once. The finished game, with its legend actions, never the live board.
  await page.reload();
  await expect(page.getByTestId("legend-restart-over")).toBeVisible({ timeout: 60_000 });
  await expect(board.gameResult()).toBeVisible();
  // The server has the result (sent from the journal after the reload, if the first send was cut).
  await expect
    .poll(() => withE2eDb(async (db) => (await db.$queryRaw<{ s: string }[]>`SELECT status::text AS s FROM games WHERE "referenceId" = ${ref}`)[0]?.s), { timeout: 30_000 })
    .toBe("COMPLETED");

  // A6: opened later, the "already ended" line names Topalov (the part the engine played), never the engine account.
  await withE2eDb((db) => db.$executeRaw`UPDATE games SET "completedAt" = "completedAt" - interval '10 minutes' WHERE "referenceId" = ${ref}`);
  await page.goto(`/game/${ref}`);
  const zone = page.getByTestId("zone-ended").filter({ visible: true });
  await expect(zone).toBeVisible({ timeout: 60_000 });
  await expect(zone).toContainText(/Topalov won by resignation on move \d+\./);
  await expect(zone).not.toContainText("Engine");

  // fix-r9 item 4: the same name wherever the game is shown: the review's player card and the games list.
  const review = await page.request.get(`/api/review/${ref}`);
  if (review.status() === 200) {
    const body = (await review.json()) as { data: { players: { w: { name: string }; b: { name: string } }; you: "w" | "b" } };
    const opp = body.data.you === "w" ? body.data.players.b : body.data.players.w;
    expect(opp.name, "the review names the legend's side").toBe("Topalov");
  }
  const list = (await (await page.request.get("/api/me/games?limit=5")).json()) as { data: { ref: string; opponent: { name: string } }[] };
  expect(list.data.find((r) => r.ref === ref)?.opponent.name, "the games list names the legend's side").toBe("Topalov");
});

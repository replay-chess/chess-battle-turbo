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
  // fix-r12 item D: resigned before the member's first move (the position starts at move 10): no move number.
  await expect(zone).toContainText("Topalov won by resignation before the first move.");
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

  // fix-r10 item 2 (dev, account-v3 off: the legacy profile's RECENT GAMES said "Chess Bot" for bot and legend games):
  // the legacy profile API, when it serves (account-v3 off), names the legend's side too and never the bot account.
  const me = await withE2eDb(async (db) => (await db.$queryRaw<{ r: string }[]>`SELECT u."referenceId" AS r FROM games g JOIN users u ON u.id = g."creatorId" WHERE g."referenceId" = ${ref}`)[0]?.r);
  const legacy = (await (await page.request.get(`/api/profile/${me}`)).json()) as { data?: { games?: { referenceId: string; opponent: { name: string; code: string | null } | null }[] } };
  if (legacy.data?.games) {
    const row = legacy.data.games.find((g) => g.referenceId === ref);
    expect(row?.opponent?.name, "the legacy profile names the legend's side").toBe("Topalov");
    expect(row?.opponent?.code ?? null, "no link to the bot account").toBeNull();
    expect(legacy.data.games.map((g) => g.opponent?.name), "no row names the bot account").not.toContain("Chess Bot");
    // The page itself (RECENT GAMES), at 1280 and 360.
    for (const vp of [{ width: 1280, height: 900 }, { width: 360, height: 740 }]) {
      await page.setViewportSize(vp);
      await page.goto(`/profile/${me}`, { waitUntil: "domcontentloaded" });
      const row = page.locator(`a[href="/analysis/${ref}"]`);
      await expect(row).toBeVisible({ timeout: 60_000 });
      await expect(row).toContainText("Topalov");
      await expect(page.getByText("Chess Bot")).toHaveCount(0);
      await page.screenshot({ path: testInfo.outputPath(`legacy-profile-${vp.width}.png`), fullPage: false });
    }
  }
});

// fix-r10 item 3 (staging e3085453: a palette search for "engine" listed the Brunswick & Isouard legend games): the
// member's game search finds a legend game by the legend's name, never by the engine's stored name it does not show.
test("palette search: 'engine' never lists a legend game; the legend's name does", { tag: ["@p8", "@local-only"] }, async ({ page }, testInfo) => {
  test.skip(!!dbFixtureUnavailable(), "needs the local database");
  test.setTimeout(180_000);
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
  await expect
    .poll(() => withE2eDb(async (db) => (await db.$queryRaw<{ s: string }[]>`SELECT status::text AS s FROM games WHERE "referenceId" = ${ref}`)[0]?.s), { timeout: 30_000 })
    .toBe("COMPLETED");
  const search = async (q: string) =>
    ((await (await page.request.get(`/api/me/search?q=${encodeURIComponent(q)}&types=game`)).json()) as { data: { results: { type: string; ref?: string; title: string }[] } }).data.results.filter((r) => r.type === "game");
  expect((await search("engine")).map((r) => r.ref), "an engine search lists no legend game").not.toContain(ref);
  const hit = (await search("topalov")).find((r) => r.ref === ref);
  expect(hit?.title, "the legend's name finds it").toMatch(/^vs Topalov/);

  // The palette itself at 360: "engine" lists no legend row; every row of one opponent shows its move count.
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("/play", { waitUntil: "domcontentloaded", timeout: 60_000 });
  await expect(page.getByTestId("app-shell")).toBeVisible({ timeout: 30_000 });
  const palette = page.getByTestId("command-palette");
  await expect(async () => {
    if (!(await palette.isVisible())) await page.keyboard.press("ControlOrMeta+K");
    await expect(palette).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000, intervals: [500, 1_000, 2_000] });
  const input = page.getByTestId("command-palette-input");
  await input.fill("engine");
  await page.waitForTimeout(1_500);
  await expect(palette.getByText(/vs Topalov|vs Kasparov/)).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("palette-engine-360.png") });
  await input.fill("topalov");
  await expect(palette.getByText(/vs Topalov/).first()).toBeVisible({ timeout: 15_000 });
  await page.screenshot({ path: testInfo.outputPath("palette-topalov-360.png") });
});

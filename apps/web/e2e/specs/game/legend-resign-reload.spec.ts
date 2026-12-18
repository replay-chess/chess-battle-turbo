// A legend game resigned, then reloaded at once, with dev's latency (fix-r9 item 1; staging c2ef30cd: 12 tries on
// /play/legend/opera-game?entry=legend, play 10.Nxb5, the engine replies, Resign, reload within ~0.1 s of "You resigned":
// 1 in 12 the reloaded page showed the game IN PROGRESS at the opening position for 6.5 s+, 4 in 12 the in-progress
// screen showed ~50 ms before the result; the server answered `phase: "playing"` for about a second after the resign).
// The game's writes reach the server late here too: every complete and checkpoint POST is held ~1 s before it is sent,
// and the reload comes 0–100 ms after the result card. Each round must end on the finished game with its legend
// actions, the server must get the result, and no in-progress board may stay on screen. E2E_REPRO_ROUNDS (default 3)
// sets the number of rounds (the fix-r9 reproduction ran 30).
import { expect, type Page } from "@playwright/test";
import { refreshSessionClaims, signIn, test } from "../../fixtures/auth";
import { ChessBoardHelper } from "../../fixtures/chess-board";
import { dbFixtureUnavailable, withE2eDb } from "../../fixtures/db";
import { leasePersona } from "../../fixtures/lease";
import { poolEmail, poolSlot } from "../../fixtures/users";

test.describe.configure({ mode: "serial" });
// The held chunk and writes are routed in the page: a service worker would answer the chunk itself.
test.use({ serviceWorkers: "block" });
const ROUNDS = Number(process.env.E2E_REPRO_ROUNDS ?? 3);
const gameRef = (page: Page) => new URL(page.url()).pathname.split("/")[2]!;
const status = (ref: string) => withE2eDb(async (db) => (await db.$queryRaw<{ s: string }[]>`SELECT status::text AS s FROM games WHERE "referenceId" = ${ref}`)[0]?.s);

test("a legend game resigned and reloaded at once, with writes ~1 s late, always reloads finished", { tag: ["@p8", "@local-only"] }, async ({ page }, testInfo) => {
  test.skip(!!dbFixtureUnavailable(), "needs the local database");
  test.setTimeout(ROUNDS * 120_000 + 60_000);
  await signIn(page, poolEmail(poolSlot(testInfo.parallelIndex, 0)), "");
  await leasePersona("learn-fresh", testInfo);
  await refreshSessionClaims(page);
  // dev's Neon: the game's writes land about a second after the client sent them, so the reload's server render reads
  // the game from before them. Writes of the page that resigns are held ~1 s (the reload cuts them, as a slow commit
  // leaves the server's row behind); the reloaded page's own writes (its complete, the layout's pending-complete
  // flush) go through at once, as the server answers once the first commit is done.
  let held = true;
  await page.route(/\/api\/games\/[^/]+\/(complete|checkpoint)$/, async (route) => {
    if (held) await new Promise((r) => setTimeout(r, 1_000));
    await route.continue().catch(() => undefined);
  });
  // Every other round, the reloaded game page's own chunk arrives 1.5 s late (a slow device or link), while the app
  // layout (and its pending-complete flush) is already live: the flush must not take the game's end away from the page.
  let slowGameChunk = false;
  await page.route("**/_next/static/chunks/app/**/game/**/page-*.js", async (route) => {
    console.log(`CHUNK ${slowGameChunk ? "slow" : "fast"} ${new URL(route.request().url()).pathname.slice(-40)}`);
    if (slowGameChunk) await new Promise((r) => setTimeout(r, 1_500));
    // Served `no-store`, so the reload asks for it again instead of taking it from the memory cache.
    const res = await route.fetch().catch(() => null);
    if (!res) return;
    await route.fulfill({ response: res, headers: { ...res.headers(), "cache-control": "no-store" } }).catch(() => undefined);
  });
  page.on("request", (r) => {
    if (process.env.E2E_REPRO_DEBUG && r.url().includes("/_next/static/chunks/app/")) console.log(`REQ ${r.url().slice(-90)}`);
  });
  // Every painted state of the board after a reload: "ended" once the result card is up, else the board's phase.
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { __phases: string[] }).__phases = seen;
    const read = () => {
      const ended = document.querySelector('[data-testid="game-result"], [data-testid="legend-restart-over"]');
      const board = document.querySelector("[data-phase]");
      // Only what is painted: a hidden board (the resume guard) is not on screen.
      const shown = board && getComputedStyle(board).visibility !== "hidden";
      const v = ended ? "ended" : board ? (shown ? (board.getAttribute("data-phase") ?? "none") : "hidden") : "none";
      if (seen.at(-1) !== v) seen.push(v);
    };
    new MutationObserver(read).observe(document, { subtree: true, childList: true, attributes: true });
    // The guard flips a class on <html> only: also sample each frame for a second.
    const t0 = performance.now();
    const frame = () => {
      read();
      if (performance.now() - t0 < 3_000) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
    document.addEventListener("DOMContentLoaded", read);
  });

  const outcomes: { ref: string; phases: string[]; ok: boolean }[] = [];
  for (let round = 0; round < ROUNDS; round++) {
    held = true;
    // 30 rounds would pass `create-game` (20 / 10 min): this member's window starts again each round (local DB only).
    if (ROUNDS > 10) await withE2eDb((db) => db.$executeRaw`DELETE FROM rate_limit_windows WHERE key LIKE 'rl:create-game:%'`);
    await page.goto("/play/legend/opera-game?entry=legend");
    await page.waitForURL(/\/game\/[^/?]+$/, { timeout: 120_000, waitUntil: "commit" });
    const ref = gameRef(page);
    await page.getByTestId("study-ready").click({ timeout: 60_000 });
    const board = new ChessBoardHelper(page);
    await board.waitForBoard();
    // 10.Nxb5, then the engine's reply.
    const container = page.getByTestId("game-board-container");
    const before = Number(await container.getAttribute("data-ply"));
    await board.makeMove("c3", "b5");
    await expect.poll(async () => Number(await container.getAttribute("data-ply")), { timeout: 60_000 }).toBeGreaterThanOrEqual(before + 2);
    await board.resign();
    await expect(board.gameResult().first()).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(Math.floor(Math.random() * 100));
    held = false;
    slowGameChunk = round % 2 === 1;
    await page.reload({ waitUntil: "commit" });
    const restart = page.getByTestId("legend-restart-over");
    const ok = await restart.isVisible({ timeout: 0 }).catch(() => false) || (await restart.waitFor({ timeout: 8_000 }).then(() => true).catch(() => false));
    const phases = await page.evaluate(() => (window as unknown as { __phases?: string[] }).__phases ?? []).catch(() => [] as string[]);
    outcomes.push({ ref, phases, ok });
    testInfo.annotations.push({ type: "round", description: `${round + 1}: ${ok ? "finished" : "IN PROGRESS"} · painted ${phases.join(" → ")}` });
    console.log(`ROUND ${round + 1}${slowGameChunk ? " slow-chunk" : ""} ${ok ? "finished" : "IN_PROGRESS"} painted: ${phases.join(" > ")}`);
    await expect.poll(() => status(ref), { timeout: 30_000, message: `round ${round + 1}: the server has the result` }).toBe("COMPLETED");
  }
  const stuck = outcomes.filter((o) => !o.ok).length;
  // Any board state but the finished game painted after the reload (the study phase, the member's or the engine's move).
  const flashed = outcomes.filter((o) => o.phases.some((p) => p !== "ended" && p !== "none" && p !== "hidden" && !p.startsWith("over") && p !== "already_ended")).length;
  console.log(`LEGEND-RESIGN-RELOAD rounds=${ROUNDS} stuck_in_progress=${stuck} painted_in_progress=${flashed}`);
  expect(stuck, "rounds whose reload stayed in progress").toBe(0);
  expect(flashed, "rounds whose reload painted the in-progress board at all").toBe(0);
});

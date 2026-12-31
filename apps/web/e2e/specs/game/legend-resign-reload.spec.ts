// A legend game resigned, then reloaded at once, with dev's latency (fix-r9 item 1; staging c2ef30cd: 12 tries on
// /play/legend/opera-game?entry=legend, play 10.Nxb5, the engine replies, Resign, reload within ~0.1 s of "You resigned":
// 1 in 12 the reloaded page showed the game IN PROGRESS at the opening position for 6.5 s+, 4 in 12 the in-progress
// screen showed ~50 ms before the result; the server answered `phase: "playing"` for about a second after the resign).
// The game's writes reach the server late here too: every complete and checkpoint POST is held ~1 s before it is sent,
// and the reload comes 0–100 ms after the result card. Each round must end on the finished game with its legend
// actions, the server must get the result, and no in-progress board may stay on screen. E2E_REPRO_ROUNDS (default 3)
// sets the number of rounds (the fix-r9 reproduction ran 30).
import { expect, type Page, type Request } from "@playwright/test";
import { refreshSessionClaims, signIn, test } from "../../fixtures/auth";
import { ChessBoardHelper } from "../../fixtures/chess-board";
import { dbFixtureUnavailable, withE2eDb } from "../../fixtures/db";
import { leasePersona } from "../../fixtures/lease";
import { poolEmail, poolSlot } from "../../fixtures/users";

test.describe.configure({ mode: "serial" });
// The held chunk and writes are routed in the page: a service worker would answer the chunk itself. E2E_REPRO_SW=on runs
// with the app's service worker allowed, as in production (the page routes then see only what the worker forwards).
const SW_ON = process.env.E2E_REPRO_SW === "on";
test.use({ serviceWorkers: SW_ON ? "allow" : "block" });
const ROUNDS = Number(process.env.E2E_REPRO_ROUNDS ?? 3);
/** The game page's document: the browser's navigation, or (service worker on) the worker's fetch of it. */
const isDocument = (r: Request) => r.resourceType() === "document" || (SW_ON && r.method() === "GET" && (r.headers()["accept"] ?? "").includes("text/html") && !r.headers()["rsc"]);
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
  await (SW_ON ? page.context() : page).route(/\/api\/games\/[^/]+\/(complete|checkpoint)$/, async (route) => {
    if (held) await new Promise((r) => setTimeout(r, 1_000));
    await route.continue().catch(() => undefined);
  });
  // fix-r10: dev's server also answers the reload's document late. The browser keeps the resigning page alive until the
  // new document arrives, so that page's own `complete` can be answered in between: the server read the game for the new
  // document BEFORE the end landed (route.fetch now), the new document arrives 1.2 s later.
  let slowDocument = false;
  // With the service worker on, the worker answers the navigation; its own network request is routed on the context
  // (PW_EXPERIMENTAL_SERVICE_WORKER_NETWORK_EVENTS=1), not on the page.
  await (SW_ON ? page.context() : page).route(/\/game\/[^/?]+$/, async (route) => {
    if (!isDocument(route.request()) || !slowDocument) return route.continue().catch(() => undefined);
    slowDocument = false;
    console.log(`DOC held (${route.request().resourceType()})`);
    const res = await route.fetch().catch(() => null);
    if (!res) return;
    const body = await res.body();
    await new Promise((r) => setTimeout(r, 1_200));
    await route.fulfill({ response: res, body }).catch(() => undefined);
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

  // Page errors and console errors, for a round that stays in progress (the controller never resumed).
  page.on("pageerror", (e) => console.log(`PAGEERROR ${e.message.slice(0, 300)}`));
  page.on("console", (m) => {
    if (m.type() === "error") console.log(`CONSOLE ${m.text().slice(0, 300)}`);
  });
  const outcomes: { ref: string; phases: string[]; ok: boolean }[] = [];
  for (let round = 0; round < ROUNDS; round++) {
    held = true;
    // 30 rounds would pass `create-game` (20 / 10 min): this member's window starts again each round (local DB only).
    if (ROUNDS > 10) await withE2eDb((db) => db.$executeRaw`DELETE FROM rate_limit_windows WHERE key LIKE 'rl:create-game:%'`);
    await page.setViewportSize(round % 3 === 1 ? { width: 360, height: 740 } : { width: 1280, height: 800 });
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
    // The reload 0–300 ms after the result (a sweep), at 1280 and at 360, with the slow document every other round.
    const delay = (round * 7) % 301;
    await page.waitForTimeout(delay);
    held = false;
    slowGameChunk = round % 4 === 3;
    slowDocument = round % 2 === 0;
    await page.reload({ waitUntil: "commit" });
    const restart = page.getByTestId("legend-restart-over");
    const ok = await restart.isVisible({ timeout: 0 }).catch(() => false) || (await restart.waitFor({ timeout: 8_000 }).then(() => true).catch(() => false));
    const phases = await page.evaluate(() => (window as unknown as { __phases?: string[] }).__phases ?? []).catch(() => [] as string[]);
    outcomes.push({ ref, phases, ok });
    testInfo.annotations.push({ type: "round", description: `${round + 1}: ${ok ? "finished" : "IN PROGRESS"} · painted ${phases.join(" → ")}` });
    const resume = await page.evaluate(() => document.documentElement.getAttribute("data-rc-resume")).catch(() => null);
    console.log(`ROUND ${round + 1} delay=${(round * 7) % 301}${round % 2 === 0 ? " slow-doc" : ""}${slowGameChunk ? " slow-chunk" : ""}${round % 3 === 1 ? " 360" : ""} ${ok ? "finished" : "IN_PROGRESS"} resume=${resume} painted: ${phases.join(" > ")}`);
    await expect.poll(() => status(ref), { timeout: 30_000, message: `round ${round + 1}: the server has the result` }).toBe("COMPLETED");
  }
  const stuck = outcomes.filter((o) => !o.ok).length;
  // Any board state but the finished game painted after the reload (the study phase, the member's or the engine's move).
  const flashed = outcomes.filter((o) => o.phases.some((p) => p !== "ended" && p !== "none" && p !== "hidden" && !p.startsWith("over") && p !== "already_ended")).length;
  console.log(`LEGEND-RESIGN-RELOAD rounds=${ROUNDS} stuck_in_progress=${stuck} painted_in_progress=${flashed}`);
  expect(stuck, "rounds whose reload stayed in progress").toBe(0);
  expect(flashed, "rounds whose reload painted the in-progress board at all").toBe(0);
});

// fix-r10: the bad state forced directly: the server has the end, the device has no journal (removed, or never
// written), and the page is served a render from BEFORE the end (captured while the game was live). The page must show
// the ended game within ~2 s (its reconcile after a reload), and Restart must work on the first press.
test("an empty journal and a stale render of a game the server has ended: the ended game within 2 s; Restart works at once", { tag: ["@p8", "@local-only"] }, async ({ page }, testInfo) => {
  test.skip(!!dbFixtureUnavailable(), "needs the local database");
  test.setTimeout(240_000);
  await signIn(page, poolEmail(poolSlot(testInfo.parallelIndex, 0)), "");
  await leasePersona("learn-fresh", testInfo);
  await refreshSessionClaims(page);
  await page.goto("/play/legend/opera-game?entry=legend");
  await page.waitForURL(/\/game\/[^/?]+$/, { timeout: 120_000, waitUntil: "commit" });
  const ref = gameRef(page);
  // The render of the live game, as the server sends it now.
  const staleHtml = await (await page.request.get(`/game/${ref}`)).text();
  await page.getByTestId("study-ready").click({ timeout: 60_000 });
  const board = new ChessBoardHelper(page);
  await board.waitForBoard();
  await board.resign();
  await expect(board.gameResult().first()).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => status(ref), { timeout: 30_000 }).toBe("COMPLETED");
  // The device forgets the game; the next document is the old render. What the reloaded page paints is recorded.
  await page.evaluate((r) => localStorage.removeItem(`rc:bot:${r}`), ref);
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { __forced: string[] }).__forced = seen;
    const read = () => {
      const ended = document.querySelector('[data-testid="game-result"], [data-testid="legend-restart-over"]');
      const board = document.querySelector("[data-phase]");
      const shown = board && getComputedStyle(board).visibility !== "hidden";
      const v = ended && shown ? "ended" : board ? (shown ? (board.getAttribute("data-phase") ?? "none") : "hidden") : "none";
      if (seen.at(-1) !== v) seen.push(v);
    };
    const t0 = performance.now();
    const frame = () => {
      read();
      if (performance.now() - t0 < 4_000) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
  await (SW_ON ? page.context() : page).route(`**/game/${ref}`, async (route) => {
    if (!isDocument(route.request())) return route.continue();
    console.log(`FORCED stale document served (${route.request().resourceType()})`);
    await route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: staleHtml });
  });
  const t0 = Date.now();
  await page.reload({ waitUntil: "commit" });
  const restart = page.getByTestId("legend-restart-over");
  await expect(restart, "the ended game (the reconcile)").toBeVisible({ timeout: 2_500 });
  const ms = Date.now() - t0;
  testInfo.annotations.push({ type: "reconciled-after-ms", description: String(ms) });
  await page.waitForTimeout(300);
  const painted = await page.evaluate(() => (window as unknown as { __forced?: string[] }).__forced ?? []);
  console.log(`FORCED reconciled-after-ms=${ms} resume=${await page.evaluate(() => document.documentElement.getAttribute("data-rc-resume"))} painted: ${painted.join(" > ")}`);
  // fix-r10: the screen stays hidden until the page has checked the server: the playable board is never painted.
  expect(painted.filter((p) => p !== "none" && p !== "hidden" && p !== "ended"), "painted as playable").toEqual([]);
  await (SW_ON ? page.context() : page).unroute(`**/game/${ref}`);
  // Restart on the first press: a new game.
  const created = page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/games", { timeout: 60_000 });
  await restart.click();
  expect((await created).status()).toBe(201);
  await page.waitForURL((u) => /^\/game\/[^/]+$/.test(u.pathname) && !u.pathname.endsWith(ref), { timeout: 60_000 });
});

// fix-r10 (staging e3085453: on an ordinary reload of a live legend game the board showed once without its last move
// for 52–142 ms): a reload right after the engine's reply, the writes ~1 s late, never paints a position behind the one
// the page had. E2E_REPRO_ROUNDS rounds (default 3).
test("a live legend game reloaded right after the engine's reply never paints an older position", { tag: ["@p8", "@local-only"] }, async ({ page }, testInfo) => {
  test.skip(!!dbFixtureUnavailable(), "needs the local database");
  test.setTimeout(ROUNDS * 90_000 + 60_000);
  await signIn(page, poolEmail(poolSlot(testInfo.parallelIndex, 0)), "");
  await leasePersona("learn-fresh", testInfo);
  await refreshSessionClaims(page);
  await page.route(/\/api\/games\/[^/]+\/(complete|checkpoint)$/, async (route) => {
    await new Promise((r) => setTimeout(r, 1_000));
    await route.continue().catch(() => undefined);
  });
  await page.addInitScript(() => {
    const seen: string[] = [];
    (window as unknown as { __plies: string[] }).__plies = seen;
    const read = () => {
      const b = document.querySelector('[data-testid="game-board-container"]');
      if (!b) return;
      const v = getComputedStyle(b).visibility === "hidden" ? "hidden" : (b.getAttribute("data-ply") ?? "?");
      if (seen.at(-1) !== v) seen.push(v);
    };
    new MutationObserver(read).observe(document, { subtree: true, childList: true, attributes: true });
    const t0 = performance.now();
    const frame = () => {
      read();
      if (performance.now() - t0 < 3_000) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  });
  let behind = 0;
  for (let round = 0; round < ROUNDS; round++) {
    if (ROUNDS > 10) await withE2eDb((db) => db.$executeRaw`DELETE FROM rate_limit_windows WHERE key LIKE 'rl:create-game:%'`);
    await page.goto("/play/legend/opera-game?entry=legend");
    await page.waitForURL(/\/game\/[^/?]+$/, { timeout: 120_000, waitUntil: "commit" });
    await page.getByTestId("study-ready").click({ timeout: 60_000 });
    const board = new ChessBoardHelper(page);
    await board.waitForBoard();
    const container = page.getByTestId("game-board-container");
    const before = Number(await container.getAttribute("data-ply"));
    await board.makeMove("c3", "b5");
    await expect.poll(async () => Number(await container.getAttribute("data-ply")), { timeout: 60_000 }).toBeGreaterThanOrEqual(before + 2);
    const ply = Number(await container.getAttribute("data-ply"));
    await page.waitForTimeout((round * 11) % 151);
    const ref = gameRef(page);
    await page.reload({ waitUntil: "commit" });
    try {
      await expect.poll(async () => Number(await container.getAttribute("data-ply").catch(() => "0")), { timeout: 30_000 }).toBe(ply);
    } catch (err) {
      // What the page resumed from, this device's journal and the server's row, for the failure's report.
      const local = await page.evaluate((r) => ({ resume: document.documentElement.getAttribute("data-rc-resume"), journal: localStorage.getItem(`rc:bot:${r}`), url: location.pathname }), ref);
      const server = await withE2eDb(async (db) => (await db.$queryRaw<unknown[]>`SELECT status::text AS status, "plyCount", meta->'rev' AS rev FROM games WHERE "referenceId" = ${ref}`)[0]);
      console.log(`LIVE FAIL round ${round + 1} ref=${ref} local=${JSON.stringify(local).slice(0, 400)} server=${JSON.stringify(server)}`);
      throw err;
    }
    await page.waitForTimeout(500);
    const plies = await page.evaluate(() => (window as unknown as { __plies?: string[] }).__plies ?? []);
    const older = plies.filter((p) => p !== "hidden" && p !== "?" && Number(p) < ply);
    if (older.length) behind++;
    console.log(`LIVE ROUND ${round + 1} ply=${ply} painted: ${plies.join(" > ")}`);
    // End this game (and let the end land), so the next round starts a new one.
    await board.resign();
    await expect(board.gameResult().first()).toBeVisible({ timeout: 30_000 });
    await expect.poll(() => status(ref), { timeout: 30_000 }).toBe("COMPLETED");
  }
  console.log(`LIVE-RELOAD rounds=${ROUNDS} painted_older=${behind}`);
  expect(behind, "rounds that painted a position older than the page had").toBe(0);
});

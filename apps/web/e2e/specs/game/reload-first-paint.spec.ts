// fix-r11 item 2 (staging 380c3cda: on an ordinary reload of a game in progress, 1 of 10 legend reloads showed the
// opening position for ~47 ms and 1 of 3 bot-game reloads the board without its last move for 34 ms). A per-frame
// logger, installed by an init script before any of the page's own code, records from the very first frame what the
// board shows and whether it is on screen: its ply, its piece count, its computed visibility and whether a hit test at
// the board's centre lands on it (a hidden element is never hit). A round fails when a frame has the board on screen at
// a ply older than the page had before the reload.
//
// E2E_PAINT_ROUNDS rounds per kind (default 3); E2E_REPRO_SW=on lets the app's service worker run (production);
// E2E_PAINT_CPU=<n> slows the CPU n× (Chromium), which stretches every gap between parse, style and hydration.
import { randomUUID } from "node:crypto";
import { expect, type Page } from "@playwright/test";
import { refreshSessionClaims, signIn, test } from "../../fixtures/auth";
import { ChessBoardHelper } from "../../fixtures/chess-board";
import { dbFixtureUnavailable, withE2eDb } from "../../fixtures/db";
import { leasePersona } from "../../fixtures/lease";
import { poolEmail, poolSlot } from "../../fixtures/users";

test.describe.configure({ mode: "serial" });
const ROUNDS = Number(process.env.E2E_PAINT_ROUNDS ?? 3);
const SW_ON = process.env.E2E_REPRO_SW === "on";
const CPU = Number(process.env.E2E_PAINT_CPU ?? 1);
test.use({ serviceWorkers: SW_ON ? "allow" : "block" });

type Frame = { t: number; g: boolean; ply: number | null; pcs: number; vis: string; hit: boolean };

/** The per-frame logger (runs in the page before its own scripts). */
function installLogger() {
  const frames: Frame[] = [];
  (window as unknown as { __frames: Frame[] }).__frames = frames;
  let last = "";
  const read = () => {
    const b = document.querySelector<HTMLElement>('[data-testid="game-board-container"]');
    const g = document.documentElement.hasAttribute("data-rc-bot-resuming");
    let f: Frame;
    if (!b) f = { t: Math.round(performance.now()), g, ply: null, pcs: 0, vis: "none", hit: false };
    else {
      const r = b.getBoundingClientRect();
      const at = r.width > 0 ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
      f = {
        t: Math.round(performance.now()),
        g,
        ply: Number(b.getAttribute("data-ply")),
        pcs: b.querySelectorAll("[data-piece]").length,
        vis: getComputedStyle(b).visibility,
        hit: !!at && b.contains(at),
      };
    }
    const key = `${f.g}|${f.ply}|${f.pcs}|${f.vis}|${f.hit}`;
    if (key !== last) {
      last = key;
      frames.push(f);
    }
  };
  new MutationObserver(read).observe(document, { subtree: true, childList: true, attributes: true });
  const t0 = performance.now();
  const frame = () => {
    read();
    if (performance.now() - t0 < 4_000) requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}

const show = (fs: Frame[]) => fs.map((f) => `${f.t}:${f.g ? "G" : "-"}:${f.ply ?? "x"}/${f.pcs}:${f.vis}${f.hit ? ":HIT" : ""}`).join(" ");

async function startGame(page: Page, kind: "bot" | "legend"): Promise<string> {
  const body =
    kind === "bot"
      ? { mode: "BOT", start: { kind: "initial" }, color: "w", botElo: 800, tc: { initialSeconds: 300, incrementSeconds: 0 } }
      : { mode: "LEGEND_BOT", start: { kind: "legend_position", slug: "opera-game" }, entry: "catalogue" };
  const res = await page.request.post("/api/games", { data: body, headers: { "Idempotency-Key": randomUUID() } });
  expect(res.status(), await res.text()).toBe(201);
  return ((await res.json()) as { data: { game: { ref: string } } }).data.game.ref;
}

test("an ordinary reload of a game in progress never paints an older position, from the first frame", { tag: ["@p8", "@local-only"] }, async ({ page }, testInfo) => {
  test.skip(!!dbFixtureUnavailable(), "needs the local database");
  test.setTimeout(ROUNDS * 2 * 90_000 + 60_000);
  await signIn(page, poolEmail(poolSlot(testInfo.parallelIndex, 0)), "");
  await leasePersona("learn-fresh", testInfo);
  await refreshSessionClaims(page);
  if (CPU > 1) await (await page.context().newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate: CPU });
  await page.addInitScript(installLogger);
  const bad: string[] = [];
  for (let round = 0; round < ROUNDS; round++) {
    for (const kind of ["legend", "bot"] as const) {
      // Two games a round: this member's create-game window (20 / 10 min, shared with the specs before) starts again.
      await withE2eDb((db) => db.$executeRaw`DELETE FROM rate_limit_windows WHERE key LIKE 'rl:create-game:%'`);
      const ref = await startGame(page, kind);
      await page.goto(`/game/${ref}`);
      const board = new ChessBoardHelper(page);
      if (kind === "legend") await page.getByTestId("study-ready").click({ timeout: 60_000 });
      await board.waitForBoard();
      const container = page.getByTestId("game-board-container");
      const ply = async () => Number(await container.getAttribute("data-ply"));
      // Moves the server has not got (it checkpoints every 10 plies): one move and the engine's reply, twice for the bot.
      const before = await ply();
      if (kind === "legend") await board.makeMove("c3", "b5");
      else {
        await board.makeMove("e2", "e4");
        await expect.poll(ply, { timeout: 60_000 }).toBeGreaterThanOrEqual(before + 2);
        await board.makeMove("d2", "d4");
      }
      await expect.poll(ply, { timeout: 60_000 }).toBeGreaterThanOrEqual(before + (kind === "legend" ? 2 : 4));
      const expected = await ply();
      await page.waitForTimeout((round * 13) % 120);
      await page.reload({ waitUntil: "commit" });
      await expect.poll(async () => Number(await container.getAttribute("data-ply").catch(() => "0")), { timeout: 30_000 }).toBe(expected);
      await page.waitForTimeout(600);
      const frames = await page.evaluate(() => (window as unknown as { __frames?: Frame[] }).__frames ?? []);
      const older = frames.filter((f) => f.ply !== null && f.ply < expected && f.vis !== "hidden" && f.hit);
      const markupOlder = frames.filter((f) => f.ply !== null && f.ply < expected);
      console.log(`PAINT ${kind} round ${round + 1} expected=${expected} on-screen-older=${older.length} markup-older=${markupOlder.length} frames: ${show(frames)}`);
      if (older.length) bad.push(`${kind} ${round + 1}`);
      await board.resign();
      await expect(board.gameResult().first()).toBeVisible({ timeout: 30_000 });
    }
  }
  console.log(`RELOAD-FIRST-PAINT rounds=${ROUNDS} sw=${SW_ON ? "on" : "off"} cpu=${CPU} on_screen_older=${bad.length}`);
  expect(bad, "rounds whose reload put an older position on screen").toEqual([]);
});

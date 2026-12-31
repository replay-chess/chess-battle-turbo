// 2026-12-04 staging pass (6f3c1edb, m17 round 2): a 15+10 bot game's clock went UP after a reload (14:52 → 15:11).
// The page sends its line to the server every 10 plies (a keepalive fetch) and when it is hidden (a beacon). A reload
// after such a checkpoint, before the next move, finds the server snapshot exactly as new as the local journal; the
// resume took the snapshot (its rev was not NEWER) and the clock went back to its value after the last move, increment
// included: the time already spent on the current turn was given back. Round 1's journal `running` clock was only read
// when the journal was strictly newer. A real reload on a production build, member to move right after the 10-ply
// checkpoint, then once more with the engine thinking: no clock may read more after the reload than before it.
import { expect, test, type Seat } from "../../fixtures/games";
import { botStartControl } from "../../fixtures/play-start";
import { p2 } from "./tags";

/** "14:52" → 892; "9.4" (tenths under 10 s) → 9. */
function seconds(text: string): number {
  const t = text.trim();
  const m = /^(?:(\d+):)?(\d{1,2})(?:\.\d)?$/.exec(t);
  if (!m) throw new Error(`not a clock: ${t}`);
  return Number(m[1] ?? 0) * 60 + Number(m[2]);
}

async function clocks(page: Seat["page"]): Promise<{ w: number; b: number; ply: number }> {
  // One read of both clocks and the ply (the engine may answer between two separate reads).
  const r = await page.evaluate(() => {
    const read = (s: string) => document.querySelector(`[data-testid="clock-${s}"]`)?.textContent ?? "";
    const ply = Number(document.querySelector('[data-testid="game-board-container"]')?.getAttribute("data-ply") ?? "-1");
    return { w: read("w"), b: read("b"), ply };
  });
  return { w: seconds(r.w), b: seconds(r.b), ply: r.ply };
}

test.describe("bot game clock across a reload", { tag: p2("@local-only") }, () => {
  test("15+10: a reload never gives time back (member to move after the 10-ply checkpoint, then engine thinking)", async ({ seat }) => {
    test.setTimeout(360_000);
    const me = await seat("K");
    const page = me.page;
    await page.goto("/play?tab=bot&tc=15%2B10&color=white&strength=400", { timeout: 180_000 });
    const start = botStartControl(page);
    await start.waitFor({ state: "visible", timeout: 180_000 });
    await start.click();
    await page.waitForURL(/\/game\//, { timeout: 120_000 });
    await me.waitPhase("bot", 120_000);
    expect(await me.color()).toBe("w");
    const board = page.locator('[data-testid="game-board-container"]');
    await expect(page.getByTestId("clock-w")).toContainText(/^1[45]:\d\d$/);

    // Five full moves: the clocks run, the increment was added, and the page sent its 10-ply checkpoint (keepalive).
    const checkpoint = page.waitForResponse((r) => r.request().method() === "POST" && /\/api\/games\/[^/]+\/checkpoint$/.test(new URL(r.url()).pathname), {
      timeout: 180_000,
    });
    for (let i = 0; i < 5; i++) {
      await expect(board).toHaveAttribute("data-current-turn", "w", { timeout: 60_000 });
      const p = await me.ply();
      await me.board.playValidMove("w");
      await me.waitPly(p + 2, 60_000);
    }
    expect((await checkpoint).status()).toBe(204);
    await expect(board).toHaveAttribute("data-current-turn", "w", { timeout: 60_000 });

    // 1. The member to move: White's clock runs for a few seconds, then the page reloads (the server is level).
    await page.waitForTimeout(6_000);
    const before = await clocks(page);
    await page.reload({ timeout: 180_000 });
    await me.waitPhase("bot", 120_000);
    await me.waitPly(before.ply, 30_000);
    await expect(page.getByTestId("clock-w")).toHaveAttribute("data-running", "", { timeout: 30_000 });
    await page.waitForTimeout(1_500); // past the server-rendered first paint: the controller has resumed
    const after = await clocks(page);
    expect(after.w, `White's clock read ${before.w} s before the reload and ${after.w} s after it`).toBeLessThanOrEqual(before.w);
    expect(after.b, "Black's clock did not change").toBeLessThanOrEqual(before.b);

    // 2. The engine thinking: the member moves and the page reloads at once.
    const p = await me.ply();
    await me.board.playValidMove("w");
    await me.waitPly(p + 1, 30_000);
    const mid = await clocks(page);
    await page.reload({ timeout: 180_000 });
    await me.waitPhase("bot", 120_000);
    await expect(page.getByTestId("clock-b")).toBeVisible({ timeout: 30_000 });
    const resumed = await clocks(page);
    expect(resumed.w, `White's clock read ${mid.w} s before the reload and ${resumed.w} s after it`).toBeLessThanOrEqual(mid.w);
    // Black's clock can only be compared while the engine has not answered yet (its move adds the increment).
    if (resumed.ply === mid.ply) expect(resumed.b, `the engine's clock read ${mid.b} s before the reload and ${resumed.b} s after it`).toBeLessThanOrEqual(mid.b);

    await me.board.resign();
    await expect(page.getByTestId("game-result")).toBeVisible({ timeout: 30_000 });
  });
});

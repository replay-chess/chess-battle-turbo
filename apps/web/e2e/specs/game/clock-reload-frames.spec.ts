// Fix round 7 (staging run 9, item 3 of fix round 6 "still happens"): after a reload of a running bot game the clock
// first painted a stale, HIGHER value for 70-300 ms ("5:00" then 4:32; "4:56" then 4:18), three reloads in a row
// against Engine 800. Round 6 coloured the digits transparent while the device journal was not read yet, but the
// server-rendered checkpoint value was still the chip's text (what a reader, a screen reader or a copy sees).
//
// This spec samples both clocks from the very first parse of the reloaded document: a MutationObserver (every text
// change, synchronously) and every animation frame, for 1.5 s after reload(). No sample may read more than the value
// shown just before the reload (equality and a normal decrease are fine; a placeholder without digits is not a value),
// from the document's first parse until 1.5 s after the first real value.
// Bot (Engine 800, 5+0), legend (LEGEND_BOT from the Opera position, 5+0) and online (friend 5+0) games, three reloads
// each for the bot game as the tester did.
import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { byColor, expect, playLine, startSeeded, test, type Seat } from "../../fixtures/games";
import { clearLiveGames } from "../play/_lib/queue";
import { botStartControl } from "../../fixtures/play-start";
import { p2 } from "./tags";

const SAMPLER = `(() => {
  if (window.__clkSamples) return;
  const samples = [];
  window.__clkSamples = samples;
  const read = (via) => {
    for (const side of ["w", "b"]) {
      for (const el of document.querySelectorAll('[data-testid="clock-' + side + '"]')) {
        samples.push({ t: performance.now(), via, side, text: (el.textContent || "").trim(), pending: el.hasAttribute("data-pending"), running: el.hasAttribute("data-running") });
      }
    }
  };
  new MutationObserver(() => read("mutation")).observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["data-pending", "data-running"] });
  const frame = () => { read("frame"); if (performance.now() < 15000) requestAnimationFrame(frame); };
  requestAnimationFrame(frame);
})();`;

type Sample = { t: number; via: string; side: "w" | "b"; text: string; pending: boolean; running: boolean };

/** "4:32" → 272; "9.4" → 9.4; anything without clock digits (a placeholder) → null. */
function seconds(text: string): number | null {
  const m = /^(?:(\d+):)?(\d{1,2})(?:\.(\d))?$/.exec(text.trim());
  if (!m) return null;
  return Number(m[1] ?? 0) * 60 + Number(m[2]) + (m[3] ? Number(m[3]) / 10 : 0);
}

async function readClocks(page: Page): Promise<{ w: number; b: number }> {
  const r = await page.evaluate(() => {
    const read = (s: string) => document.querySelector(`[data-testid="clock-${s}"]`)?.textContent ?? "";
    return { w: read("w"), b: read("b") };
  });
  const w = seconds(r.w);
  const b = seconds(r.b);
  if (w === null || b === null) throw new Error(`clocks not readable before the reload: ${r.w} / ${r.b}`);
  return { w, b };
}

/**
 * Reloads `page` with the sampler installed and checks every sample of the first 1.5 s against `before`. Returns the
 * samples (for the message) after the board is back.
 */
async function reloadAndSample(page: Page, label: string, waitBack: () => Promise<void>): Promise<void> {
  const before = await readClocks(page);
  await page.reload({ timeout: 180_000, waitUntil: "commit" });
  await waitBack();
  // Every sample from the document's first parse until 1.5 s after the first clock value (a slow phone build hydrates
  // later than 1.5 s after the navigation started).
  const until = await page
    .waitForFunction(
      () => {
        const s = (window as unknown as { __clkSamples?: Sample[] }).__clkSamples ?? [];
        const first = s.find((x) => /\d/.test(x.text) && !x.pending);
        return first && performance.now() > first.t + 1_500 ? first.t + 1_500 : false;
      },
      undefined,
      { timeout: 30_000 },
    )
    .then((h) => h.jsonValue() as Promise<number>);
  const samples = (await page.evaluate(() => (window as unknown as { __clkSamples?: Sample[] }).__clkSamples ?? [])) as Sample[];
  const early = samples.filter((s) => s.t <= until);
  const higher = early.filter((s) => {
    const v = seconds(s.text);
    // Whole seconds on screen: a value read as 4:32 before may still read 4:32 after (equality is fine).
    return v !== null && Math.floor(v) > Math.floor(before[s.side]);
  });
  const show = (s: Sample) => `${Math.round(s.t)}ms ${s.via} ${s.side}=${s.text}${s.pending ? " (pending)" : ""}${s.running ? " (running)" : ""}`;
  expect(
    higher.map(show),
    `${label}: before the reload w=${before.w} b=${before.b}; samples above it: ${higher.slice(0, 6).map(show).join(" | ")}`,
  ).toEqual([]);
}

async function playUntilMemberToMove(me: Seat, moves: number): Promise<void> {
  const board = me.page.locator('[data-testid="game-board-container"]');
  const color = (await me.color())!;
  for (let i = 0; i < moves; i++) {
    await expect(board).toHaveAttribute("data-current-turn", color, { timeout: 60_000 });
    const p = await me.ply();
    await me.board.playValidMove(color);
    await me.waitPly(p + 2, 60_000);
  }
  await expect(board).toHaveAttribute("data-current-turn", color, { timeout: 60_000 });
}

test.describe("clocks after a reload never show a stale higher value", { tag: p2("@local-only") }, () => {
  test("bot game (Engine 800, 5+0): three reloads, sampled every frame", { tag: ["@smoke"] }, async ({ seat }) => {
    test.setTimeout(420_000);
    const me = await seat("K");
    const page = me.page;
    await page.addInitScript(SAMPLER);
    await page.goto("/play?tab=bot&tc=5%2B0&color=white&strength=800", { timeout: 180_000 });
    const start = botStartControl(page);
    await start.waitFor({ state: "visible", timeout: 180_000 });
    await start.click();
    await page.waitForURL(/\/game\//, { timeout: 120_000 });
    await me.waitPhase("bot", 120_000);
    await playUntilMemberToMove(me, 2);
    for (let i = 1; i <= 3; i++) {
      // The member's clock runs for a while (the server's checkpoint falls behind it), then the page reloads.
      await page.waitForTimeout(4_000 + i * 1_500);
      await reloadAndSample(page, `bot reload ${i}`, () => me.waitPhase("bot", 120_000));
      if (i < 3) await playUntilMemberToMove(me, 1);
    }
    await me.board.resign();
    await expect(page.getByTestId("game-result")).toBeVisible({ timeout: 30_000 });
  });

  test("legend game (Opera position, 5+0): reload while the member's clock runs", async ({ seat }) => {
    test.setTimeout(300_000);
    const me = await seat("L");
    const page = me.page;
    await page.addInitScript(SAMPLER);
    const created = await page.request.post("/api/games", {
      data: { mode: "LEGEND_BOT", start: { kind: "legend_position", slug: "opera-game" }, entry: "catalogue", tc: { initialSeconds: 300, incrementSeconds: 0 } },
      headers: { "Idempotency-Key": randomUUID() },
    });
    expect(created.status(), await created.text()).toBe(201);
    const ref = ((await created.json()) as { data: { game: { ref: string } } }).data.game.ref;
    await me.open(ref);
    await me.waitPhase("bot", 120_000);
    await playUntilMemberToMove(me, 1);
    for (let i = 1; i <= 2; i++) {
      await page.waitForTimeout(5_000);
      await reloadAndSample(page, `legend reload ${i}`, () => me.waitPhase("bot", 120_000));
    }
    await me.board.resign();
    await expect(page.getByTestId("game-result")).toBeVisible({ timeout: 30_000 });
  });

  test("online game (5+0): the player to move and the waiting player reload", async ({ seat, seedGame }) => {
    test.setTimeout(300_000);
    await clearLiveGames(["M", "N"]);
    const a = await seat("M");
    const b = await seat("N");
    await a.page.addInitScript(SAMPLER);
    await b.page.addInitScript(SAMPLER);
    const g = await seedGame("G-THREEFOLD", a, b);
    await startSeeded(a, b, g.ref);
    const s = await byColor(a, b);
    await playLine(s, ["e2e4", "e7e5", "g1f3"]);
    // Black to move: Black's clock runs. Black reloads, then White (waiting) reloads.
    await s.b.page.waitForTimeout(5_000);
    await reloadAndSample(s.b.page, "online, the player to move", () => s.b.waitPly(3, 120_000));
    await s.b.page.waitForTimeout(3_000);
    await reloadAndSample(s.w.page, "online, the waiting player", () => s.w.waitPly(3, 120_000));
    await s.w.board.resign();
  });
});

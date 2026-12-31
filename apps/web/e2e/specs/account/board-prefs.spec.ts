// The synced Board settings honoured by a live human game (phase-10 plan §4.6 "Moving pieces", §12.8 P2 row:
// "premove `off` blocks premoves in a human game"; §13 WP2.4 "premove/auto-queen honoured in a P2 game spec").
// Two pool users leased to `p10-profile` (slot 0) and `p10-rival` (slot 1) save "Premoves: Off" and "Always promote to
// a queen" through ME-3b BEFORE the game exists (so the game pages load them; no reload inside the first-move window),
// then play a live human game from the standard start (P2's seeded fixture G-THREEFOLD, the first member White).
//   - Off: on the opponent's turn a click-click on the player's own piece queues no premove (no ghost, phase stays).
//   - Auto-queen: 1.e4 d5 2.exd5 c6 3.dxc6 Nf6 4.cxb7 Nbd7 5.bxa8 promotes without the picker: a white queen on a8.
// Every move waits until the mover's page shows its own turn at the expected ply (a click that lands before the
// opponent's move reached that page would otherwise be a premove attempt).
import type { Page } from "@playwright/test";
import { mergeTests } from "@playwright/test";
import { expect, signIn, test as authTest } from "../../fixtures/auth";
import { test as leaseTest } from "../../fixtures/lease";
import { withE2eDb } from "../../fixtures/db";
import { resolveFixtureUser, seedGameFixture } from "../../../scripts/dev/seed-game-fixtures";
import { P10 } from "./_settings";

const test = mergeTests(authTest, leaseTest);

const board = (p: Page) => p.getByTestId("game-board-container");
const color = (p: Page) => board(p).getAttribute("data-player-color");
const ply = async (p: Page) => Number(await board(p).getAttribute("data-ply"));

async function savePrefs(p: Page, patch: unknown): Promise<void> {
  const res = await p.request.patch("/api/me/preferences", { data: { patch, baseVersion: 0 } });
  expect(res.status(), await res.text()).toBe(200);
}

// Leases a persona other spec files lease too (fixtures/users.test.ts: serial mode in all of them).
test.describe.configure({ mode: "serial" });

test.describe("board prefs in a live game", { tag: [P10] }, () => {
  test("premove Off queues nothing on the opponent's turn; auto-queen promotes without the picker", async ({ browser, leasePersona }) => {
    test.setTimeout(360_000);
    const a = await leasePersona("p10-profile", 0);
    const b = await leasePersona("p10-rival", 1);
    const ctxA = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const ctxB = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const pa = await ctxA.newPage();
    const pb = await ctxB.newPage();
    await signIn(pa, a.email, "", { landing: "/settings/board" });
    await signIn(pb, b.email, "", { landing: "/settings/board" });
    // Both save both settings (premove Off matters to Black here, auto-queen to White).
    const prefs = { board: { autoQueen: true, premove: "off" } };
    await savePrefs(pa, prefs);
    await savePrefs(pb, prefs);

    // A live human game from the standard start for exactly these two members: P2's seeded fixture G-THREEFOLD
    // (WAITING, 5+0, `a` White), written by the same fixture writer the P2 game specs use; both open it and it starts.
    // (The legacy create-game picks a random legend position; P9's challenges need play-hub-v3, off in the @p10 env.)
    const ref = await withE2eDb(async (db) => {
      const w = await resolveFixtureUser(db, a.email);
      const bl = await resolveFixtureUser(db, b.email);
      return (await seedGameFixture(db, "G-THREEFOLD", { white: w, black: bl })).ref;
    });
    await Promise.all([pa.goto(`/game/${ref}`, { waitUntil: "domcontentloaded" }), pb.goto(`/game/${ref}`, { waitUntil: "domcontentloaded" })]);
    const white = pa;
    const black = pb;
    await expect(board(white)).toHaveAttribute("data-player-color", "w", { timeout: 90_000 });
    await expect(board(black)).toHaveAttribute("data-player-color", "b", { timeout: 90_000 });
    await expect(board(white)).toHaveAttribute("data-game-started", "true", { timeout: 90_000 });
    expect(await ply(white), "the standard start").toBe(0);

    let plies = await ply(white);
    const move = async (p: Page, from: string, to: string) => {
      const me = await color(p);
      await expect(board(p)).toHaveAttribute("data-ply", String(plies), { timeout: 30_000 });
      await expect(board(p)).toHaveAttribute("data-current-turn", me ?? "", { timeout: 30_000 });
      await p.locator(`[data-square="${from}"]`).click();
      await p.locator(`[data-square="${to}"]`).click();
      plies += 1;
      await expect(board(white)).toHaveAttribute("data-ply", String(plies), { timeout: 30_000 });
      await expect(board(black)).toHaveAttribute("data-ply", String(plies), { timeout: 30_000 });
    };

    await move(white, "e2", "e4");
    await move(black, "d7", "d5");
    // White to move: Black (premove Off) tries a premove on White's turn; nothing is queued.
    await expect(board(white)).toHaveAttribute("data-current-turn", "w");
    await black.locator('[data-square="g8"]').click();
    await black.locator('[data-square="f6"]').click();
    await expect(black.locator(".rc-bd-ghost")).toHaveCount(0);
    await expect(board(black)).not.toHaveAttribute("data-phase", "premove");
    await move(white, "e4", "d5");
    // Still nothing played for Black by itself: the ply waits for Black's own move.
    await expect(board(black)).toHaveAttribute("data-ply", String(plies));
    await expect(black.locator(".rc-bd-ghost")).toHaveCount(0);
    await move(black, "c7", "c6");
    await move(white, "d5", "c6");
    await move(black, "g8", "f6");
    await move(white, "c6", "b7");
    await move(black, "b8", "d7");
    // White (auto-queen on) promotes with no picker.
    await expect(board(white)).toHaveAttribute("data-current-turn", "w", { timeout: 30_000 });
    await white.locator('[data-square="b7"]').click();
    await white.locator('[data-square="a8"]').click();
    await expect(white.locator("[data-rc-bd-promo]")).toHaveCount(0);
    plies += 1;
    await expect(board(white)).toHaveAttribute("data-ply", String(plies), { timeout: 30_000 });
    await expect(white.locator('[data-square="a8"] img[alt="White queen"]')).toBeVisible();
    await ctxA.close();
    await ctxB.close();
  });
});

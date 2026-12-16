// One Idempotency-Key per press (fix-r5 F1; staging 2026-12-16 N1: after a finished bot game, Play the Bot with the
// SAME settings in the same tab answered 201 `Idempotent-Replayed: true` with the FINISHED game, because the client
// kept the key in sessionStorage per settings hash for 60 s after the creation).
//   - bot: finish a bot game, press Play the Bot again at once with identical settings → a NEW game, no replay header;
//   - legend practice: Restart and Rematch pressed twice from the same finished game (the second time after going back
//     to it) → a new game each time, never the game the first press made;
//   - friend challenge: create, cancel, create with the same options → a new code.
// Data: users A (bot, challenge) and the leased `learn-fresh` persona (legend); every row written by the real routes.
import { expect, mergeTests, type Page, type Response } from "@playwright/test";
import { refreshSessionClaims, signIn, test as authTest } from "../../fixtures/auth";
import { ChessBoardHelper } from "../../fixtures/chess-board";
import { dbFixtureUnavailable, endStaleLiveGames } from "../../fixtures/db";
import { leasePersona } from "../../fixtures/lease";
import { PLAY_BOT_PATH, botStartControl } from "../../fixtures/play-start";
import { test as telemetryTest } from "../../fixtures/telemetry";
import { poolEmail, poolSlot } from "../../fixtures/users";
import { clickReady } from "../play/_lib/challenge";

const test = mergeTests(authTest, telemetryTest);
// The legend test leases `learn-fresh`, which other files lease too (fixtures/users.test.ts rule 2).
test.describe.configure({ mode: "serial" });
const gameRef = (page: Page) => new URL(page.url()).pathname.split("/")[2]!;
const isCreate = (r: Response) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/games";

/** Clicks `press` and returns the POST /api/games answer it caused and the game page it landed on. */
async function create(page: Page, press: () => Promise<void>, notRef: readonly string[]): Promise<{ ref: string; replayed: string | null; status: number }> {
  const answer = page.waitForResponse(isCreate, { timeout: 60_000 });
  await press();
  const res = await answer;
  await page.waitForURL((u) => /^\/game\/[^/]+$/.test(u.pathname) && !notRef.some((r) => u.pathname.endsWith(r)), { timeout: 60_000, waitUntil: "commit" }).catch(() => undefined);
  return { ref: gameRef(page), replayed: res.headers()["idempotent-replayed"] ?? null, status: res.status() };
}

async function resignNow(page: Page): Promise<void> {
  const board = new ChessBoardHelper(page);
  await board.waitForBoard();
  await board.resign();
  await expect(board.gameResult()).toBeVisible({ timeout: 30_000 });
}

test.describe("one Idempotency-Key per intent @p2", () => {
  test("Play the Bot again with the same settings right after a finished game starts a NEW game", { tag: ["@local-only"] }, async ({ authedPage: page }) => {
    test.setTimeout(240_000);
    await page.goto(PLAY_BOT_PATH);
    const first = await create(page, () => botStartControl(page).click(), []);
    expect(first.status).toBe(201);
    await resignNow(page);

    // Same tab session (sessionStorage kept), same settings, at once.
    await page.goto(PLAY_BOT_PATH);
    await botStartControl(page).waitFor({ state: "visible", timeout: 90_000 });
    const second = await create(page, () => botStartControl(page).click(), [first.ref]);
    expect(second.replayed, "the second press is a new intent, never a replay").toBeNull();
    expect(second.status).toBe(201);
    expect(second.ref).not.toBe(first.ref);
    await resignNow(page);
  });

  test("legend practice: Restart and Rematch pressed again from the same finished game make new games", { tag: ["@local-only", "@p8"] }, async ({ page }, testInfo) => {
    test.setTimeout(420_000);
    await signIn(page, poolEmail(poolSlot(testInfo.parallelIndex, 0)), "");
    await leasePersona("learn-fresh", testInfo);
    await refreshSessionClaims(page);

    await page.goto("/play/legend/kasparov-topalov-1999?entry=catalogue");
    await page.waitForURL(/\/game\/[^/?]+$/, { timeout: 120_000, waitUntil: "commit" });
    const origin = gameRef(page);
    await page.getByTestId("study-ready").click({ timeout: 60_000 });
    await resignNow(page);

    const made: string[] = [origin];
    for (const action of ["legend-restart-over", "legend-rematch", "legend-restart-over", "legend-rematch"] as const) {
      await page.goto(`/game/${origin}`);
      await expect(page.getByTestId(action)).toBeVisible({ timeout: 60_000 });
      const next = await create(page, () => page.getByTestId(action).click(), made);
      expect(next.status, action).toBe(201);
      expect(next.replayed, `${action}: never a replay of the game an earlier press made`).toBeNull();
      expect(made, action).not.toContain(next.ref);
      made.push(next.ref);
      await resignNow(page);
    }
  });

  test("a friend challenge created again after a cancel is a new link", { tag: ["@p9"] }, async ({ authedPage: page }) => {
    test.setTimeout(180_000);
    if (!dbFixtureUnavailable()) await endStaleLiveGames([process.env.E2E_USER_A_EMAIL!]);
    const codes: string[] = [];
    for (let i = 0; i < 2; i++) {
      await page.goto("/play?tab=friend");
      await expect(page.locator('[data-testid="play-hub"][data-ready][data-tab="friend"]')).toHaveCount(1, { timeout: 90_000 });
      const answer = page.waitForResponse((r) => r.request().method() === "POST" && new URL(r.url()).pathname === "/api/challenges", { timeout: 60_000 });
      await clickReady(page, "hub-cta");
      const res = await answer;
      expect(res.status()).toBe(201);
      expect(res.headers()["idempotent-replayed"] ?? null).toBeNull();
      await page.waitForURL(/\/play\/friend\/[A-Z0-9]+/, { timeout: 60_000 });
      codes.push(new URL(page.url()).pathname.split("/").pop()!);
      await clickReady(page, "challenge-cancel");
      await expect(page.getByTestId("challenge-share")).toHaveAttribute("data-state", "cancelled", { timeout: 30_000 });
    }
    expect(codes[1]).not.toBe(codes[0]);
  });
});

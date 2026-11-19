// T14 / T15 (phase-02 plan 1.2, 5.3, 12.6) † @smoke: a bot game from /play ("Play the Machine") runs on the device:
// the engine loads (R2 base URL or the same-origin /workers/sf18-<hash>/ fallback) and `engine_init{ok}` fires once;
// Hint twice (piece, then arrow + SAN), Undo (your move and the reply), a reload resumes at the same ply, resign
// completes exactly once; `bot_game_started` and `bot_game_completed{hints: 2, undos: 1}` reach the sink once each.
import type { Request } from "@playwright/test";
import { expect, expectOneGameScreen, expectServerEvents, finishedSnapshot, seatLetters, test } from "../../fixtures/games";
import { gameTags, p2 } from "./tags";
import { clickBotStart } from "../../fixtures/play-start";

/** play-hub-v3 on for the server under test (the same reading as playwright.config.ts P9_FLAGS_ON). */
const P9_HUB_ON = /(?:^|,)\s*play-hub-v3:on\b/.test(process.env.FLAGS_OVERRIDE ?? "") || process.env.E2E_PLAY_HUB_V3 === "on";

test.describe("bot game", { tag: p2("@smoke", "@local-only") }, () => {
  test(
    "play the machine: hint ×2, undo, reload, resign",
    { tag: [...gameTags("state", ["bot"]), "@state:V3GameBot.bot"] },
    async ({ seat, telemetry }, testInfo) => {
      test.setTimeout(300_000);
      // Another user on the phone project: the desktop copy runs at the same time in CI and the bot_game_* counts are
      // per user (seatLetters).
      const [letter] = seatLetters(testInfo, ["E"], ["G"]);
      const me = await seat(letter);
      const page = me.page;
      const requests: string[] = [];
      page.on("request", (r: Request) => {
        const u = new URL(r.url());
        if (u.pathname.startsWith("/workers/") || u.pathname.startsWith("/api/games") || u.hostname !== "localhost") requests.push(`${r.method()} ${u.host}${u.pathname}`);
      });

      // The sign-in landed on `/`, which sends a member to /home (P5), and Home holds the user room (live counts and
      // import rows): that page's socket is not the game's. Count from here on (regression: bot-game-home-socket, CI
      // 43599091643: "no socket connection while the bot game is played", received 1 on both projects).
      // The legacy page's Start, or the hub's Bot tab CTA with play-hub-v3 on: either creates the game (POST /api/games).
      // With the flag on the hub holds the user room too (challenge toasts, match found in another tab), so the count
      // starts on the game page (regression round 1: received 3 on both projects).
      await clickBotStart(page);
      await page.waitForURL(/\/game\//, { timeout: 120_000 });
      const connectionsBefore = me.link.connections;
      const ref = new URL(page.url()).pathname.split("/game/")[1]!;
      await me.waitPhase("bot", 120_000);
      await expectOneGameScreen(page);
      await expect(page.getByTestId("game-header-right").or(page.getByTestId("game-topbar-title")).first()).toContainText(/Engine \d+|unrated/i);
      await expect
        .poll(() => requests.filter((r) => /sf18-[0-9a-f]+\/.*\.wasm$/.test(r)).length, { timeout: 90_000 })
        .toBeGreaterThan(0);
      await telemetry.expect("engine_init", { ok: true }, { source: "client", count: 1, timeout: 60_000 });

      // Colour "auto": if the engine has White, wait for its first move.
      const color = (await me.color())!;
      await expect(page.locator('[data-testid="game-board-container"]')).toHaveAttribute("data-current-turn", color, { timeout: 60_000 });
      const p0 = await me.ply();
      await me.board.playValidMove(color);
      await me.waitPly(p0 + 2, 60_000); // our move and the engine's reply

      // The hint line shows in the status line and the coach zone (the engine searches first: allow for a cold WASM).
      const hintLine = page.locator('[data-testid="game-status"], [data-testid="zone-coach"]');
      await page.locator('[data-testid="hint-button"]:visible, [data-testid="hint-button-bar"]:visible').first().click();
      await expect(hintLine.filter({ hasText: /Hint 1 of 2/ }).first()).toBeVisible({ timeout: 90_000 });
      await page.locator('[data-testid="hint-button"]:visible, [data-testid="hint-button-bar"]:visible').first().click();
      // Level 2 names the move: "play Nf3", or "castle short, O-O" / "castle long, O-O-O" when the best move castles
      // (game-core bot/hints.ts). Only "play" was accepted, so a position whose best move castled failed the test
      // (CI run 43068898609, webkit-iphone retry: "Hint 2 of 2: castle short, O-O.").
      await expect(hintLine.filter({ hasText: /Hint 2 of 2: (play |castle (short|long), O-O)/ }).first()).toBeVisible({ timeout: 90_000 });
      await expect(page.locator("[data-arrow]")).toHaveCount(1);

      await page.locator('[data-testid="undo-button"]:visible, [data-testid="undo-button-bar"]:visible').first().click();
      await me.waitPly(p0);
      await expect(page.getByTestId("game-toast")).toContainText(/Took back/i);

      await me.board.playValidMove(color);
      await me.waitPly(p0 + 2, 60_000);
      // Reload resumes at the same ply (the local journal).
      await page.reload({ timeout: 180_000 });
      await me.waitPhase("bot", 120_000);
      await me.waitPly(p0 + 2, 30_000);
      // One game screen after the reload too (CI run 43211562326: a second game-board-container outside the app shell,
      // and the ply read 6 instead of 8).
      await expectOneGameScreen(page);

      const completes = () => requests.filter((r) => r.startsWith("POST") && r.endsWith("/complete")).length;
      // The game itself never touches the socket server (it runs in the browser): nothing the page sent names the game
      // or a game command. With play-hub-v3 off no connection opens at all; with it on, the (app) layout's user room
      // (PlayUserEvents: challenge toasts, match found in another tab; phase-09 plan §5.5) keeps one, which is not the
      // game's (regression round 1 / FIX-1: received 2–3 connections, none of them carrying a game frame).
      const gameFrames = me.link.sent().filter((f) => f.includes(ref) || /"game:/.test(f));
      expect(gameFrames, "no game frame while the bot game is played").toEqual([]);
      if (!P9_HUB_ON) expect(me.link.connections - connectionsBefore, "no socket connection while the bot game is played").toBe(0);
      await me.board.resign();
      await expect(page.getByTestId("game-result")).toBeVisible({ timeout: 30_000 });
      await expect.poll(completes, { timeout: 30_000 }).toBe(1);
      await page.waitForTimeout(2_000);
      expect(completes()).toBe(1);
      expect((await finishedSnapshot(me, ref)).status).toBe("COMPLETED");

      await expectServerEvents(telemetry, "bot_game_started", [me], 1);
      await expectServerEvents(telemetry, "bot_game_completed", [me], 1, { hints: 2, undos: 1, method: "resignation", result: "loss" });
      // No game traffic to the socket server. After the end the game-over card may follow the analysis over the
      // socket's user room (phase-03 plan §5.8, a watched view), which sends no game command
      // (regression: bot-game-analysis-feed: the P2 assertion counted that connection as game traffic).
      expect(me.link.sent().filter((f) => /^42\d*\["game:/.test(f))).toEqual([]);
    },
  );
});

// Ratings, end to end (phase-09 plan §12.4 `ratings.spec.ts`, §4.9 lights-up, §8.8). Two members leased as
// `ratings-fresh` (no rating rows, no games, the pair cap at 0) play a rated Blitz 5+3 game created through a rated
// challenge (CHL-1 → /join accept; the quick-match variant belongs to the queue spec): two moves each, then the second
// player opens the resign confirm, which states the stake, and resigns. The result card shows "Blitz x → y (+d)" for the
// winner and the negative line for the loser, the loss equals the stake, and the card's numbers are the game_players
// row's. Home's header, its week line, the shell chip and the /games row show the new values. A second rated game is
// aborted at the first move: it changes nothing. Last, the DB integrity check of §12.4.
//
// Deviation from the §12.4 wording ("a second rated game opened to the resign popover and aborted at the first move"):
// P2's machine offers Resign only once both sides have moved (the first-move phase offers Abort alone), so the stake is
// read in the resign confirm of the first game, right before that resignation, which also proves stake = applied delta.
//
// Data: the run's database (rc-p9 Postgres in the CI-like harness); the pool users' rows are written by the persona
// reset, the challenge by the real CHL-1 and accept routes, the games played over the e2e socket server (real timing),
// the ratings by the socket's finish statement. Nothing here is a fixture.
import type { Page } from "@playwright/test";
import { signIn } from "../../fixtures/auth";
import { ChessBoardHelper } from "../../fixtures/chess-board";
import { dbFixtureUnavailable, endStaleLiveGames, withE2eDb } from "../../fixtures/db";
import { leasePersona } from "../../fixtures/lease";
import { poolEmail, poolSlot } from "../../fixtures/users";
import { clickReady, createChallenge, expect, gotoOk, test, viewerRef } from "./_lib/challenge";

test.describe.configure({ mode: "serial" });

type Line = { before: number; after: number; delta: number; provisional: boolean };
type GpRow = { email: string; color: string; rated: boolean; result: string | null; ratingBefore: number | null; ratingAfter: number | null; ratingDelta: number | null };
type PrRow = { email: string; pool: string; rating: number; rd: number; volatility: number; games: number };

const MINUS = "−";
const LINE = /^Blitz (\d{3,4}) → (\d{3,4})(\?)? \(([+−]\d+|0)\)$/;

function parseLine(text: string): Line {
  const m = LINE.exec(text.trim());
  expect(m, `rating line "${text}"`).not.toBeNull();
  const d = m![4]!;
  return { before: Number(m![1]), after: Number(m![2]), provisional: m![3] === "?", delta: d === "0" ? 0 : Number(d.replace(MINUS, "-")) };
}

const visible = (page: Page, id: string) => page.locator(`[data-testid="${id}"]:visible`).first();

async function gameRows(ref: string): Promise<GpRow[]> {
  return withE2eDb((db) =>
    db.$queryRawUnsafe<GpRow[]>(
      `SELECT lower(u.email) AS email, gp.color, gp.rated, gp.result::text AS result,
              gp."ratingBefore" AS "ratingBefore", gp."ratingAfter" AS "ratingAfter", gp."ratingDelta" AS "ratingDelta"
         FROM game_players gp JOIN games g ON g.id = gp."gameId" JOIN users u ON u.id = gp."userId"
        WHERE g."referenceId" = $1 ORDER BY gp.color DESC`,
      ref,
    ),
  );
}

async function ratingRows(emails: readonly string[]): Promise<PrRow[]> {
  return withE2eDb((db) =>
    db.$queryRawUnsafe<PrRow[]>(
      `SELECT lower(u.email) AS email, pr.pool::text AS pool, pr.rating::float8 AS rating, pr.rd::float8 AS rd,
              pr.volatility::float8 AS volatility, pr.games
         FROM player_ratings pr JOIN users u ON u.id = pr."userId"
        WHERE lower(u.email) = ANY($1::text[]) ORDER BY 1, 2`,
      emails.map((e) => e.toLowerCase()),
    ),
  );
}

/**
 * §12.4 integrity check: per user and pool, `games` = the rated WIN/LOSS/DRAW game_players rows of that pool; RD in
 * [45, 350]; every rated row has after − before = delta; round(rating) = the latest ratingAfter.
 */
async function integrityProblems(emails: readonly string[]): Promise<string[]> {
  return withE2eDb(async (db) => {
    const rows = await db.$queryRawUnsafe<{ email: string; pool: string; problem: string }[]>(
      `WITH u AS (SELECT id, lower(email) AS email FROM users WHERE lower(email) = ANY($1::text[])),
            done AS (
              SELECT gp."userId", gp."timeClass" AS pool, gp."ratingBefore", gp."ratingAfter", gp."ratingDelta", gp."endedAt", gp."gameId"
                FROM game_players gp JOIN u ON u.id = gp."userId"
               WHERE gp.rated AND gp.result IN ('WIN', 'LOSS', 'DRAW'))
       SELECT u.email, pr.pool::text AS pool, 'games ' || pr.games || ' <> rated rows ' || count(d.*) AS problem
         FROM player_ratings pr JOIN u ON u.id = pr."userId" LEFT JOIN done d ON d."userId" = pr."userId" AND d.pool = pr.pool
        GROUP BY u.email, pr.pool, pr.games HAVING pr.games <> count(d.*)
       UNION ALL
       SELECT u.email, pr.pool::text, 'rd ' || pr.rd FROM player_ratings pr JOIN u ON u.id = pr."userId" WHERE pr.rd < 45 OR pr.rd > 350
       UNION ALL
       SELECT u.email, d.pool::text, 'game ' || d."gameId" || ': ' || coalesce(d."ratingAfter"::text, 'null') || ' - ' ||
              coalesce(d."ratingBefore"::text, 'null') || ' <> ' || coalesce(d."ratingDelta"::text, 'null')
         FROM done d JOIN u ON u.id = d."userId"
        WHERE d."ratingAfter" IS NULL OR d."ratingBefore" IS NULL OR d."ratingDelta" IS NULL
           OR d."ratingAfter" - d."ratingBefore" <> d."ratingDelta"
       UNION ALL
       SELECT u.email, pr.pool::text, 'round(rating) ' || round(pr.rating::numeric) || ' <> latest ratingAfter ' || l."ratingAfter"
         FROM player_ratings pr JOIN u ON u.id = pr."userId"
         JOIN LATERAL (SELECT d."ratingAfter" FROM done d WHERE d."userId" = pr."userId" AND d.pool = pr.pool
                        ORDER BY d."endedAt" DESC NULLS LAST, d."gameId" DESC LIMIT 1) l ON true
        WHERE round(pr.rating::numeric) <> l."ratingAfter"`,
      emails.map((e) => e.toLowerCase()),
    );
    return rows.map((r) => `${r.email} ${r.pool}: ${r.problem}`);
  });
}

/** A creates a rated Blitz 5+3 challenge as White, B accepts it, both open the game; returns its ref. */
async function startRatedGame(A: Page, B: Page): Promise<string> {
  const { code } = await createChallenge(A, { startFrom: "start", tc: "5+3", color: "white", rated: true });
  await gotoOk(B, `/join/${code}`);
  await expect(B.getByTestId("challenge-accept-page")).toHaveAttribute("data-state", "default");
  await clickReady(B, "challenge-accept");
  await B.waitForURL(/\/game\/c[a-z0-9]+/, { timeout: 60_000 });
  const path = new URL(B.url()).pathname;
  await gotoOk(A, path);
  return path.slice(path.lastIndexOf("/") + 1);
}

test.describe("ratings @p9", () => {
  test(
    "a rated challenge played to resignation lights up the resign stake, the result card, the bars, Home, the shell and /games; an aborted game changes nothing",
    { tag: ["@state:V3Game.over_resign_win", "@state:V3Game.over_loss", "@state:V3Game.over_aborted", "@state:V3Home.populated"] },
    async ({ browser, telemetry }, testInfo) => {
      testInfo.setTimeout(600_000);
      expect(dbFixtureUnavailable(), "the ratings spec needs the run's database (leases and the integrity check)").toBeNull();
      const emailA = poolEmail(poolSlot(testInfo.parallelIndex, 0)).toLowerCase();
      const emailB = poolEmail(poolSlot(testInfo.parallelIndex, 1)).toLowerCase();
      const ctxA = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const ctxB = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      try {
        const A = await ctxA.newPage();
        const B = await ctxB.newPage();
        // Sign in first (GET /api/me provisions a pool user's row on a fresh database), then reset both to ratings-fresh.
        await signIn(A, emailA, "");
        await signIn(B, emailB, "");
        expect((await leasePersona("ratings-fresh", testInfo, 0)).email.toLowerCase()).toBe(emailA);
        expect((await leasePersona("ratings-fresh", testInfo, 1)).email.toLowerCase()).toBe(emailB);
        await endStaleLiveGames([emailA, emailB]);
        expect(await ratingRows([emailA, emailB]), "ratings-fresh: no rating rows").toEqual([]);

        // ── Game 1: rated, played to resignation ──
        const ref1 = await startRatedGame(A, B);
        const [ba, bb] = [new ChessBoardHelper(A), new ChessBoardHelper(B)];
        await Promise.all([ba.waitForBoard().then(() => ba.waitForGameStarted(90_000)), bb.waitForBoard().then(() => bb.waitForGameStarted(90_000))]);
        expect(await ba.detectPlayerColor()).toBe("w");
        expect(await bb.detectPlayerColor()).toBe("b");
        await expect(visible(A, "game-header-right")).toHaveText("Blitz 5+3 · rated");
        // No rating rows yet: both seats show the seed-rule rating, provisional.
        for (const page of [A, B]) {
          await expect(visible(page, "player-rating-top")).toHaveText(/^\s*\d{3,4}\?$/);
          await expect(visible(page, "player-rating-bottom")).toHaveText(/^\s*\d{3,4}\?$/);
        }
        for (let i = 0; i < 2; i++) {
          await ba.waitForTurn("w", 60_000);
          await ba.playValidMove("w");
          await bb.waitForTurn("b", 60_000);
          await bb.playValidMove("b");
        }
        await ba.waitForTurn("w", 60_000);

        // B opens the resign confirm: the stake, then resigns.
        const menu = B.locator('[data-testid="game-menu-button"]:visible, [data-testid="game-menu-button-bar"]:visible').first();
        if (await menu.isVisible().catch(() => false)) await menu.click();
        await B.locator('[data-testid="resign-button"]:visible').click();
        const body = B.getByTestId("resign-body");
        await expect(body).toHaveText(/^.+ wins and you lose about \d+ rating points?\. The coach will still review it\.$/);
        const stake = Number(/about (\d+) rating/.exec((await body.textContent()) ?? "")![1]);
        await B.getByTestId("confirm-resign-button").click();
        await expect(bb.gameResult()).toBeVisible({ timeout: 15_000 });
        await expect(ba.gameResult()).toBeVisible({ timeout: 15_000 });

        const lineA = visible(A, "game-result-rating");
        const lineB = visible(B, "game-result-rating");
        await expect(lineA).toHaveText(/^Blitz \d{3,4} → \d{3,4}\? \(\+\d+\)$/, { timeout: 30_000 });
        await expect(lineB).toHaveText(new RegExp(`^Blitz \\d{3,4} → \\d{3,4}\\? \\(${MINUS}\\d+\\)$`), { timeout: 30_000 });
        const a1 = parseLine((await lineA.textContent()) ?? "");
        const b1 = parseLine((await lineB.textContent()) ?? "");
        expect(b1.delta, "the resign confirm's stake is the loss the finish applied").toBe(-stake);
        expect(a1.provisional && b1.provisional, "one rated game: still provisional").toBe(true);
        // The finish's server event, once per player, carrying the delta the card shows (§10.2).
        const [refA, refB] = [await viewerRef(A), await viewerRef(B)];
        await telemetry.expect("rating_changed", { delta: a1.delta, games: 1, provisional: true }, { source: "server", distinctId: refA, count: 1 });
        await telemetry.expect("rating_changed", { delta: b1.delta, games: 1, provisional: true }, { source: "server", distinctId: refB, count: 1 });

        const rows1 = await gameRows(ref1);
        expect(rows1).toEqual([
          { email: emailA, color: "w", rated: true, result: "WIN", ratingBefore: a1.before, ratingAfter: a1.after, ratingDelta: a1.delta },
          { email: emailB, color: "b", rated: true, result: "LOSS", ratingBefore: b1.before, ratingAfter: b1.after, ratingDelta: b1.delta },
        ]);
        const pr1 = await ratingRows([emailA, emailB]);
        expect(pr1.map((r) => [r.email, r.pool, Math.round(r.rating), r.games])).toEqual([
          [emailA, "BLITZ", a1.after, 1],
          [emailB, "BLITZ", b1.after, 1],
        ]);

        // The shell's rating follows at once on both screens, without a navigation (regression: staging 2026-12-04 m1:
        // the sidebar kept the old rating until the next page).
        await expect(visible(A, "shell-rating")).toContainText(`Blitz ${a1.after}?`, { timeout: 30_000 });
        await expect(visible(B, "shell-rating")).toContainText(`Blitz ${b1.after}?`, { timeout: 30_000 });
        expect(new URL(A.url()).pathname).toBe(`/game/${ref1}`);

        // A reload keeps the line: it is read from the game_players rows now, not from the live game:result
        // (regression: rating-line-after-reload, verify-1 plan minor 8).
        await A.reload();
        await expect(visible(A, "game-result-rating")).toHaveText(`Blitz ${a1.before} → ${a1.after}? (+${a1.delta})`, { timeout: 60_000 });

        // Home: the headline stat and the week line; the shell chip (desktop sidebar).
        await gotoOk(A, "/home");
        await expect(A.getByTestId("home-rating")).toHaveText(`Blitz ${a1.after}?`);
        await expect(A.getByTestId("home-week-rating")).toHaveText(new RegExp(`^Blitz ${a1.before} → ${a1.after}\\?? since Monday\\.$`));
        await expect(visible(A, "shell-rating")).toContainText(`Blitz ${a1.after}?`);
        await gotoOk(B, "/home");
        await expect(B.getByTestId("home-rating")).toHaveText(`Blitz ${b1.after}?`);

        // /games: the delta next to the result.
        await gotoOk(A, "/games");
        await expect(A.locator(`[data-testid="games-row"][data-ref="${ref1}"]`)).toContainText(`+${a1.delta}`, { timeout: 30_000 });
        await gotoOk(B, "/games");
        await expect(B.locator(`[data-testid="games-row"][data-ref="${ref1}"]`)).toContainText(`${MINUS}${Math.abs(b1.delta)}`, { timeout: 30_000 });

        // ── Game 2: rated, aborted at the first move ──
        const ref2 = await startRatedGame(A, B);
        await Promise.all([ba.waitForBoard(), bb.waitForBoard()]);
        await expect(visible(A, "game-header-right")).toHaveText("Blitz 5+3 · rated", { timeout: 60_000 });
        // The bars now read the pool rows the first game wrote.
        await expect(visible(A, "player-rating-bottom")).toHaveText(new RegExp(`^\\s*${a1.after}\\?$`), { timeout: 60_000 });
        await expect(visible(A, "player-rating-top")).toHaveText(new RegExp(`^\\s*${b1.after}\\?$`));
        const abort = A.locator('[data-testid="abort-button"]:visible, [data-testid="abort-button-bar"]:visible').first();
        await expect(abort).toBeVisible({ timeout: 90_000 });
        await abort.click();
        await expect(visible(A, "game-result-title")).toHaveText("Game aborted", { timeout: 30_000 });
        await expect(visible(B, "game-result-title")).toHaveText("Game aborted", { timeout: 30_000 });
        await expect(A.locator('[data-testid="game-result-rating"]')).toHaveCount(0);
        await expect(B.locator('[data-testid="game-result-rating"]')).toHaveCount(0);

        const rows2 = await gameRows(ref2);
        expect(rows2.map((r) => [r.email, r.result, r.ratingAfter, r.ratingDelta])).toEqual([
          [emailA, "ABORTED", null, null],
          [emailB, "ABORTED", null, null],
        ]);
        expect(await ratingRows([emailA, emailB]), "the aborted game changes no rating row").toEqual(pr1);
        // …and sends no rating_changed: still exactly one per player, from game 1.
        await telemetry.expect("rating_changed", {}, { source: "server", distinctId: refA, count: 1 });
        await telemetry.expect("rating_changed", {}, { source: "server", distinctId: refB, count: 1 });
        await gotoOk(A, "/home");
        await expect(A.getByTestId("home-rating")).toHaveText(`Blitz ${a1.after}?`);

        expect(await integrityProblems([emailA, emailB])).toEqual([]);
      } finally {
        await ctxA.close().catch(() => undefined);
        await ctxB.close().catch(() => undefined);
      }
    },
  );
});

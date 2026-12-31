// Arena fire (phase-12 plan §12.3 `arena-fire.spec.ts`, §8.1 scoring; board V4TournamentGameOver `over_tournament`
// with the streak, V4TournamentLive standings with the 2× badge): M beats N twice, so M is on a streak; the third win
// scores double: "+4 points · 2× streak · …", the 2× badge on M's standings row, and the rows in Postgres agree
// (score 8, fire, game_players.tournamentPoints 2, 2, 4 with tournamentFire on the third). The wins are resignations
// after two plies each (a resignation is a win like a mate in P2's finish; the plan's "fast mates" only shorten games),
// re-paired from the game-over card's Find Match (`from_game_over: true`), which also exercises the last-opponent
// rule's 15 s stall exception with two players.
// Data: rc-p12 `replay` (P8's PUBLISHED positions), the leased p12-admin, members M and N. TH-2 removes the arena.
import { mergeTests } from "@playwright/test";
import { byColor, expect, playLine, test as gameTest, type Seat } from "../../fixtures/games";
import { test as leaseTest } from "../../fixtures/lease";
import {
  ArenaJanitor,
  createArena,
  displayNameOf,
  findMatch,
  gamePoints,
  intoGame,
  joinArena,
  liveGameRef,
  participantRows,
  pastStudy,
  quietPlies,
  resign,
  startArena,
} from "../../fixtures/tournament-helpers";
import { letterEmail } from "../../fixtures/users";
import { signInAdmin } from "../admin/_admin";

const test = mergeTests(gameTest, leaseTest);
const janitor = new ArenaJanitor();
test.afterEach(async ({ request }) => janitor.clean(request));

/** One game: both are on it, through study, two plies, the loser resigns; returns the game ref. */
async function playAndResign(slug: string, winner: Seat, loser: Seat, done: readonly string[]): Promise<string> {
  const ref = await liveGameRef(slug, done, 90_000);
  await intoGame([winner, loser], ref);
  await pastStudy(winner, loser);
  await playLine(await byColor(winner, loser), await quietPlies(ref, 2));
  await resign(loser);
  await winner.waitPhase("over_resign_win");
  return ref;
}

test.describe("arena fire", { tag: ["@p12"] }, () => {
  test("two wins in a row, the third counts double (+4 · 2× streak, the 2× badge)", { tag: ["@state:V4TournamentGameOver.over_tournament"] }, async ({ page, leasePersona, seat, telemetry }) => {
    test.setTimeout(600_000);
    await signInAdmin(page, leasePersona, "/admin");
    const name = `E2E Fire ${Date.now().toString(36)}`;
    telemetry.forbid(name);
    const arena = await createArena(page, { name, maxParticipants: 4 });
    janitor.add(arena.slug);
    const m = await seat("M");
    const n = await seat("N");
    for (const s of [m, n]) expect(await joinArena(s.page, arena.slug)).toBe(201);
    await startArena(page, arena.slug);
    const mEmail = letterEmail("M").toLowerCase();

    await findMatch(m, arena.slug);
    await findMatch(n, arena.slug);
    const games: string[] = [];
    games.push(await playAndResign(arena.slug, m, n, games));
    await expect(m.page.getByTestId("game-result-tournament")).toHaveText(/^\+2 points · 1st of 2 · /, { timeout: 30_000 });

    for (let round = 2; round <= 3; round += 1) {
      // Find Match from the game-over card (both), back to the arena searching, paired again after the stall exception.
      for (const s of [m, n]) {
        await s.page.getByTestId("arena-find-match").click();
        await expect(s.page).toHaveURL(new RegExp(`/t/${arena.slug}(\\?view=\\w+)?$`), { timeout: 60_000 });
        await expect(s.page.getByTestId("arena-screen")).toHaveAttribute("data-state", /searching|matched|in_game/, { timeout: 30_000 });
      }
      games.push(await playAndResign(arena.slug, m, n, games));
      if (round === 2) {
        await expect(m.page.getByTestId("game-result-tournament")).toHaveText(/^\+2 points · 1st of 2 · /, { timeout: 30_000 });
        // On a streak: the next win counts double.
        expect((await participantRows(arena.slug)).find((r) => r.email === mEmail)).toMatchObject({ score: 4, streak: 2, fire: true });
      }
    }
    await expect(m.page.getByTestId("game-result-tournament")).toHaveText(/^\+4 points · 2× streak · 1st of 2 · \d+:\d{2} left in the arena$/, { timeout: 30_000 });
    expect(games).toHaveLength(3);
    const pts = await Promise.all(games.map(gamePoints));
    expect(pts.map((p) => p[mEmail])).toEqual([
      { points: 2, fire: false },
      { points: 2, fire: false },
      { points: 4, fire: true },
    ]);
    expect((await participantRows(arena.slug)).find((r) => r.email === mEmail)).toMatchObject({ score: 8, games: 3, fire: true });
    await telemetry.expect("arena_find_match_clicked", { from_game_over: true }, { source: "client", count: 4, timeout: 30_000 });
    await telemetry.expect("tournament_game_finished", { points_awarded: 4, fire: true }, { source: "client", count: 1, timeout: 30_000 });

    // The 2× badge on M's row in the arena's standings.
    await m.page.getByTestId("arena-back").click();
    await expect(m.page.getByTestId("arena-screen")).toBeVisible({ timeout: 60_000 });
    const row = m.page.getByTestId("standing-row").filter({ hasText: await displayNameOf(letterEmail("M")) });
    await expect(row.getByTestId("fire-badge")).toHaveText("2×", { timeout: 15_000 });
  });
});

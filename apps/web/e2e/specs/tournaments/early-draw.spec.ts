// Early draw (phase-12 plan §12.3 `early-draw.spec.ts`, §8.1 "a draw before move 10 scores 0"; board
// V4TournamentGameOver `over_tournament` with the early-draw line): the arena's position is one where both sides have a
// quiet piece move out and back, so O and P repeat the start position three times in 8 plies (threefold, P2's
// automatic draw) → "0 points · early draw (before move 10) · …" on both cards; the standings rows in Postgres are
// unchanged (score 0 and no streak for either; one game each) and game_players carries 0 points for both.
// Data: rc-p12 `replay` (the first P8 PUBLISHED position with such a line), the leased p12-admin, members O and P.
import { mergeTests } from "@playwright/test";
import { byColor, expect, playLine, test as gameTest } from "../../fixtures/games";
import { test as leaseTest } from "../../fixtures/lease";
import {
  ArenaJanitor,
  createArena,
  findMatch,
  gamePoints,
  intoGame,
  joinArena,
  liveGameRef,
  participantRows,
  pastStudy,
  publishedPositions,
  repetitionLine,
  startArena,
  startingFen,
} from "../../fixtures/tournament-helpers";
import { letterEmail } from "../../fixtures/users";
import { signInAdmin } from "../admin/_admin";

const test = mergeTests(gameTest, leaseTest);
const janitor = new ArenaJanitor();
test.afterEach(async ({ request }) => janitor.clean(request));

test.describe("early draw", { tag: ["@p12"] }, () => {
  test("threefold before move 10 scores 0 for both; standings unchanged", { tag: ["@state:V4TournamentGame.over_threefold", "@state:V4TournamentGameOver.over_tournament"] }, async ({ page, leasePersona, seat, telemetry }) => {
    test.setTimeout(420_000);
    const pos = (await publishedPositions(40)).find((p) => repetitionLine(p.fen) !== null);
    expect(pos, "a PUBLISHED position with a quiet out-and-back line for both sides").toBeTruthy();
    await signInAdmin(page, leasePersona, "/admin");
    const name = `E2E Early Draw ${Date.now().toString(36)}`;
    telemetry.forbid(name);
    const arena = await createArena(page, { name, maxParticipants: 4, positionRefs: [pos!.ref] });
    janitor.add(arena.slug);
    const o = await seat("O");
    const p = await seat("P");
    for (const s of [o, p]) expect(await joinArena(s.page, arena.slug)).toBe(201);
    await startArena(page, arena.slug);
    await findMatch(o, arena.slug);
    await findMatch(p, arena.slug);
    const ref = await liveGameRef(arena.slug);
    await intoGame([o, p], ref);
    await pastStudy(o, p);
    const line = repetitionLine(await startingFen(ref));
    expect(line, "the game starts from the arena's position").not.toBeNull();
    await playLine(await byColor(o, p), line!);
    for (const s of [o, p]) {
      await s.waitPhase("over_threefold");
      await expect(s.page.getByTestId("game-result-tournament")).toHaveText(/^0 points · early draw \(before move 10\) · (1st|2nd) of 2 · /, { timeout: 30_000 });
    }
    expect(Object.values(await gamePoints(ref))).toEqual([
      { points: 0, fire: false },
      { points: 0, fire: false },
    ]);
    const rows = await participantRows(arena.slug);
    for (const l of ["O", "P"]) {
      expect(rows.find((r) => r.email === letterEmail(l).toLowerCase())).toMatchObject({ score: 0, streak: 0, fire: false, games: 1 });
    }
  });
});

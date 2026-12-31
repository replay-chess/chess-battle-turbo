// `GameState.tournament` of the RSC snapshot (phase-12 plan §5.5, D12-11; lib/games/snapshot.server.ts arenaBlockOf):
// the place and totals while the game runs (0 points before the first scored game), this game's game_players values once it has
// ended, the final rank once frozen, the closed flag from the server clock, and no block for a legacy arena. The
// statement itself runs against Postgres in test/api/game-tournament.int.test.ts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { GameTournamentInfo } from "@repo/contracts/socket/game";
import type { Prisma } from "@repo/db";
import { arenaBlockOf, arenaBlockSql } from "./snapshot.server";

const ENDS = new Date("2026-12-03T19:00:00Z");
const NOW = ENDS.getTime() - 18 * 60_000;
const base = {
  slug: "friday-opera-arena-txc",
  name: "Friday Opera Arena",
  endsAt: ENDS,
  of: 24,
  rank: 3,
  finalRank: null,
  score: 14,
  fire: true,
  gamesPlayed: 6,
  gamePoints: null,
  gameFire: false,
};

describe("arenaBlockOf", () => {
  it("a running game: the viewer's arena totals", () => {
    const b = arenaBlockOf(base, false, NOW);
    assert.deepEqual(b, { slug: base.slug, name: base.name, endsAt: ENDS.getTime(), arenaClosed: false, place: 3, of: 24, points: 14, fire: true });
    GameTournamentInfo.parse(b);
  });
  it("before the first scored game: the place in the field and 0 points (verify-1 UI finding 4); spectators: none", () => {
    const fresh = arenaBlockOf({ ...base, gamesPlayed: 0, score: 0, fire: false, rank: 5 }, false, NOW)!;
    assert.deepEqual([fresh.place, fresh.points], [5, 0]);
    const spect = arenaBlockOf({ ...base, rank: null, score: null, fire: null, gamesPlayed: null }, false, NOW)!;
    assert.deepEqual([spect.place, spect.points, spect.fire], [null, null, false]);
  });
  it("an ended game: this game's points and fire bonus, the final rank once frozen", () => {
    const b = arenaBlockOf({ ...base, gamePoints: 4, gameFire: true, finalRank: 2 }, true, NOW)!;
    assert.deepEqual([b.points, b.fire, b.place], [4, true, 2]);
    const unscored = arenaBlockOf({ ...base, gamePoints: null }, true, NOW)!;
    assert.equal(unscored.points, null, "aborted or after the finalize: not scored");
  });
  it("closed at endsAt by the server clock; no endsAt → null; no row (legacy arena) → undefined", () => {
    assert.equal(arenaBlockOf(base, false, ENDS.getTime())!.arenaClosed, true);
    assert.equal(arenaBlockOf({ ...base, endsAt: null }, false, NOW), null);
    assert.equal(arenaBlockOf(undefined, false, NOW), undefined);
  });
  it("the statement: v3 arenas only, the rank window, the viewer's rows bound as parameters", () => {
    const sql: Prisma.Sql = arenaBlockSql(5n, 9n, 7n);
    const text = sql.strings.join("?").replace(/\s+/g, " ");
    assert.match(text, /slug IS NOT NULL/);
    assert.match(text, /ROW_NUMBER\(\) OVER \(ORDER BY p\.score DESC, p\."gamesPlayed" ASC, p\."joinOrder" ASC\)/);
    assert.match(text, /"withdrawnAt" IS NULL/);
    assert.deepEqual(sql.values, [5n, 7n, 9n, 7n]);
  });
});

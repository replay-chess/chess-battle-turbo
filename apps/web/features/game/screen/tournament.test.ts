// The arena side of the game screen (phase-12 plan §4.6, §4.7, §5.5): the block guard, the strip text (desktop and the
// phone words), the result card's tournament line (normal, fire, early draw, closed arena, 1 point), the live strip
// values after standings deltas (own row, rank shift up and down, first scored game), and the per-tab stores (the
// live `game:result` wins over the reload seed; an unscored game is recorded as null). The rendering runs in
// e2e/specs/tournaments/game-strip.spec.ts on real games.
import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import type { StandingRow } from "@repo/contracts/http/tournaments";
import { GameTournamentInfo, GameResultTournament } from "@repo/contracts/socket/game";
import {
  applyStripDelta,
  arenaClock,
  clearTournamentStores,
  leftLabel,
  ordinal,
  recordTournamentResult,
  resultLine,
  resultOfSnapshot,
  seedTournamentResult,
  stripLiveOf,
  stripText,
  tournamentOf,
  tournamentResultOf,
  withLive,
  type ArenaInfo,
} from "./tournament";

const T0 = Date.parse("2026-12-03T18:00:00Z");
const INFO: ArenaInfo = {
  slug: "friday-opera-arena-txc",
  name: "Friday Opera Arena",
  endsAt: T0 + (18 * 60 + 42) * 1000,
  arenaClosed: false,
  place: 3,
  of: 24,
  points: 14,
  fire: false,
};

function row(ref: string, rank: number, prevRank: number | null, score = 2): StandingRow {
  return {
    rank,
    prevRank,
    player: { ref, username: null, displayName: ref, initials: ref.slice(0, 2).toUpperCase(), avatarUrl: null, rating: 1200 },
    games: 1,
    score,
    w: 1,
    d: 0,
    l: 0,
    streak: 1,
    fire: false,
  };
}

afterEach(() => clearTournamentStores());

describe("tournamentOf", () => {
  it("reads a contract-valid block and rejects everything else", () => {
    assert.deepEqual(tournamentOf({ tournament: INFO }), INFO);
    GameTournamentInfo.parse(INFO); // the fixture is the contract's shape
    assert.equal(tournamentOf({}), null, "no block (a non-tournament game)");
    assert.equal(tournamentOf({ tournament: null }), null, "null (an arena not started)");
    assert.equal(tournamentOf(null), null);
    assert.equal(tournamentOf({ tournament: { ...INFO, slug: "Not A Slug" } }), null);
    assert.equal(tournamentOf({ tournament: { ...INFO, place: 1.5 } }), null);
    assert.equal(tournamentOf({ tournament: { ...INFO, endsAt: "soon" } }), null);
    assert.deepEqual(tournamentOf({ tournament: { ...INFO, place: null, points: null } }), { ...INFO, place: null, points: null });
  });
});

describe("formatters", () => {
  it("ordinals and the arena clock", () => {
    assert.deepEqual([1, 2, 3, 4, 11, 12, 13, 21, 22, 23, 101, 111].map(ordinal), [
      "1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "23rd", "101st", "111th",
    ]);
    assert.equal(leftLabel((18 * 60 + 42) * 1000), "18:42");
    assert.equal(leftLabel(500), "0:01", "whole seconds, rounded up");
    assert.equal(leftLabel(-5), "0:00");
    assert.equal(leftLabel((65 * 60 + 9) * 1000), "1:05:09");
    assert.deepEqual(arenaClock(INFO, T0), { closed: false, leftMs: (18 * 60 + 42) * 1000 });
    assert.deepEqual(arenaClock(INFO, INFO.endsAt), { closed: true, leftMs: 0 });
    assert.equal(arenaClock({ ...INFO, arenaClosed: true }, T0).closed, true);
  });
});

describe("the strip (§4.6)", () => {
  it("desktop reads the board's line; phones drop LEFT and YOU’RE", () => {
    const t = stripText(INFO, T0);
    assert.equal(t.name, "Friday Opera Arena");
    assert.equal(t.parts.map((p) => p.text).join(" · "), "18:42 LEFT · YOU’RE 3RD · 14 PTS");
    assert.equal(t.parts.map((p) => p.phoneText).join(" · "), "18:42 · 3RD · 14 PTS");
    assert.equal(t.closed, false);
  });

  it("before the first scored game the player still has a place and 0 points (verify-1 UI finding 4)", () => {
    const t = stripText({ ...INFO, place: 5, points: 0 }, T0);
    assert.equal(t.parts.map((p) => p.text).join(" · "), "18:42 LEFT · YOU’RE 5TH · 0 PTS");
  });

  it("with no place (a block without the viewer's row) the field size stands in", () => {
    const t = stripText({ ...INFO, place: null, points: null }, T0);
    assert.equal(t.parts.map((p) => p.text).join(" · "), "18:42 LEFT · 24 PLAYERS");
  });

  it("after endsAt: ARENA CLOSED · THIS GAME STILL COUNTS", () => {
    const t = stripText(INFO, INFO.endsAt + 1);
    assert.equal(t.parts.map((p) => p.text).join(" · "), "ARENA CLOSED · THIS GAME STILL COUNTS");
    assert.equal(t.closed, true);
    assert.equal(stripText({ ...INFO, arenaClosed: true }, T0).closed, true, "the server's flag closes it too");
  });
});

describe("the tournament line (§4.7)", () => {
  const r = { points: 2, fire: false, place: 3, of: 24, endsAt: INFO.endsAt, arenaClosed: false };
  it("win, fire, early draw, loss, one point, closed", () => {
    assert.equal(resultLine(r, "win", T0), "+2 points · 3rd of 24 · 18:42 left in the arena");
    assert.equal(resultLine({ ...r, points: 4, fire: true, place: 1 }, "win", T0), "+4 points · 2× streak · 1st of 24 · 18:42 left in the arena");
    assert.equal(resultLine({ ...r, points: 0 }, "draw", T0), "0 points · early draw (before move 10) · 3rd of 24 · 18:42 left in the arena");
    assert.equal(resultLine({ ...r, points: 0, fire: true }, "draw", T0), "0 points · early draw (before move 10) · 3rd of 24 · 18:42 left in the arena", "an early draw on fire still scores nothing");
    assert.equal(resultLine({ ...r, points: 1 }, "draw", T0), "+1 point · 3rd of 24 · 18:42 left in the arena");
    assert.equal(resultLine({ ...r, points: 0, place: 9 }, "loss", T0), "0 points · 9th of 24 · 18:42 left in the arena");
    assert.equal(resultLine({ ...r, place: null }, "win", T0), "+2 points · 18:42 left in the arena");
    assert.equal(resultLine(r, "win", INFO.endsAt), "+2 points · 3rd of 24 · the arena has closed");
    assert.equal(resultLine({ ...r, arenaClosed: true }, "win", T0), "+2 points · 3rd of 24 · the arena has closed");
  });
});

describe("live strip values (§5.5: standings_delta)", () => {
  const me = "cme000000000000000000000000";
  const start = stripLiveOf(INFO);
  it("the viewer's own row in a delta wins", () => {
    const next = applyStripDelta(start, { of: 25, rows: [{ ...row(me, 2, 3, 16), fire: true }] }, me);
    assert.deepEqual([next.place, next.of, next.points, next.fire], [2, 25, 16, true]);
    assert.deepEqual(withLive(INFO, next), { ...INFO, place: 2, of: 25, points: 16, fire: true });
  });
  it("others moving past: one place down; others dropping below: one place up", () => {
    assert.equal(applyStripDelta(start, { of: 24, rows: [row("a", 2, 5)] }, me).place, 4, "a climbs from 5th to 2nd over me");
    assert.equal(applyStripDelta(start, { of: 24, rows: [row("b", 6, 1)] }, me).place, 2, "b falls from 1st to 6th under me");
    assert.equal(applyStripDelta(start, { of: 24, rows: [row("c", 3, null)] }, me).place, 4, "a first scored game counts as coming from below");
    assert.equal(applyStripDelta(start, { of: 24, rows: [row("d", 10, 12)] }, me), start, "nothing changes: the same object");
  });
  it("no place yet: only the field size follows", () => {
    const none = stripLiveOf({ ...INFO, place: null, points: null });
    assert.deepEqual(applyStripDelta(none, { of: 30, rows: [row("e", 1, null)] }, me), { ...none, of: 30 });
  });
});

describe("result store", () => {
  const block: GameResultTournament = GameResultTournament.parse({
    sides: { w: { points: 4, fire: true, rank: 1 }, b: { points: 0, fire: false, rank: 7 } },
    of: 24,
    endsAt: INFO.endsAt,
    arenaClosed: false,
  });
  it("records the viewer's side of game:result.tournament; the live result wins over the reload seed", () => {
    seedTournamentResult("g1", { points: 2, fire: false, place: 3, of: 24, endsAt: INFO.endsAt, arenaClosed: false });
    recordTournamentResult("g1", block, "b");
    assert.deepEqual(tournamentResultOf("g1"), { points: 0, fire: false, place: 7, of: 24, endsAt: INFO.endsAt, arenaClosed: false });
    recordTournamentResult("g2", block, "w");
    assert.deepEqual(tournamentResultOf("g2"), { points: 4, fire: true, place: 1, of: 24, endsAt: INFO.endsAt, arenaClosed: false });
    seedTournamentResult("g2", { points: 9, fire: false, place: 1, of: 24, endsAt: INFO.endsAt, arenaClosed: false });
    assert.equal(tournamentResultOf("g2")?.points, 4, "a seed never replaces the live result");
  });
  it("null = not scored; a malformed block or a spectator records nothing", () => {
    recordTournamentResult("g3", null, "w");
    assert.equal(tournamentResultOf("g3"), null);
    recordTournamentResult("g4", { sides: {} }, "w");
    assert.equal(tournamentResultOf("g4"), undefined);
    recordTournamentResult("g5", block, null);
    assert.equal(tournamentResultOf("g5"), undefined);
    seedTournamentResult("g6", null);
    assert.equal(tournamentResultOf("g6"), null, "the reload of an unscored finished game");
  });
  it("the reload snapshot of a finished game carries this game's points", () => {
    assert.deepEqual(resultOfSnapshot({ ...INFO, points: 2, fire: false }), { points: 2, fire: false, place: 3, of: 24, endsAt: INFO.endsAt, arenaClosed: false });
    assert.equal(resultOfSnapshot({ ...INFO, points: null }), null);
  });
});

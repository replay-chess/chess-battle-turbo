// Which games are rated (phase-09 plan 8.5, 12.1): mode × start × pair count × aborted games in the window.
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import {
  countPairRatedGames,
  isRatedGame,
  PAIR_WINDOW_MS,
  ratedDecision,
  ratedEligible,
  type RatedMode,
  type RatedStart,
} from "./rules";

const NOW = Date.UTC(2026, 10, 18, 12);
const MODES: RatedMode[] = ["ONLINE", "FRIEND", "TOURNAMENT", "BOT", "LEGEND_BOT", "IMPORTED"];
const STARTS: [string, RatedStart, boolean][] = [
  ["standard", { kind: "standard" }, true],
  ["balanced legend", { kind: "legend", balanceCp: 120 }, true],
  ["legend at the limit", { kind: "legend", balanceCp: -150 }, true],
  ["unbalanced legend", { kind: "legend", balanceCp: 151 }, false],
  ["legend without an evaluation", { kind: "legend", balanceCp: null }, false],
  ["shared", { kind: "shared" }, false],
  ["other position", { kind: "position" }, false],
];

const base = { whiteUserId: 11n, blackUserId: 12n, bothHumanMembers: true, timeClass: "BLITZ" as const };

describe("rated rules", () => {
  it("the matrix: mode × start × pair count", () => {
    for (const mode of MODES) {
      for (const challengeRated of [true, false]) {
        for (const [name, start, startOk] of STARTS) {
          for (const pair of [0, 2, 3, 4]) {
            const modeOk = mode === "ONLINE" || mode === "TOURNAMENT" || (mode === "FRIEND" && challengeRated);
            const want = modeOk && startOk && pair < 3;
            const got = isRatedGame({ ...base, mode, challengeRated, start, pairRatedGames24h: pair });
            assert.equal(got, want, `${mode} rated=${challengeRated} ${name} pair=${pair}`);
          }
        }
      }
    }
  });

  it("names the first rule that fails", () => {
    const ok = { ...base, mode: "ONLINE" as const, start: { kind: "standard" } as const, pairRatedGames24h: 0 };
    assert.deepEqual(ratedDecision(ok), { rated: true, reason: null });
    assert.equal(ratedDecision({ ...ok, mode: "BOT" }).reason, "mode");
    assert.equal(ratedDecision({ ...ok, blackUserId: 11n }).reason, "players");
    assert.equal(ratedDecision({ ...ok, blackUserId: null }).reason, "players");
    assert.equal(ratedDecision({ ...ok, bothHumanMembers: false }).reason, "players");
    assert.equal(ratedDecision({ ...ok, start: { kind: "shared" } }).reason, "start");
    assert.equal(ratedDecision({ ...ok, timeClass: "UNTIMED" }).reason, "pool");
    assert.equal(ratedDecision({ ...ok, timeClass: "DAILY" }).reason, "pool");
    assert.equal(ratedDecision({ ...ok, pairRatedGames24h: 3 }).reason, "pair_cap");
  });

  it("30+0 (stored CLASSICAL) is rated in RAPID; ratedEligible ignores the opponent and the pair", () => {
    assert.equal(ratedDecision({ ...base, timeClass: "CLASSICAL", mode: "ONLINE", start: { kind: "standard" }, pairRatedGames24h: 0 }).rated, true);
    assert.equal(ratedEligible({ mode: "FRIEND", challengeRated: true, start: { kind: "standard" }, timeClass: "rapid" }), true);
    assert.equal(ratedEligible({ mode: "FRIEND", challengeRated: false, start: { kind: "standard" }, timeClass: "rapid" }), false);
    assert.equal(ratedEligible({ mode: "FRIEND", challengeRated: true, start: { kind: "shared" }, timeClass: "rapid" }), false);
  });

  it("the pair count: finished rated games in 24 h; aborted games and no-shows are not counted", () => {
    const h = 3_600_000;
    const rows = [
      { rated: true, result: "WIN", endedAt: NOW - 1 * h },
      { rated: true, result: "DRAW", endedAt: NOW - 5 * h },
      { rated: true, result: null, endedAt: NOW - 2 * h }, // aborted (no result)
      { rated: true, result: "ABORTED", endedAt: NOW - 2 * h }, // a no-show
      { rated: false, result: "LOSS", endedAt: NOW - 3 * h }, // casual
      { rated: true, result: "LOSS", endedAt: NOW - PAIR_WINDOW_MS }, // exactly 24 h ago: outside
      { rated: true, result: "LOSS", endedAt: null }, // live
    ];
    assert.equal(countPairRatedGames(rows, NOW), 2);
    const third = [...rows, { rated: true, result: "LOSS", endedAt: NOW - 10 * h }];
    assert.equal(countPairRatedGames(third, NOW), 3);
    const decide = (n: number) =>
      isRatedGame({ ...base, mode: "ONLINE", start: { kind: "standard" }, pairRatedGames24h: n });
    assert.equal(decide(countPairRatedGames(rows, NOW)), true, "two finished + aborted ones → still rated");
    assert.equal(decide(countPairRatedGames(third, NOW)), false, "the 4th game of the pair is casual");
  });
});

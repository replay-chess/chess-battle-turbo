import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_SCORING,
  EMPTY_TOTALS,
  FRESH,
  applyResult,
  legacyPoints,
  outcomeFor,
  scoreResult,
  scoreSequence,
  type Outcome,
  type ScoringRules,
} from "./scoring";

const S = DEFAULT_SCORING;
const ON_FIRE = { streak: 2, fire: true };

describe("scoreResult: every row of the plan §8.1 table", () => {
  it("defaults equal the column default ScoringV1", () => {
    assert.deepEqual({ ...S }, { v: 1, win: 2, draw: 1, fire: true, earlyDrawPly: 20 });
    assert.ok(Object.isFrozen(S));
  });

  it("first game, win: 2, streak 1, no fire", () => {
    assert.deepEqual(scoreResult(FRESH, "win", 40, S), { points: 2, streak: 1, fire: false, earlyDraw: false });
  });

  it("second consecutive win: 2, streak 2, fire", () => {
    assert.deepEqual(scoreResult({ streak: 1, fire: false }, "win", 40, S), { points: 2, streak: 2, fire: true, earlyDraw: false });
  });

  it("win on fire: 4, streak 3, fire", () => {
    assert.deepEqual(scoreResult(ON_FIRE, "win", 40, S), { points: 4, streak: 3, fire: true, earlyDraw: false });
  });

  it("draw on fire at ply ≥ 20: 2, streak 0, fire off", () => {
    assert.deepEqual(scoreResult(ON_FIRE, "draw", 20, S), { points: 2, streak: 0, fire: false, earlyDraw: false });
  });

  it("loss on fire: 0, streak 0, fire off", () => {
    assert.deepEqual(scoreResult(ON_FIRE, "loss", 60, S), { points: 0, streak: 0, fire: false, earlyDraw: false });
  });

  it("draw before ply 20: 0 (also on fire), streak 0, fire off", () => {
    assert.deepEqual(scoreResult(FRESH, "draw", 19, S), { points: 0, streak: 0, fire: false, earlyDraw: true });
    assert.deepEqual(scoreResult(ON_FIRE, "draw", 12, S), { points: 0, streak: 0, fire: false, earlyDraw: true });
    assert.deepEqual(scoreResult({ streak: 1, fire: false }, "draw", 0, S), { points: 0, streak: 0, fire: false, earlyDraw: true });
  });

  it("timeout vs insufficient material is a draw: 1 (2 on fire) unless ply < 20", () => {
    assert.equal(scoreResult(FRESH, "draw", 57, S).points, 1);
    assert.equal(scoreResult(ON_FIRE, "draw", 57, S).points, 2);
    assert.equal(scoreResult(ON_FIRE, "draw", 9, S).points, 0);
  });

  it("abandoned (grace expired) scores as a normal win / loss, even after ply 2", () => {
    assert.deepEqual(scoreResult(FRESH, "win", 2, S), { points: 2, streak: 1, fire: false, earlyDraw: false });
    assert.deepEqual(scoreResult(FRESH, "loss", 2, S), { points: 0, streak: 0, fire: false, earlyDraw: false });
  });

  it("an early win or loss is never an early draw", () => {
    assert.equal(scoreResult(FRESH, "win", 0, S).earlyDraw, false);
    assert.equal(scoreResult(FRESH, "loss", 0, S).earlyDraw, false);
  });

  it("fire off in the rules: no doubling and never on fire", () => {
    const noFire: ScoringRules = { ...S, fire: false };
    assert.deepEqual(scoreResult({ streak: 5, fire: true }, "win", 40, noFire), { points: 2, streak: 6, fire: false, earlyDraw: false });
  });

  it("earlyDrawPly 0: every draw scores", () => {
    assert.equal(scoreResult(FRESH, "draw", 0, { ...S, earlyDrawPly: 0 }).points, 1);
  });
});

describe("outcomeFor, legacyPoints, applyResult", () => {
  it("maps the stored outcome to each side", () => {
    assert.equal(outcomeFor("WHITE", "w"), "win");
    assert.equal(outcomeFor("WHITE", "b"), "loss");
    assert.equal(outcomeFor("BLACK", "w"), "loss");
    assert.equal(outcomeFor("BLACK", "b"), "win");
    assert.equal(outcomeFor("DRAW", "w"), "draw");
    assert.equal(outcomeFor("DRAW", "b"), "draw");
  });

  it("legacy points column: 1 / 0.5 / 0 (score = round(points × 2) maps exactly without fire)", () => {
    assert.equal(legacyPoints("win"), 1);
    assert.equal(legacyPoints("draw"), 0.5);
    assert.equal(legacyPoints("loss"), 0);
  });

  it("applyResult counts an early draw in gamesPlayed and draws", () => {
    const { totals, scored } = applyResult(EMPTY_TOTALS, "draw", 4, S);
    assert.equal(scored.points, 0);
    assert.deepEqual(totals, { score: 0, gamesPlayed: 1, wins: 0, draws: 1, losses: 0, streak: 0, fire: false });
  });
});

// Deterministic PRNG (mulberry32) so a failure is reproducible from the printed seed.
function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("property: 1,000 random result sequences", () => {
  it("score = Σ per-game points, fire ⇒ streak ≥ 2, streak resets on every non-win, counts add up", () => {
    const outcomes: Outcome[] = ["win", "draw", "loss"];
    for (let seed = 1; seed <= 1000; seed++) {
      const r = prng(seed);
      const games = Array.from({ length: 1 + Math.floor(r() * 30) }, () => ({
        outcome: outcomes[Math.floor(r() * 3)]!,
        plyCount: Math.floor(r() * 80),
      }));
      const { totals, awards } = scoreSequence(games, S);
      const ctx = `seed ${seed}`;
      assert.equal(totals.score, awards.reduce((n, a) => n + a.points, 0), ctx);
      assert.equal(totals.gamesPlayed, games.length, ctx);
      assert.equal(totals.wins + totals.draws + totals.losses, games.length, ctx);

      // Independent recount of the streak and the doubling, game by game.
      let streak = 0;
      for (let i = 0; i < games.length; i++) {
        const g = games[i]!;
        const a = awards[i]!;
        const fireBefore = streak >= 2;
        const base = g.outcome === "win" ? 2 : g.outcome === "draw" && g.plyCount >= 20 ? 1 : 0;
        assert.equal(a.points, fireBefore ? base * 2 : base, `${ctx} game ${i}`);
        streak = g.outcome === "win" ? streak + 1 : 0;
        assert.equal(a.streak, streak, `${ctx} game ${i}`);
        if (g.outcome !== "win") assert.equal(a.streak, 0, `${ctx} game ${i}: non-win resets`);
        if (a.fire) assert.ok(a.streak >= 2, `${ctx} game ${i}: fire ⇒ streak ≥ 2`);
        assert.equal(a.fire, a.streak >= 2, `${ctx} game ${i}`);
        assert.equal(a.earlyDraw, g.outcome === "draw" && g.plyCount < 20, `${ctx} game ${i}`);
      }
      assert.equal(totals.streak, streak, ctx);
      assert.equal(totals.fire, streak >= 2, ctx);
    }
  });
});

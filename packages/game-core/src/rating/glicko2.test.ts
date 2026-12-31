// Glicko-2 (phase-05 plan §8.7, §12.1): Glickman's 2012 worked example, the PUZZLE preset's reference vectors and
// bounds, the config being honoured (no constants inside the function), and the direction of a single result.
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import * as rating from "./index";
import { glicko2, type GlickoConfig, type GlickoState } from "./glicko2";
import { PUZZLE } from "./presets";

const close = (actual: number, expected: number, tol: number, what: string) =>
  assert.ok(Math.abs(actual - expected) <= tol, `${what}: ${actual} not within ${tol} of ${expected}`);

const OPEN: GlickoConfig = { tau: 0.5, rdFloor: 0, rdCeil: 1e9, sigmaMax: 1 };

describe("glicko2", () => {
  it("reproduces Glickman (2012)'s worked example with τ = 0.5", () => {
    const next = glicko2(
      { r: 1500, rd: 200, vol: 0.06 },
      [
        { r: 1400, rd: 30, s: 1 },
        { r: 1550, rd: 100, s: 0 },
        { r: 1700, rd: 300, s: 0 },
      ],
      OPEN,
    );
    // The paper prints 1464.06, 151.52 and 0.05999 after rounding its intermediate values.
    close(next.r, 1464.06, 0.02, "r′");
    close(next.rd, 151.52, 0.01, "RD′");
    close(next.vol, 0.05999, 0.00001, "σ′");
  });

  it("only grows the RD for a period with no games", () => {
    const next = glicko2({ r: 1500, rd: 200, vol: 0.06 }, [], OPEN);
    assert.equal(next.r, 1500);
    close(next.rd, Math.sqrt(200 ** 2 + (0.06 * 173.7178) ** 2), 1e-9, "RD′");
  });

  it("raises the rating after a win against a stronger puzzle and lowers it after a loss against a weaker one", () => {
    const me: GlickoState = { r: 1500, rd: 120, vol: 0.06 };
    assert.ok(glicko2(me, [{ r: 1700, rd: 50, s: 1 }], PUZZLE).r > 1500);
    assert.ok(glicko2(me, [{ r: 1300, rd: 50, s: 0 }], PUZZLE).r < 1500);
    const draw = glicko2(me, [{ r: 1500, rd: 50, s: 0.5 }], PUZZLE);
    close(draw.r, 1500, 1e-6, "a draw against an equal opponent");
  });

  it("holds no constants: a custom config is honoured", () => {
    const me: GlickoState = { r: 1500, rd: 300, vol: 0.06 };
    const games = [{ r: 1500, rd: 50, s: 1 }];
    const tight = glicko2(me, games, { tau: 0.3, rdFloor: 280, rdCeil: 290, sigmaMax: 0.05 });
    assert.ok(tight.rd >= 280 && tight.rd <= 290, `RD ${tight.rd}`);
    assert.ok(tight.vol <= 0.05);
    const ceil = glicko2({ r: 1500, rd: 340, vol: 0.09 }, [], { tau: 0.5, rdFloor: 10, rdCeil: 200, sigmaMax: 0.2 });
    assert.equal(ceil.rd, 200);
    const t1 = glicko2({ r: 1500, rd: 100, vol: 0.06 }, [{ r: 2100, rd: 50, s: 1 }], { ...OPEN, tau: 0.2 });
    const t2 = glicko2({ r: 1500, rd: 100, vol: 0.06 }, [{ r: 2100, rd: 50, s: 1 }], { ...OPEN, tau: 1.2 });
    assert.ok(t2.vol > t1.vol, "a larger τ lets the volatility move more after a surprise");
  });
});

describe("PUZZLE preset", () => {
  it("is τ 0.5, RD 50–350, σ ≤ 0.1", () => {
    assert.deepEqual({ ...PUZZLE }, { tau: 0.5, rdFloor: 50, rdCeil: 350, sigmaMax: 0.1 });
    assert.ok(Object.isFrozen(PUZZLE));
    assert.equal(rating.presets.PUZZLE, PUZZLE);
    assert.equal(rating.PUZZLE, PUZZLE);
    assert.equal(rating.glicko2, glicko2);
  });

  // Reference vectors: one puzzle (RD 50) per period. Row 1 checked by hand through the paper's steps (μ −0.0921,
  // φ 1.4391, g(φj) 0.98764, E 0.47728, v 4.1091, φ′ 1.17414 → RD′ 203.97, μ′ 0.61962 → r′ 1607.64); all rows match a
  // separate transcription of the paper's algorithm (WP-B hand-back).
  const vectors: [GlickoState, number, 0 | 0.5 | 1, GlickoState][] = [
    [{ r: 1484, rd: 250, vol: 0.06 }, 1500, 1, { r: 1607.64, rd: 203.97, vol: 0.06 }],
    [{ r: 1484, rd: 250, vol: 0.06 }, 1500, 0, { r: 1371.11, rd: 203.97, vol: 0.06 }],
    [{ r: 1512, rd: 80, vol: 0.06 }, 1600, 1, { r: 1533.95, rd: 78.75, vol: 0.06 }],
    [{ r: 1512, rd: 80, vol: 0.06 }, 1400, 0.5, { r: 1506.56, rd: 78.82, vol: 0.06 }],
  ];
  for (const [state, puzzle, s, want] of vectors) {
    it(`r ${state.r}/RD ${state.rd} vs ${puzzle} scoring ${s}`, () => {
      const next = glicko2(state, [{ r: puzzle, rd: 50, s }], PUZZLE);
      close(next.r, want.r, 0.01, "r′");
      close(next.rd, want.rd, 0.01, "RD′");
      close(next.vol, want.vol, 0.0001, "σ′");
    });
  }

  it("clamps RD at the floor and the volatility at the cap", () => {
    assert.equal(glicko2({ r: 1500, rd: 20, vol: 0.001 }, [{ r: 1500, rd: 50, s: 1 }], PUZZLE).rd, 50);
    const wild = glicko2({ r: 1500, rd: 20, vol: 0.5 }, [{ r: 1500, rd: 50, s: 1 }], PUZZLE);
    assert.equal(wild.vol, 0.1);
    close(wild.r, 1521.21, 0.01, "r′ uses the unclamped σ′ inside the period");
    close(wild.rd, 86.38, 0.01, "RD′");
  });
});

// ── P9 (phase-09 plan 8.6, 12.1, 12.7): the GAME preset. The PUZZLE cases above are P5's and unchanged. ──

// ES imports are hoisted, so these appended lines load with the ones at the top.
import { readFileSync } from "node:fs";
import { GAME } from "./presets";
import { periodTerms, updateAfterGame } from "./game";

describe("GAME preset (P9)", () => {
  type Vector = {
    name: string;
    tau: number;
    player: GlickoState;
    games: { r: number; rd: number; s: number }[];
    expected: GlickoState & { v: number; delta: number };
  };
  const fixture = JSON.parse(
    readFileSync(new URL("../../test/fixtures/glicko2-vectors.json", import.meta.url), "utf8"),
  ) as { generator: { kind: string; sha256: string }; vectors: Vector[] };
  /** The GAME code path with its clamps opened (the vectors were made without clamps). */
  const unclamped = (tau: number): GlickoConfig => ({ ...GAME, tau, rdFloor: 0, rdCeil: Number.POSITIVE_INFINITY, sigmaMax: Number.POSITIVE_INFINITY });

  it("is τ 0.75, RD 45–350, σ ≤ 0.1, 7 idle days per period, rating 100–3200, frozen", () => {
    assert.deepEqual(
      { tau: GAME.tau, rdFloor: GAME.rdFloor, rdCeil: GAME.rdCeil, sigmaMax: GAME.sigmaMax },
      { tau: 0.75, rdFloor: 45, rdCeil: 350, sigmaMax: 0.1 },
    );
    assert.equal(GAME.idlePeriodDays, 7);
    assert.deepEqual([...GAME.clamp], [100, 3200]);
    assert.ok(Object.isFrozen(GAME) && Object.isFrozen(GAME.clamp));
    assert.equal(rating.GAME, GAME);
    assert.equal(rating.presets.GAME, GAME);
  });

  it("reproduces Glickman (2012)'s worked example through the GAME path with τ overridden to 0.5", () => {
    const player = { r: 1500, rd: 200, vol: 0.06 };
    const games = [
      { r: 1400, rd: 30, s: 1 },
      { r: 1550, rd: 100, s: 0 },
      { r: 1700, rd: 300, s: 0 },
    ];
    const next = glicko2(player, games, { ...GAME, tau: 0.5 });
    // The paper's printed values, to two decimals (it rounds intermediate values; the exact r′ is 1464.0507).
    close(next.r, 1464.06, 0.01, "r′");
    close(next.rd, 151.52, 0.01, "RD′");
    close(next.vol, 0.05999, 0.00001, "σ′");
    const terms = periodTerms(player, games);
    close(terms.v, 1.7785, 0.005, "v");
    close(terms.delta, -0.4834, 0.005, "Δ");
  });

  it("matches the committed clean-room vectors (Glickman's example + 20 single games at τ 0.75) to 0.01", () => {
    assert.equal(fixture.generator.kind, "clean-room reference implementation");
    assert.match(fixture.generator.sha256, /^[0-9a-f]{64}$/);
    const single = fixture.vectors.filter((v) => v.games.length === 1);
    assert.equal(single.length, 20);
    assert.ok(single.every((v) => v.tau === 0.75));
    for (const v of fixture.vectors) {
      const next = glicko2(v.player, v.games, unclamped(v.tau));
      close(next.r, v.expected.r, 0.01, `${v.name} r′`);
      close(next.rd, v.expected.rd, 0.01, `${v.name} RD′`);
      close(next.vol, v.expected.vol, 0.00001, `${v.name} σ′`);
      const terms = periodTerms(v.player, v.games);
      close(terms.v, v.expected.v, 1e-6 * Math.max(1, v.expected.v), `${v.name} v`);
      close(terms.delta, v.expected.delta, 1e-6 * Math.max(1, Math.abs(v.expected.delta)), `${v.name} Δ`);
    }
  });

  it("updateAfterGame equals the vectors when GAME's bounds do not bite", () => {
    let checked = 0;
    for (const v of fixture.vectors.filter((x) => x.games.length === 1 && x.tau === GAME.tau)) {
      const e = v.expected;
      if (e.rd < GAME.rdFloor || e.rd > GAME.rdCeil || e.vol > GAME.sigmaMax || e.r < 100 || e.r > 3200) continue;
      const g = v.games[0]!;
      const out = updateAfterGame(
        { rating: v.player.r, rd: v.player.rd, vol: v.player.vol, games: 7 },
        { rating: g.r, rd: g.rd },
        g.s as 0 | 0.5 | 1,
        0,
        GAME,
      );
      close(out.rating, e.r, 0.01, `${v.name} r′`);
      close(out.rd, e.rd, 0.01, `${v.name} RD′`);
      close(out.vol, e.vol, 0.00001, `${v.name} σ′`);
      checked++;
    }
    assert.ok(checked >= 15, `only ${checked} vectors inside GAME's bounds`);
  });

  it("equal players 1500/350: a win and a loss are symmetric, a draw changes nothing", () => {
    const me = { rating: 1500, rd: 350, vol: 0.06, games: 0 };
    const opp = { rating: 1500, rd: 350 };
    const win = updateAfterGame(me, opp, 1);
    const loss = updateAfterGame(me, opp, 0);
    const draw = updateAfterGame(me, opp, 0.5);
    assert.ok(win.delta > 0);
    close(win.rating - 1500, 1500 - loss.rating, 1e-9, "+d / −d");
    assert.equal(win.delta, -loss.delta);
    close(draw.rating, 1500, 1e-9, "draw");
    assert.equal(draw.delta, 0);
  });

  it("the RD shrinks after every game and σ stays ≤ 0.1", () => {
    let s = { rating: 1500, rd: 350, vol: 0.06, games: 0, peak: null as number | null };
    const scores: (0 | 0.5 | 1)[] = [1, 1, 0, 0.5, 1, 0, 0, 1, 1, 1, 0.5, 0, 1, 1, 1, 1, 0, 1, 1, 1];
    for (const [i, sc] of scores.entries()) {
      const out = updateAfterGame(s, { rating: 1400 + (i % 5) * 60, rd: 80 }, sc);
      assert.ok(out.rd < s.rd || out.rd === GAME.rdFloor, `game ${i}: RD ${s.rd} → ${out.rd}`);
      assert.ok(out.vol <= 0.1);
      s = { rating: out.rating, rd: out.rd, vol: out.vol, games: out.games, peak: out.peak };
    }
    assert.equal(s.games, 20);
  });

  it("clamps the rating to 100 and 3200 and the RD at 45", () => {
    assert.equal(updateAfterGame({ rating: 105, rd: 300, vol: 0.06, games: 3 }, { rating: 400, rd: 50 }, 0).rating, 100);
    assert.equal(updateAfterGame({ rating: 3195, rd: 300, vol: 0.06, games: 3 }, { rating: 2900, rd: 50 }, 1).rating, 3200);
    assert.equal(updateAfterGame({ rating: 1500, rd: 45, vol: 0.03, games: 300 }, { rating: 1500, rd: 45 }, 0.5).rd, 45);
    const wild = updateAfterGame({ rating: 1500, rd: 46, vol: 0.5, games: 30 }, { rating: 1500, rd: 46 }, 1);
    assert.equal(wild.vol, 0.1);
  });

  it("is deterministic: the same inputs give the same bits", () => {
    const a = updateAfterGame({ rating: 1184.37, rd: 87.2, vol: 0.0611, games: 12, peak: 1201 }, { rating: 1212.9, rd: 64.1 }, 0.5, 31.7);
    const b = updateAfterGame({ rating: 1184.37, rd: 87.2, vol: 0.0611, games: 12, peak: 1201 }, { rating: 1212.9, rd: 64.1 }, 0.5, 31.7);
    assert.deepEqual(a, b);
    assert.ok(Object.is(a.rating, b.rating) && Object.is(a.rd, b.rd) && Object.is(a.vol, b.vol));
  });

  it("counts the game, keeps the peak and flags provisional below 5 games", () => {
    const first = updateAfterGame({ rating: 1184, rd: 200, vol: 0.06, games: 0, peak: null }, { rating: 1200, rd: 200 }, 1);
    assert.equal(first.games, 1);
    assert.equal(first.peak, first.after);
    assert.equal(first.peakChanged, true);
    assert.equal(first.provisional, true);
    const loss = updateAfterGame({ rating: first.rating, rd: first.rd, vol: first.vol, games: 4, peak: first.peak }, { rating: 1200, rd: 200 }, 0);
    assert.equal(loss.peak, first.peak);
    assert.equal(loss.peakChanged, false);
    assert.equal(loss.games, 5);
    assert.equal(loss.provisional, false);
    assert.equal(loss.delta, loss.after - loss.before);
  });
});

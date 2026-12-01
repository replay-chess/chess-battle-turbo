// Stakes (phase-09 plan 8.8, 12.1).
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { mulberry32 } from "../bot/strength";
import { updateAfterGame, updateBothAfterGame } from "./game";
import { edgeEloFor } from "./handicap";
import { gameStakes, stakesFor } from "./stakes";

describe("stakes", () => {
  it("win > draw > loss, and each equals the delta updateAfterGame applies for that result", () => {
    const rnd = mulberry32(42);
    for (let i = 0; i < 300; i++) {
      const me = { rating: 400 + rnd() * 2000, rd: 45 + rnd() * 300, vol: 0.04 + rnd() * 0.06, games: Math.floor(rnd() * 60) };
      const opp = { rating: me.rating + (rnd() - 0.5) * 400, rd: 45 + rnd() * 300 };
      const edge = edgeEloFor(Math.round((rnd() - 0.5) * 300), "w");
      const s = stakesFor(me, opp, edge);
      assert.ok(s.win >= s.draw && s.draw >= s.loss, JSON.stringify(s));
      assert.ok(s.win > s.loss);
      assert.equal(s.win, updateAfterGame(me, opp, 1, edge).delta);
      assert.equal(s.draw, updateAfterGame(me, opp, 0.5, edge).delta);
      assert.equal(s.loss, updateAfterGame(me, opp, 0, edge).delta);
    }
  });

  it("gameStakes matches the finish of both sides (the resign confirm's number is the result card's)", () => {
    const white = { rating: 1184, rd: 120, vol: 0.06, games: 14 };
    const black = { rating: 1212, rd: 90, vol: 0.06, games: 30 };
    const edgeWhite = 64;
    const st = gameStakes(white, black, edgeWhite);
    const blackWins = updateBothAfterGame(white, black, 0, edgeWhite);
    assert.equal(st.w.loss, blackWins.w.delta);
    assert.equal(st.b.win, blackWins.b.delta);
    const draw = updateBothAfterGame(white, black, 0.5, edgeWhite);
    assert.equal(st.w.draw, draw.w.delta);
    assert.equal(st.b.draw, draw.b.delta);
    assert.ok(st.w.loss < 0 && st.b.win > 0);
  });

  it("a favourable position earns fewer points for a win", () => {
    const me = { rating: 1500, rd: 100, vol: 0.06, games: 20 };
    const opp = { rating: 1500, rd: 100 };
    assert.ok(stakesFor(me, opp, 96).win < stakesFor(me, opp, 0).win);
    assert.ok(stakesFor(me, opp, 96).loss < stakesFor(me, opp, 0).loss);
  });
});

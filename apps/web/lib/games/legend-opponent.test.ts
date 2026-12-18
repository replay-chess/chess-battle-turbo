// fix-r5 F8 (staging 2026-12-16): a legend game in Home's recent games and the archive read "Engine 2200".
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { gameOpponentName, legendOpponentName } from "./legend-opponent";

describe("legendOpponentName", () => {
  const kt = { mode: "LEGEND_BOT", positionTitle: "Kasparov vs Topalov", opponentName: "Engine 2200" };
  it("names the legend the engine played: the other side of the position", () => {
    assert.equal(legendOpponentName({ ...kt, color: "w" }), "Topalov");
    assert.equal(legendOpponentName({ ...kt, color: "b" }), "Kasparov");
    assert.equal(legendOpponentName({ ...kt, positionTitle: "Morphy vs Duke Karl & Count Isouard", color: "w" }), "Duke Karl & Count Isouard");
  });
  it("other titles name the game; other modes and missing titles keep the stored name", () => {
    assert.equal(legendOpponentName({ ...kt, positionTitle: "Opera Game", color: "w" }), "Opera Game");
    assert.equal(legendOpponentName({ ...kt, positionTitle: null, color: "w" }), "Engine 2200");
    assert.equal(legendOpponentName({ mode: "BOT", positionTitle: "Kasparov vs Topalov", color: "w", opponentName: "Engine 800" }), "Engine 800");
  });
});

// fix-r9 item 4: one name for a game's opponent everywhere a game is listed or titled.
it("gameOpponentName: the legend's side, Engine <n> for a plain bot (never the bot account), else the stored name", () => {
  const legend = { mode: "LEGEND_BOT", positionTitle: "Kasparov vs Topalov", color: "w" as const, opponentName: "Engine 2200", botElo: 2200 };
  assert.equal(gameOpponentName(legend), "Topalov");
  assert.equal(gameOpponentName({ ...legend, color: "b" }), "Kasparov");
  assert.equal(gameOpponentName({ mode: "BOT", positionTitle: null, color: "w", opponentName: "Chess Bot", botElo: 1400 }), "Engine 1400");
  assert.equal(gameOpponentName({ mode: "BOT", positionTitle: null, color: "w", opponentName: "Engine 800", botElo: null }), "Engine 800");
  assert.equal(gameOpponentName({ mode: "ONLINE", positionTitle: null, color: "w", opponentName: "tal_fan_77", botElo: null }), "tal_fan_77");
});

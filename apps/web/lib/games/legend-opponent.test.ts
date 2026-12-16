// fix-r5 F8 (staging 2026-12-16): a legend game in Home's recent games and the archive read "Engine 2200".
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { legendOpponentName } from "./legend-opponent";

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

// fix-r5 F12 (staging 2026-12-16 m7b): the legend game's phone top bar at 360: "Morphy vs Brunswick & Isouard" wrapped to
// two lines plus the subline and spilled past the 44 px bar. Two single lines; a long name moves its opponent down.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { TOPBAR_NAME_MAX, legendTopBarLines } from "./LegendGameHeader";

describe("legendTopBarLines", () => {
  it("a short game name stays whole over the practice line", () => {
    assert.deepEqual(legendTopBarLines("Kasparov vs Topalov", { heroName: "Kasparov", opponentName: "Topalov", seriesNo: 2 }, "5+3"), {
      title: "Kasparov vs Topalov",
      sub: "5+3 · practice · game 2",
      full: "Kasparov vs Topalov · 5+3 · practice · game 2",
    });
  });
  it("a long one: the legend's short name on top, the opponent in the subline, nothing cut mid-word", () => {
    const l = legendTopBarLines("Morphy vs Brunswick & Isouard", { heroName: "Morphy", opponentName: "Brunswick & Isouard", seriesNo: 1 }, "10+0");
    assert.equal(l.title, "Morphy");
    assert.equal(l.sub, "vs Brunswick & Isouard · 10+0 · game 1");
    assert.equal(l.full, "Morphy vs Brunswick & Isouard · 10+0 · practice · game 1");
    assert.ok(l.title.length <= TOPBAR_NAME_MAX);
  });
  // fix-r8 (staging 59201199 at 360: "Morphy" in the back link and again as the title).
  it("entered from the legend's page (the back link names the legend): the title is the opponent, never the legend again", () => {
    const l = legendTopBarLines("Morphy vs Brunswick & Isouard", { heroName: "Morphy", opponentName: "Brunswick & Isouard", seriesNo: 1 }, "10+0", "Morphy");
    assert.equal(l.title, "vs Brunswick & Isouard");
    assert.equal(l.sub, "10+0 · practice · game 1");
    assert.doesNotMatch(`${l.title} ${l.sub}`, /Morphy/);
    assert.equal(legendTopBarLines("Morphy vs Brunswick & Isouard", { heroName: "Morphy", opponentName: "Brunswick & Isouard", seriesNo: 1 }, "10+0", "Position").title, "Morphy");
  });
});

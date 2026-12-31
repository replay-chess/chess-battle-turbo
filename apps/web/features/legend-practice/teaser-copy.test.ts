// regression: legend-resign-before-move (2026-12-04 staging pass, minor 4, phone and 1440): resigning a legend game
// before the first move read "The coach has graded every move of this game." and "The full review grades the game…";
// such a game is too short to review (P3 SKIPPED) and has no move to compare.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ENDED_EARLY_HEAD, NO_MOVE_TEXT, SAVED_OFFLINE_TEXT, TOO_SHORT_BODY, teaserBody, teaserCopy } from "./teaser-copy";

const HERO = "Morphy";
const graded = { teaserKey: "graded" as const, legendMoveSan: "10.Nxb5", userFirstSan: null };

describe("legend teaser copy", () => {
  it("no move of the member's: says so, reveals the legend's move, never claims a graded review", () => {
    const c = teaserCopy({ reveal: graded, memberMoves: 0, plies: 0, heroName: HERO, online: true });
    assert.equal(c.head, "You didn't play a move. Morphy played 10.Nxb5 here.");
    assert.equal(c.body, TOO_SHORT_BODY);
    assert.doesNotMatch(`${c.head} ${c.body}`, /graded every move|full review grades/);
    // No legend move stored, or the member played the other side: no reveal.
    assert.equal(teaserCopy({ reveal: { ...graded, legendMoveSan: null }, memberMoves: 0, plies: 0, heroName: HERO, online: true }).head, NO_MOVE_TEXT);
    assert.equal(teaserCopy({ reveal: { ...graded, teaserKey: "other_side" }, memberMoves: 0, plies: 1, heroName: HERO, online: true }).head, NO_MOVE_TEXT);
  });

  it("a game under the analysis threshold is too short to review", () => {
    const found = teaserCopy({ reveal: { teaserKey: "found", legendMoveSan: "10.Nxb5", userFirstSan: "10.Nxb5" }, memberMoves: 1, plies: 2, heroName: HERO, online: true });
    assert.equal(found.head, "You found 10.Nxb5, the move Morphy played.");
    assert.equal(found.body, TOO_SHORT_BODY);
    assert.equal(teaserCopy({ reveal: { ...graded, legendMoveSan: null }, memberMoves: 2, plies: 3, heroName: HERO, online: true }).head, ENDED_EARLY_HEAD);
  });

  it("a reviewed game keeps the design's lines; pending and offline as before", () => {
    const c = teaserCopy({ reveal: { teaserKey: "different", legendMoveSan: "24.Rxd4", userFirstSan: "24.Qc1" }, memberMoves: 7, plies: 14, heroName: "Kasparov", online: true });
    assert.deepEqual(c, { head: "You played 24.Qc1. Kasparov played 24.Rxd4 here.", body: teaserBody(7) });
    assert.equal(teaserCopy({ reveal: graded, memberMoves: 7, plies: 14, heroName: HERO, online: true }).head, "The coach has graded every move of this game.");
    assert.equal(teaserCopy({ reveal: null, memberMoves: 7, plies: 14, heroName: HERO, online: true }).head, null);
    assert.equal(teaserCopy({ reveal: null, memberMoves: 7, plies: 14, heroName: HERO, online: false }).head, SAVED_OFFLINE_TEXT);
  });
});

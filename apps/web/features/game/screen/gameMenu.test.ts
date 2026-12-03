import assert from "node:assert/strict";
import { test } from "node:test";
import { gameMenuItems } from "./gameMenu";

// regression: D9 — a spectator's ⋯ button was named "More: Resign, Flip Board, Sound"; its menu has no Resign.
test("the ⋯ button names exactly the items of its menu", () => {
  assert.equal(gameMenuItems("spect", 10).label, "More: Flip Board, Sound");
  assert.equal(gameMenuItems("spect", 10).resign, false);
  assert.equal(gameMenuItems("online", 10).label, "More: Resign, Flip Board, Sound");
  assert.equal(gameMenuItems("abort", 0).label, "More: Abort Game, Flip Board, Sound");
  assert.equal(gameMenuItems("bot", 1).label, "More: Resign, Abort Game, Flip Board, Sound");
  assert.equal(gameMenuItems("bot", 2).label, "More: Resign, Offer Draw, Flip Board, Sound");
  assert.equal(gameMenuItems("over", 40).label, "More: Flip Board, Sound");
});

// Phase 10 (plan §4.19, §13 WP2 acceptance "flag off → the in-game item is hidden"): "Board settings" exists only with
// `account-v3`, for every menu variant, and the ⋯ label names it then.
test("Board settings is in the menu only with account-v3", () => {
  for (const v of ["spect", "online", "abort", "bot", "over"] as const) {
    assert.equal(gameMenuItems(v, 4).boardSettings, false, v);
    assert.doesNotMatch(gameMenuItems(v, 4).label, /Board settings/, v);
    assert.equal(gameMenuItems(v, 4, { boardSettings: false }).boardSettings, false, v);
    assert.equal(gameMenuItems(v, 4, { boardSettings: true }).boardSettings, true, v);
    assert.match(gameMenuItems(v, 4, { boardSettings: true }).label, /, Board settings$/, v);
  }
  assert.equal(gameMenuItems("online", 10, { boardSettings: true }).label, "More: Resign, Flip Board, Sound, Board settings");
});

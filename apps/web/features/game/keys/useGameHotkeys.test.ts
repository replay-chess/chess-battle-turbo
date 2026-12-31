// ↑/↓ on the ⋯ menu button (2026-12-03 staging, old m5): after a pointer-opened menu closes, focus is back on its
// button and Radix would open the menu again on ArrowDown; on the game page ↑/↓ are first/latest move (plan 4.6.1).
import assert from "node:assert/strict";
import { test } from "node:test";
import { absPly } from "@repo/game-core/client/reducer";
import { createInertController } from "../controller";
import { buildDemoFixture } from "../demo/fixtures";
import { menuButtonPlyKey, stepPly } from "./useGameHotkeys";

const key = (k: string, mods: Partial<{ altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }> = {}) => ({
  key: k,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  ...mods,
});

function controllerWithHistory() {
  const f = buildDemoFixture({ state: "your_move" });
  const ctl = createInertController(f.game.state, { now: f.serverNow });
  const s = ctl.store.getState().state;
  assert.ok(absPly(s) - s.startPly >= 2, "the fixture has moves to step through");
  return ctl;
}

test("ArrowDown on the menu button jumps to the latest move and is handled (Radix does not open the menu)", () => {
  const ctl = controllerWithHistory();
  const s = ctl.store.getState().state;
  ctl.store.dispatch({ type: "view", ply: s.startPly });
  assert.notEqual(ctl.store.getState().view, null);
  assert.equal(menuButtonPlyKey(ctl, key("ArrowDown")), true);
  assert.equal(ctl.store.getState().view, null, "back to live");
});

test("ArrowUp on the menu button goes to the first move; at live, ArrowDown is still handled (never opens the menu)", () => {
  const ctl = controllerWithHistory();
  const s = ctl.store.getState().state;
  assert.equal(menuButtonPlyKey(ctl, key("ArrowUp")), true);
  assert.equal(ctl.store.getState().view, s.startPly);
  ctl.store.dispatch({ type: "view", ply: null });
  assert.equal(menuButtonPlyKey(ctl, key("ArrowDown")), true);
  assert.equal(ctl.store.getState().view, null);
});

test("Enter, Space, other keys and modified arrows are left to the menu button", () => {
  const ctl = controllerWithHistory();
  for (const k of [key("Enter"), key(" "), key("ArrowLeft"), key("ArrowDown", { shiftKey: true }), key("ArrowDown", { altKey: true })]) {
    assert.equal(menuButtonPlyKey(ctl, k), false, JSON.stringify(k));
  }
});

test("stepPly: prev/next walk one ply, next at live is a no-op", () => {
  const ctl = controllerWithHistory();
  const s = ctl.store.getState().state;
  const live = absPly(s);
  assert.equal(stepPly(ctl, "next"), false);
  assert.equal(stepPly(ctl, "prev"), true);
  assert.equal(ctl.store.getState().view, live - 1);
  assert.equal(stepPly(ctl, "next"), true);
  assert.equal(ctl.store.getState().view, null);
});

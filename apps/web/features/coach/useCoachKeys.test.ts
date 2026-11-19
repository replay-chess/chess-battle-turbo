// The coach's keyboard shortcuts (phase-07 plan §4.2.5): single keys only with a fine pointer, the switch on, outside
// fields and modals; Esc everywhere but a modal or menu; `/` focuses the box; 1–4 chips, B board, Space listen, E explain.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { coachKeyFor, type CoachKeyContext } from "./useCoachKeys";

const CTX: CoachKeyContext = { coarse: false, singleKeyEnabled: true, editable: false, modalOpen: false, menuOpen: false, onControl: false };

function key(k: string, code: string, extra: Partial<{ metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean; repeat: boolean; isComposing: boolean; defaultPrevented: boolean }> = {}) {
  return { key: k, code, metaKey: false, ctrlKey: false, altKey: false, repeat: false, isComposing: false, defaultPrevented: false, ...extra };
}

describe("coachKeyFor", () => {
  it("maps the §4.2.5 keys", () => {
    assert.equal(coachKeyFor(key("/", "Slash"), CTX), "focus");
    assert.equal(coachKeyFor(key("Escape", "Escape"), CTX), "escape");
    assert.equal(coachKeyFor(key("1", "Digit1"), CTX), "chip-1");
    assert.equal(coachKeyFor(key("4", "Digit4"), CTX), "chip-4");
    assert.equal(coachKeyFor(key("5", "Digit5"), CTX), null);
    assert.equal(coachKeyFor(key("b", "KeyB"), CTX), "board");
    assert.equal(coachKeyFor(key("e", "KeyE"), CTX), "explain");
    assert.equal(coachKeyFor(key(" ", "Space"), CTX), "listen");
  });

  it("keyboard layouts without `code` fall back to `key`", () => {
    assert.equal(coachKeyFor(key("b", ""), CTX), "board");
    assert.equal(coachKeyFor(key("2", ""), CTX), "chip-2");
  });

  it("Esc works from the question box (Stop / blur) but not over a modal or an open menu", () => {
    assert.equal(coachKeyFor(key("Escape", "Escape"), { ...CTX, editable: true }), "escape");
    assert.equal(coachKeyFor(key("Escape", "Escape"), { ...CTX, coarse: true, singleKeyEnabled: false }), "escape");
    assert.equal(coachKeyFor(key("Escape", "Escape"), { ...CTX, modalOpen: true }), null);
    assert.equal(coachKeyFor(key("Escape", "Escape"), { ...CTX, menuOpen: true }), null);
  });

  it("single keys stay quiet in fields, on touch, with the switch off, over modals and menus (WCAG 2.1.4)", () => {
    for (const ctx of [{ editable: true }, { coarse: true }, { singleKeyEnabled: false }, { modalOpen: true }, { menuOpen: true }]) {
      assert.equal(coachKeyFor(key("/", "Slash"), { ...CTX, ...ctx }), null, JSON.stringify(ctx));
      assert.equal(coachKeyFor(key("1", "Digit1"), { ...CTX, ...ctx }), null, JSON.stringify(ctx));
      assert.equal(coachKeyFor(key("b", "KeyB"), { ...CTX, ...ctx }), null, JSON.stringify(ctx));
    }
  });

  it("modifiers, repeats, IME composition and handled events are ignored", () => {
    assert.equal(coachKeyFor(key("b", "KeyB", { metaKey: true }), CTX), null);
    assert.equal(coachKeyFor(key("b", "KeyB", { ctrlKey: true }), CTX), null);
    assert.equal(coachKeyFor(key("b", "KeyB", { altKey: true }), CTX), null);
    assert.equal(coachKeyFor(key("B", "KeyB", { shiftKey: true }), CTX), null);
    assert.equal(coachKeyFor(key("b", "KeyB", { repeat: true }), CTX), null);
    assert.equal(coachKeyFor(key("b", "KeyB", { isComposing: true }), CTX), null);
    assert.equal(coachKeyFor(key("b", "KeyB", { defaultPrevented: true }), CTX), null);
    assert.equal(coachKeyFor(key("Escape", "Escape", { repeat: true }), CTX), null);
  });

  it("Space on a button is the button's own click, not Listen", () => {
    assert.equal(coachKeyFor(key(" ", "Space"), { ...CTX, onControl: true }), null);
  });

  it("AltGraph characters (`/` on some layouts) are not treated as modified", () => {
    const e = { ...key("/", "Digit7", { ctrlKey: true, altKey: true }), getModifierState: (k: string) => k === "AltGraph" };
    assert.equal(coachKeyFor(e, CTX), "focus");
  });
});

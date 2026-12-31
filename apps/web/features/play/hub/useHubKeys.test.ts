// The hub's keys (phase-09 plan §4.1 "Interactions and keys"): which keydown means which action, and the gates.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { findCollisions, PLAY_HUB_SHORTCUTS, registerPageShortcuts, SHORTCUT_SECTIONS, shortcutSections } from "@/lib/shell/shortcuts";
import { hubKeyFor, type HubKeyContext } from "./useHubKeys";

const OK: HubKeyContext = { coarse: false, singleKeyEnabled: true, editable: false, modalOpen: false, onControl: false };
const key = (k: string, code = "", extra: Record<string, unknown> = {}) => ({ key: k, code, ...extra }) as Parameters<typeof hubKeyFor>[0];

describe("hubKeyFor", () => {
  it("1–4, /, Enter and F", () => {
    assert.equal(hubKeyFor(key("1", "Digit1"), OK), "tab-1");
    assert.equal(hubKeyFor(key("4", "Numpad4"), OK), "tab-4");
    assert.equal(hubKeyFor(key("2"), OK), "tab-2");
    assert.equal(hubKeyFor(key("/", "Slash"), OK), "search");
    assert.equal(hubKeyFor(key("Enter", "Enter"), OK), "primary");
    assert.equal(hubKeyFor(key("f", "KeyF"), OK), "flip");
    assert.equal(hubKeyFor(key("5", "Digit5"), OK), null);
    assert.equal(hubKeyFor(key("g", "KeyG"), OK), null);
  });

  it("the gates: coarse pointers, the single-key switch, fields, modals, modifiers, repeats, prevented keys", () => {
    assert.equal(hubKeyFor(key("1", "Digit1"), { ...OK, coarse: true }), null);
    assert.equal(hubKeyFor(key("1", "Digit1"), { ...OK, singleKeyEnabled: false }), null);
    assert.equal(hubKeyFor(key("1", "Digit1"), { ...OK, editable: true }), null);
    assert.equal(hubKeyFor(key("/", "Slash"), { ...OK, editable: true }), null);
    assert.equal(hubKeyFor(key("1", "Digit1"), { ...OK, modalOpen: true }), null);
    assert.equal(hubKeyFor(key("1", "Digit1", { metaKey: true }), OK), null);
    assert.equal(hubKeyFor(key("1", "Digit1", { ctrlKey: true }), OK), null);
    assert.equal(hubKeyFor(key("F", "KeyF", { shiftKey: true }), OK), null);
    assert.equal(hubKeyFor(key("1", "Digit1", { repeat: true }), OK), null);
    assert.equal(hubKeyFor(key("1", "Digit1", { defaultPrevented: true }), OK), null);
    assert.equal(hubKeyFor(key("1", "Digit1", { isComposing: true }), OK), null);
  });

  it("Enter on a focused control is the control's own", () => {
    assert.equal(hubKeyFor(key("Enter", "Enter"), { ...OK, onControl: true }), null);
  });
});

describe("PLAY_HUB_SHORTCUTS", () => {
  it("takes `/` from the palette and collides with nothing else", () => {
    const global = SHORTCUT_SECTIONS.filter((s) => s.scope === "global");
    assert.deepEqual(findCollisions([...global, PLAY_HUB_SHORTCUTS]), []);
    // Without the take-over, `/` is a collision with the palette row.
    const plain = { ...PLAY_HUB_SHORTCUTS, takes: [] };
    assert.deepEqual(findCollisions([...global, plain]).map((c) => c.binding), ["/"]);
  });

  it("lists the hub's keys in the `?` dialog only while registered", () => {
    const off = registerPageShortcuts("play-hub", PLAY_HUB_SHORTCUTS);
    assert.ok(shortcutSections().some((s) => s.title === "On the Play Hub"));
    off();
    assert.ok(!shortcutSections().some((s) => s.title === "On the Play Hub"));
  });
});

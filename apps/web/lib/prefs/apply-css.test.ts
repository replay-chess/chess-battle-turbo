import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { prefsSectionDefaults } from "@repo/contracts/http/preferences.plain";
import { applyPrefAttributes, prefAttributes, resolveTheme } from "./apply-css";

describe("prefs → <html> attributes", () => {
  it("the defaults: graphite, coordinates inside, marks on, classic standard normal, material on, motion system, dim on", () => {
    assert.deepEqual(prefAttributes(prefsSectionDefaults()), {
      "data-board-theme": "graphite",
      "data-board-coords": "inside",
      "data-board-last": "on",
      "data-board-legal": "on",
      "data-piece-shadow": "classic",
      "data-piece-size": "standard",
      "data-piece-anim": "normal",
      "data-material": "on",
      "data-motion": "system",
      "data-board-dim": "on",
    });
  });

  it("invalid or missing leaves are left out (the CSS defaults apply)", () => {
    assert.deepEqual(prefAttributes({ board: { theme: "<script>", coords: 3 } }), {});
    assert.deepEqual(prefAttributes({}), {});
  });

  it("applyPrefAttributes writes only what changed", () => {
    const attrs = new Map<string, string>([["data-board-theme", "walnut"]]);
    const root = { getAttribute: (k: string) => attrs.get(k) ?? null, setAttribute: (k: string, v: string) => void attrs.set(k, v) };
    const changed = applyPrefAttributes(root, { board: { theme: "walnut", coords: "off" } });
    assert.deepEqual(changed, ["data-board-coords"]);
    assert.equal(attrs.get("data-board-coords"), "off");
  });

  it("resolveTheme", () => {
    assert.equal(resolveTheme("dark", false), "dark");
    assert.equal(resolveTheme("light", true), "light");
    assert.equal(resolveTheme("system", true), "dark");
    assert.equal(resolveTheme("system", false), "light");
  });
});

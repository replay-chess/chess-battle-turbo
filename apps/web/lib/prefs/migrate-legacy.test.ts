import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { legacyChanges, legacyMarkerKey, migrateLegacyPrefs } from "./migrate-legacy";
import { createPrefsStore, type PrefsStorage } from "./store";

function storage(entries: Record<string, string>): PrefsStorage & { map: Map<string, string> } {
  const map = new Map(Object.entries(entries));
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v), removeItem: (k) => void map.delete(k) };
}

describe("legacy device settings → synced prefs (once)", () => {
  it("maps chess-battle-theme, chess-sound-muted and rc-single-key-shortcuts", () => {
    const read = (k: string) => ({ "chess-battle-theme": "dark", "chess-sound-muted": "true", "rc-single-key-shortcuts": "0" })[k] ?? null;
    assert.deepEqual(legacyChanges(read), [
      ["appearance.theme", "dark"],
      ["sound.board", false],
      ["appearance.singleKeyShortcuts", false],
    ]);
    assert.deepEqual(legacyChanges(() => null), []);
  });

  it("a member without a server document gets the legacy values as local changes, once", () => {
    const s = storage({ "chess-battle-theme": "dark", "chess-sound-muted": "true" });
    const store = createPrefsStore("cabc", { play: {}, version: 0, updatedAt: null });
    assert.deepEqual(migrateLegacyPrefs(store, s), ["appearance.theme", "sound.board"]);
    assert.equal(store.getState().prefs.appearance.theme, "dark");
    assert.deepEqual(store.getState().sectionsPending, { appearance: { theme: "dark" }, sound: { board: false } });
    assert.equal(s.map.get(legacyMarkerKey("cabc")), "1");
    assert.deepEqual(migrateLegacyPrefs(store, s), [], "the marker stops a second run");
  });

  it("a member who already saved preferences keeps them; blocked storage moves nothing", () => {
    const s = storage({ "chess-battle-theme": "dark" });
    const store = createPrefsStore("cabc", { play: {}, version: 4, updatedAt: null });
    assert.deepEqual(migrateLegacyPrefs(store, s), []);
    assert.equal(store.getState().prefs.appearance.theme, "system");
    assert.deepEqual(migrateLegacyPrefs(store, null), []);
  });
});

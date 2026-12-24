// Phase 10's sections in the local-first store (phase-10 plan D5, §5.2, §12.1 store row): a leaf change shows at once
// and waits in `sectionsPending`; a PATCH answer acknowledges the sent leaves (a leaf changed in flight stays); older
// documents are ignored; sibling changes show without touching this tab's pending; persistence and restore.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { prefsSectionDefaults } from "@repo/contracts/http/preferences.plain";
import {
  PREFS_STORAGE_KEY,
  ackSections,
  applyServerPrefs,
  applySiblingChange,
  createPrefsStore,
  defaultSections,
  hasPending,
  readPersisted,
  restorePersisted,
  sectionsOfDoc,
  setSectionPref,
  type PrefsStorage,
} from "./store";

function memoryStorage(): PrefsStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v), removeItem: (k) => void map.delete(k) };
}

const SEED = { play: {}, version: 3, updatedAt: null };

describe("prefs store: Phase 10 sections", () => {
  it("defaults equal the contract's plain defaults; a server document is read leaf by leaf with defaults", () => {
    const { ai, ...sections } = prefsSectionDefaults();
    assert.deepEqual(defaultSections(), sections);
    assert.equal(ai.permission, "unset", "the apps' AI answer has no control on the website, so the store leaves it out");
    const s = sectionsOfDoc({ board: { theme: "walnut", coords: 7 }, sound: "nope", extra: 1 });
    assert.equal(s.board.theme, "walnut");
    assert.equal(s.board.coords, "inside", "a mistyped leaf reads its default");
    assert.deepEqual(s.sound, prefsSectionDefaults().sound);
  });

  it("setSectionPref: shows at once, waits in sectionsPending, persists; the current value is a no-op", () => {
    const storage = memoryStorage();
    const store = createPrefsStore("cabc", SEED);
    setSectionPref(store, "board.theme", "walnut", storage);
    setSectionPref(store, "notifications.channels.challenge.email", true, storage);
    const s = store.getState();
    assert.equal(s.prefs.board.theme, "walnut");
    assert.equal(s.sectionsBase.board.theme, "graphite");
    assert.equal(s.prefs.notifications.channels.challenge.email, true);
    assert.deepEqual(s.sectionsPending, { board: { theme: "walnut" }, notifications: { channels: { challenge: { email: true } } } });
    assert.equal(hasPending(s), true);
    const before = store.getState();
    setSectionPref(store, "board.theme", "walnut", storage);
    assert.equal(store.getState(), before);
    assert.deepEqual(JSON.parse(storage.map.get(PREFS_STORAGE_KEY)!).sectionsPending.board, { theme: "walnut" });
    assert.throws(() => setSectionPref(store, "play.tc" as never, "3+2", storage), /unknown leaf/);
  });

  it("a PATCH answer acknowledges the sent leaves; a leaf changed in flight stays pending", () => {
    const store = createPrefsStore("cabc", SEED);
    setSectionPref(store, "board.theme", "walnut", null);
    const sent = JSON.parse(JSON.stringify(store.getState().sectionsPending));
    setSectionPref(store, "board.coords", "off", null);
    const server = { ...prefsSectionDefaults(), board: { ...prefsSectionDefaults().board, theme: "walnut" } };
    assert.equal(applyServerPrefs(store, { play: {}, version: 4, updatedAt: null, sections: sectionsOfDoc(server) }, {}, null, sent), true);
    const s = store.getState();
    assert.deepEqual(s.sectionsPending, { board: { coords: "off" } });
    assert.equal(s.prefs.board.theme, "walnut");
    assert.equal(s.prefs.board.coords, "off");
    assert.equal(s.version, 4);
    assert.equal(applyServerPrefs(store, { play: {}, version: 2, updatedAt: null, sections: defaultSections() }, undefined, null), false, "older ignored");
    assert.deepEqual(ackSections({ sound: { volume: 0, board: false } }, { sound: { volume: 0 } }), { sound: { board: false } });
  });

  it("a sibling's unsent change shows here without touching this tab's pending or version", () => {
    const store = createPrefsStore("cabc", SEED);
    setSectionPref(store, "sound.volume", 30, null);
    applySiblingChange(store, {}, { board: { theme: "sage" } });
    const s = store.getState();
    assert.equal(s.prefs.board.theme, "sage");
    assert.equal(s.prefs.sound.volume, 30);
    assert.deepEqual(s.sectionsPending, { sound: { volume: 30 } });
    assert.equal(s.version, 3);
  });

  it("restorePersisted: unsent section leaves come back; a newer persisted base wins", () => {
    const storage = memoryStorage();
    const saved = { ...prefsSectionDefaults(), board: { ...prefsSectionDefaults().board, theme: "contrast" } };
    storage.setItem(PREFS_STORAGE_KEY, JSON.stringify({ u: "cabc", base: {}, pending: {}, version: 8, updatedAt: null, sections: saved, sectionsPending: { sound: { volume: 10 } } }));
    assert.equal(readPersisted(storage, "cabc")?.sections?.board.theme, "contrast");
    const store = createPrefsStore("cabc", SEED);
    assert.equal(restorePersisted(store, storage), true);
    assert.equal(store.getState().prefs.board.theme, "contrast");
    assert.equal(store.getState().prefs.sound.volume, 10);
    assert.equal(store.getState().version, 8);
  });
});

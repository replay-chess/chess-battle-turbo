// The local-first prefs store (phase-09 plan §5.4 prefs row; client-data-layer §6.3): seeding from the server render,
// local changes on top of the server base, acknowledgement of a PATCH answer (a leaf changed again in flight stays
// pending), older documents ignored, sibling changes, and the per-member persistence (another member's entry ignored,
// broken or throwing storage tolerated).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  PREFS_STORAGE_KEY,
  ackPending,
  applyServerPrefs,
  applySiblingChange,
  createPrefsStore,
  effectivePlay,
  hasPending,
  readPersisted,
  restorePersisted,
  setPlayPref,
  type PrefsStorage,
} from "./store";

function memoryStorage(): PrefsStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => void map.set(k, v),
    removeItem: (k) => void map.delete(k),
  };
}

const throwing: PrefsStorage = {
  getItem: () => {
    throw new Error("SecurityError");
  },
  setItem: () => {
    throw new Error("QuotaExceededError");
  },
  removeItem: () => undefined,
};

const SEED = { play: { botStrength: 1200 as const, tc: "5+3" as const, lastTab: "online" as const }, version: 4, updatedAt: "2026-11-18T09:00:00.000Z" };

describe("prefs store", () => {
  it("effectivePlay / ackPending: pending on top, null removes; acknowledged leaves leave, re-changed ones stay", () => {
    assert.deepEqual(effectivePlay({ tc: "5+3", botStrength: 800 }, { botStrength: 1600, tc: null }), { botStrength: 1600 });
    assert.deepEqual(ackPending({ botStrength: 1600, tc: "3+2" }, { botStrength: 1600, tc: "10+0" }), { tc: "3+2" });
    assert.deepEqual(ackPending({ tc: null }, { tc: null }), {});
    assert.equal(hasPending({ pending: {} }), false);
    assert.equal(hasPending({ pending: { tc: null } }), true);
  });

  it("seeded from the server render; a local change shows at once and waits in pending", () => {
    const storage = memoryStorage();
    const store = createPrefsStore("cmember", SEED);
    assert.deepEqual(store.getState().play, SEED.play);
    setPlayPref(store, "botStrength", 1600, storage);
    const s = store.getState();
    assert.equal(s.play.botStrength, 1600);
    assert.equal(s.base.botStrength, 1200);
    assert.deepEqual(s.pending, { botStrength: 1600 });
    assert.equal(s.version, 4);
    setPlayPref(store, "tc", null, storage);
    assert.equal(store.getState().play.tc, undefined);
    const before = store.getState();
    setPlayPref(store, "botStrength", 1600, storage);
    assert.equal(store.getState(), before, "setting the current value is a no-op");
    assert.deepEqual(JSON.parse(storage.map.get(PREFS_STORAGE_KEY)!).pending, { botStrength: 1600, tc: null });
  });

  it("a PATCH answer: base and version move, sent leaves are acknowledged, a leaf changed in flight stays pending", () => {
    const storage = memoryStorage();
    const store = createPrefsStore("cmember", SEED);
    setPlayPref(store, "botStrength", 1600, storage);
    const sent = { ...store.getState().pending };
    setPlayPref(store, "colorBot", "black", storage); // made while the PATCH is in flight
    const applied = applyServerPrefs(store, { play: { ...SEED.play, botStrength: 1600 }, version: 5, updatedAt: "2026-11-18T09:01:00.000Z" }, sent, storage);
    assert.equal(applied, true);
    const s = store.getState();
    assert.deepEqual(s.pending, { colorBot: "black" });
    assert.deepEqual(s.play, { ...SEED.play, botStrength: 1600, colorBot: "black" });
    assert.equal(s.version, 5);
  });

  it("an older document is ignored; an equal or newer one replaces the base and keeps local pending leaves", () => {
    const store = createPrefsStore("cmember", SEED);
    setPlayPref(store, "lastTab", "bot", null);
    assert.equal(applyServerPrefs(store, { play: { botStrength: 400 }, version: 3, updatedAt: null }, undefined, null), false);
    assert.equal(store.getState().play.botStrength, 1200);
    assert.equal(applyServerPrefs(store, { play: { botStrength: 2000 }, version: 6, updatedAt: null }, undefined, null), true);
    assert.deepEqual(store.getState().play, { botStrength: 2000, lastTab: "bot" });
    assert.equal(store.getState().version, 6);
  });

  it("a sibling's unsaved change shows here without touching this tab's pending or version", () => {
    const store = createPrefsStore("cmember", SEED);
    setPlayPref(store, "colorBot", "white", null);
    applySiblingChange(store, { botStrength: 2000, tc: null });
    const s = store.getState();
    assert.deepEqual(s.play, { botStrength: 2000, lastTab: "online", colorBot: "white" });
    assert.deepEqual(s.pending, { colorBot: "white" });
    assert.equal(s.version, 4);
  });

  it("restorePersisted: unsent leaves of this member come back; a newer persisted base wins; another member's entry is ignored", () => {
    const storage = memoryStorage();
    storage.setItem(PREFS_STORAGE_KEY, JSON.stringify({ u: "cmember", base: { botStrength: 800 }, pending: { tc: "10+0" }, version: 2, updatedAt: null }));
    const store = createPrefsStore("cmember", SEED);
    assert.equal(restorePersisted(store, storage), true, "an unsent leaf to send");
    assert.deepEqual(store.getState().play, { ...SEED.play, tc: "10+0" }, "the server's v4 beats the persisted v2 base");
    assert.equal(store.getState().version, 4);

    storage.setItem(PREFS_STORAGE_KEY, JSON.stringify({ u: "cmember", base: { botStrength: 2000 }, pending: {}, version: 9, updatedAt: "2026-11-18T10:00:00.000Z" }));
    const newer = createPrefsStore("cmember", SEED);
    assert.equal(restorePersisted(newer, storage), false);
    assert.deepEqual(newer.getState().play, { botStrength: 2000 });
    assert.equal(newer.getState().version, 9);

    storage.setItem(PREFS_STORAGE_KEY, JSON.stringify({ u: "cother", base: { botStrength: 400 }, pending: { tc: "1+0" }, version: 50, updatedAt: null }));
    const mine = createPrefsStore("cmember", SEED);
    assert.equal(restorePersisted(mine, storage), false);
    assert.deepEqual(mine.getState().play, SEED.play);
    assert.equal(JSON.parse(storage.map.get(PREFS_STORAGE_KEY)!).u, "cmember", "replaced by this member's entry");
  });

  it("broken or throwing storage never breaks the store", () => {
    const storage = memoryStorage();
    storage.setItem(PREFS_STORAGE_KEY, "{not json");
    assert.equal(readPersisted(storage, "cmember"), null);
    storage.setItem(PREFS_STORAGE_KEY, JSON.stringify({ u: "cmember", base: [], pending: {} }));
    assert.equal(readPersisted(storage, "cmember"), null);
    const store = createPrefsStore("cmember", SEED);
    assert.equal(restorePersisted(store, throwing), false);
    setPlayPref(store, "botStrength", 400, throwing);
    assert.equal(store.getState().play.botStrength, 400);
    assert.equal(restorePersisted(store, null), true);
  });
});

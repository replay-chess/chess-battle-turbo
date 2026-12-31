// The prefs sync engine (phase-09 plan §5.4 prefs row; api-perf AP-24) with Node's real BroadcastChannel between two
// "tabs" of one browser and a manual clock for the 500 ms debounce. The transport here is an in-memory server that
// keeps a version and the play section the way ME-3b does (per leaf, version + 1); the same engine against the real
// route on Postgres is sync.int.test.ts.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, describe, it } from "node:test";
import type { PlayPrefs, PrefsData, PrefsPatchInput } from "@repo/contracts/http/preferences";
import { PREFS_PATCH_DEBOUNCE_MS } from "@repo/contracts/http/play-paths";
import { prefsSectionDefaults } from "@repo/contracts/http/preferences.plain";
import { createPrefsStore, setPlayPref, type PrefsStore } from "./store";
import { changedLeaves, createPrefsSync, parsePrefsMessage, SIBLING_SAVED_GRACE_MS, type PrefsChannel, type PrefsSync, type Timers } from "./sync";

/** A manual clock: `advance(ms)` runs the timers due. */
function manualTimers(): Timers & { advance(ms: number): void; pending(): number } {
  let now = 0;
  let seq = 0;
  const due = new Map<number, { at: number; fn: () => void }>();
  return {
    set(fn, ms) {
      seq += 1;
      due.set(seq, { at: now + ms, fn });
      return seq;
    },
    clear(handle) {
      due.delete(handle as number);
    },
    advance(ms) {
      now += ms;
      for (const [id, t] of [...due].sort((a, b) => a[1].at - b[1].at)) {
        if (t.at > now) continue;
        due.delete(id);
        t.fn();
      }
    },
    pending: () => due.size,
  };
}

/** The server side of ME-3: per-leaf merge, version + 1 per write, GET returns the document. */
function memoryServer(initial: { play: PlayPrefs; version: number }) {
  const state = { play: { ...initial.play } as Record<string, unknown>, version: initial.version };
  const log: { method: "PATCH" | "GET"; body?: PrefsPatchInput }[] = [];
  const doc = (): PrefsData => ({
    prefs: { v: 1, ...prefsSectionDefaults(), play: { ...state.play } as PlayPrefs },
    version: state.version,
    updatedAt: new Date(Date.UTC(2026, 10, 18, 9, 0, state.version)).toISOString(),
  });
  return {
    log,
    state,
    async patch(body: PrefsPatchInput): Promise<PrefsData> {
      log.push({ method: "PATCH", body });
      for (const [leaf, value] of Object.entries(body.patch.play ?? {})) {
        if (value === null) delete state.play[leaf];
        else if (value !== undefined) state.play[leaf] = value;
      }
      state.version += 1;
      return doc();
    },
    async get(): Promise<PrefsData> {
      log.push({ method: "GET" });
      return doc();
    },
  };
}

const flushMicrotasks = () => new Promise((r) => setImmediate(r));
/** BroadcastChannel delivery is asynchronous (a macrotask in Node). */
const settle = async () => {
  for (let i = 0; i < 5; i++) await flushMicrotasks();
};

const open: { dispose(): void }[] = [];
afterEach(() => {
  for (const s of open.splice(0)) s.dispose();
});

function tab(store: PrefsStore, server: ReturnType<typeof memoryServer>, channelName: string | null, timers: Timers): PrefsSync {
  const sync = createPrefsSync(store, {
    send: (b) => server.patch(b),
    fetch: () => server.get(),
    channel: channelName ? () => new BroadcastChannel(channelName) as unknown as PrefsChannel : undefined,
    timers,
    storage: null,
  });
  open.push(sync);
  return sync;
}

describe("prefs sync", () => {
  it("debounce: three changes inside 500 ms are ONE PATCH with every pending leaf, sent 500 ms after the last change", async () => {
    const timers = manualTimers();
    const server = memoryServer({ play: { tc: "5+3" }, version: 2 });
    const store = createPrefsStore("cmember", { play: { tc: "5+3" }, version: 2, updatedAt: null });
    const sync = tab(store, server, null, timers);
    setPlayPref(store, "botStrength", 800, null);
    timers.advance(200);
    setPlayPref(store, "botStrength", 1200, null);
    timers.advance(200);
    setPlayPref(store, "colorBot", "black", null);
    timers.advance(PREFS_PATCH_DEBOUNCE_MS - 1);
    assert.equal(server.log.length, 0, "not before 500 ms after the last change");
    timers.advance(1);
    await settle();
    assert.equal(server.log.length, 1);
    assert.deepEqual(server.log[0]!.body, { patch: { play: { botStrength: 1200, colorBot: "black" } }, baseVersion: 2 });
    assert.equal(store.getState().version, 3);
    assert.deepEqual(store.getState().pending, {});
    assert.deepEqual(store.getState().play, { tc: "5+3", botStrength: 1200, colorBot: "black" });
    assert.equal(sync.stats.patches, 1);
  });

  it("flushNow (pagehide) sends at once; a failure keeps the local value, the leaf stays pending and goes with the next change", async () => {
    const timers = manualTimers();
    const server = memoryServer({ play: {}, version: 0 });
    let fail = true;
    const store = createPrefsStore("cmember", { play: {}, version: 0, updatedAt: null });
    const sync = createPrefsSync(store, {
      send: async (b) => {
        if (fail) throw new Error("offline");
        return server.patch(b);
      },
      fetch: () => server.get(),
      timers,
      storage: null,
    });
    open.push(sync);
    setPlayPref(store, "botStrength", 1600, null);
    await sync.flushNow();
    assert.equal(timers.pending(), 0, "the debounce was cancelled");
    assert.equal(store.getState().play.botStrength, 1600, "the local value stays");
    assert.deepEqual(store.getState().pending, { botStrength: 1600 });
    fail = false;
    setPlayPref(store, "tc", "3+2", null);
    timers.advance(PREFS_PATCH_DEBOUNCE_MS);
    await settle();
    assert.deepEqual(server.log.at(-1)!.body!.patch.play, { botStrength: 1600, tc: "3+2" });
    assert.deepEqual(store.getState().pending, {});
    assert.equal(store.getState().version, 1);
  });

  it("sibling tab (same device): sees the change at once, takes the saved version, and does NOT refetch on prefs:updated", async () => {
    const name = `rc-prefs-test-${randomUUID()}`;
    const timers = manualTimers();
    const server = memoryServer({ play: { botStrength: 1200 }, version: 7 });
    const seed = { play: { botStrength: 1200 as const }, version: 7, updatedAt: null };
    const a = createPrefsStore("cmember", seed);
    const b = createPrefsStore("cmember", seed);
    tab(a, server, name, timers);
    const syncB = tab(b, server, name, timers);

    setPlayPref(a, "botStrength", 1600, null);
    await settle();
    assert.equal(b.getState().play.botStrength, 1600, "the sibling shows the change before the PATCH");
    assert.equal(b.getState().version, 7);

    timers.advance(PREFS_PATCH_DEBOUNCE_MS);
    await settle();
    assert.equal(a.getState().version, 8);
    assert.equal(b.getState().version, 8, "the saved answer reached the sibling");
    assert.deepEqual(b.getState().pending, {}, "nothing for the sibling to send");

    const refetched = await syncB.onRemoteVersion(8);
    assert.equal(refetched, false);
    assert.equal(syncB.stats.refetches, 0);
    assert.equal(server.log.filter((l) => l.method === "GET").length, 0, "no GET from either tab");
    assert.equal(server.log.filter((l) => l.method === "PATCH").length, 1, "one PATCH: only the tab that changed it sends");
  });

  it("regression: prefs-event-before-sibling-saved (FIX-1): the event lands before the sibling's saved message → no GET", async () => {
    const name = `rc-prefs-test-${randomUUID()}`;
    const timers = manualTimers();
    const server = memoryServer({ play: { botStrength: 1200 }, version: 7 });
    const seed = { play: { botStrength: 1200 as const }, version: 7, updatedAt: null };
    const a = createPrefsStore("cmember", seed);
    const b = createPrefsStore("cmember", seed);
    tab(a, server, name, timers);
    const syncB = tab(b, server, name, timers);
    setPlayPref(a, "botStrength", 1600, null);
    await settle();
    // The server's prefs:updated {8} reaches B first; A's PATCH answer and its "saved" message come after.
    timers.advance(PREFS_PATCH_DEBOUNCE_MS);
    const decided = syncB.onRemoteVersion(8);
    assert.equal(b.getState().version, 7, "the event came first");
    await settle();
    assert.equal(b.getState().version, 8, "the saved answer reached the sibling");
    timers.advance(SIBLING_SAVED_GRACE_MS);
    assert.equal(await decided, false);
    assert.equal(server.log.filter((l) => l.method === "GET").length, 0, "no GET");
  });

  it("another device (no channel): prefs:updated with a higher version refetches once and shows the change; equal or lower does not", async () => {
    const timers = manualTimers();
    const server = memoryServer({ play: { tc: "5+3" }, version: 3 });
    const phone = createPrefsStore("cmember", { play: { tc: "5+3" }, version: 3, updatedAt: null });
    const laptop = createPrefsStore("cmember", { play: { tc: "5+3" }, version: 3, updatedAt: null });
    const syncPhone = tab(phone, server, null, timers);
    tab(laptop, server, null, timers);
    setPlayPref(laptop, "tc", "15+10", null);
    timers.advance(PREFS_PATCH_DEBOUNCE_MS);
    await settle();
    assert.equal(server.state.version, 4);
    assert.equal(await syncPhone.onRemoteVersion(3), false);
    assert.equal(await syncPhone.onRemoteVersion(4), true);
    assert.equal(phone.getState().play.tc, "15+10");
    assert.equal(phone.getState().version, 4);
    assert.equal(await syncPhone.onRemoteVersion(4), false, "already there");
    assert.equal(syncPhone.stats.refetches, 1);
  });

  it("the PATCHing tab never refetches its own echo, even when the event arrives before the PATCH answer", async () => {
    const timers = manualTimers();
    const server = memoryServer({ play: {}, version: 1 });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const store = createPrefsStore("cmember", { play: {}, version: 1, updatedAt: null });
    const sync = createPrefsSync(store, {
      send: async (b) => {
        await gate;
        return server.patch(b);
      },
      fetch: () => server.get(),
      timers,
      storage: null,
    });
    open.push(sync);
    setPlayPref(store, "lastTab", "friend", null);
    const flushing = sync.flushNow();
    await flushMicrotasks();
    assert.equal(await sync.onRemoteVersion(2), false, "deferred while the PATCH is in flight");
    release();
    await flushing;
    assert.equal(store.getState().version, 2);
    assert.equal(sync.stats.refetches, 0);
    assert.equal(server.log.filter((l) => l.method === "GET").length, 0);
  });

  it("a resync refetches once; messages from this tab, another member or of a bad shape are ignored", async () => {
    const timers = manualTimers();
    const server = memoryServer({ play: { botStrength: 2000 }, version: 5 });
    const store = createPrefsStore("cmember", { play: {}, version: 0, updatedAt: null });
    const sync = tab(store, server, null, timers);
    await sync.onResync();
    assert.equal(store.getState().play.botStrength, 2000);
    assert.equal(parsePrefsMessage({ t: "change", from: "me", u: "cmember", patch: {} }, "me", "cmember"), null);
    assert.equal(parsePrefsMessage({ t: "change", from: "x", u: "cother", patch: {} }, "me", "cmember"), null);
    assert.equal(parsePrefsMessage({ t: "saved", from: "x", u: "cmember", play: {}, version: -1, updatedAt: null }, "me", "cmember"), null);
    assert.equal(parsePrefsMessage("nope", "me", "cmember"), null);
    assert.ok(parsePrefsMessage({ t: "saved", from: "x", u: "cmember", play: {}, version: 3, updatedAt: null }, "me", "cmember"));
    assert.deepEqual(changedLeaves({ tc: "5+3" }, { tc: "5+3", botStrength: 400 }), { botStrength: 400 });
    assert.equal(changedLeaves({ tc: "5+3" }, {}), null, "an acknowledgement is not a change");
  });

  it("pending leaves restored at start are sent after the debounce", async () => {
    const timers = manualTimers();
    const server = memoryServer({ play: {}, version: 0 });
    const store = createPrefsStore("cmember", { play: {}, version: 0, updatedAt: null });
    store.setState({ pending: { botStrength: 400 }, play: { botStrength: 400 } });
    tab(store, server, null, timers);
    timers.advance(PREFS_PATCH_DEBOUNCE_MS);
    await settle();
    assert.deepEqual(server.log[0]!.body!.patch.play, { botStrength: 400 });
  });
});

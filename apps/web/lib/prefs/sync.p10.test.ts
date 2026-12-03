// The sync engine with Phase 10's sections (phase-10 plan §5.2 "Change a control", §5.3, §4.5 save pill, §12.1):
// section leaves ride the same debounced PATCH (no `play` key when none changed); the save status goes saving →
// saved with the leaf keys; failures retry at the given delays and end in `failed`; Retry resends; sibling tabs get
// section changes and saved documents over BroadcastChannel and make no request.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { afterEach, describe, it } from "node:test";
import type { PrefsData, PrefsPatchInput } from "@repo/contracts/http/preferences";
import { PREFS_PATCH_DEBOUNCE_MS } from "@repo/contracts/http/play-paths";
import { prefsSectionDefaults } from "@repo/contracts/http/preferences.plain";
import { mergePrefs } from "./merge";
import { createPrefsStore, setSectionPref } from "./store";
import { createPrefsSync, type PrefsChannel, type PrefsSync, type PrefsSyncStatus, type Timers } from "./sync";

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
    clear(h) {
      due.delete(h as number);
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

function memoryServer() {
  let doc: Record<string, unknown> = { v: 1, ...prefsSectionDefaults(), play: {} };
  let version = 0;
  const log: { method: string; body?: PrefsPatchInput }[] = [];
  const data = (): PrefsData => ({ prefs: JSON.parse(JSON.stringify(doc)), version, updatedAt: null });
  return {
    log,
    async patch(body: PrefsPatchInput) {
      log.push({ method: "PATCH", body });
      doc = mergePrefs(doc, body.patch);
      version += 1;
      return data();
    },
    async get() {
      log.push({ method: "GET" });
      return data();
    },
  };
}

const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
};
const open: PrefsSync[] = [];
afterEach(() => {
  for (const s of open.splice(0)) s.dispose();
});

describe("prefs sync: Phase 10 sections", () => {
  it("three section changes in the debounce → ONE PATCH with only those leaves; status saving → saved with keys", async () => {
    const timers = manualTimers();
    const server = memoryServer();
    const statuses: PrefsSyncStatus[] = [];
    const saved: string[][] = [];
    const store = createPrefsStore("cabc", { play: {}, version: 0, updatedAt: null });
    open.push(createPrefsSync(store, { send: (b) => server.patch(b), fetch: () => server.get(), timers, storage: null, onStatus: (s) => statuses.push(s), onSaved: (k) => saved.push(k), now: () => 42 }));
    setSectionPref(store, "board.theme", "walnut", null);
    setSectionPref(store, "board.coords", "off", null);
    setSectionPref(store, "sound.volume", 0, null);
    timers.advance(PREFS_PATCH_DEBOUNCE_MS);
    await settle();
    assert.equal(server.log.length, 1);
    assert.deepEqual(server.log[0]!.body!.patch, { board: { theme: "walnut", coords: "off" }, sound: { volume: 0 } });
    assert.equal("play" in server.log[0]!.body!.patch, false);
    assert.deepEqual(statuses.map((s) => s.state), ["saving", "saved"]);
    assert.deepEqual(saved, [["board.theme", "board.coords", "sound.volume"]]);
    assert.deepEqual(store.getState().sectionsPending, {});
    assert.equal(store.getState().version, 1);
  });

  it("failures retry at 1 s, 3 s, 9 s and then report failed; Retry sends the kept leaves", async () => {
    const timers = manualTimers();
    const server = memoryServer();
    let fail = true;
    const statuses: string[] = [];
    const store = createPrefsStore("cabc", { play: {}, version: 0, updatedAt: null });
    const sync = createPrefsSync(store, {
      send: async (b) => {
        if (fail) throw new Error("offline");
        return server.patch(b);
      },
      fetch: () => server.get(),
      timers,
      storage: null,
      retryMs: [1_000, 3_000, 9_000],
      onStatus: (s) => statuses.push(s.state),
    });
    open.push(sync);
    setSectionPref(store, "board.theme", "sage", null);
    timers.advance(PREFS_PATCH_DEBOUNCE_MS);
    await settle();
    for (const ms of [1_000, 3_000, 9_000]) {
      timers.advance(ms);
      await settle();
    }
    assert.deepEqual(statuses, ["saving", "retrying", "saving", "retrying", "saving", "retrying", "saving", "failed"]);
    assert.equal(timers.pending(), 0, "no retry after the last one");
    assert.equal(store.getState().prefs.board.theme, "sage", "the local value stays");
    fail = false;
    await sync.retry();
    assert.equal(statuses.at(-1), "saved");
    assert.deepEqual(server.log.at(-1)!.body!.patch, { board: { theme: "sage" } });
  });

  it("sibling tab: the section change shows before the PATCH, then the saved document, with no request from it", async () => {
    const name = `rc-prefs-p10-${randomUUID()}`;
    const timers = manualTimers();
    const server = memoryServer();
    const a = createPrefsStore("cabc", { play: {}, version: 0, updatedAt: null });
    const b = createPrefsStore("cabc", { play: {}, version: 0, updatedAt: null });
    const channel = () => new BroadcastChannel(name) as unknown as PrefsChannel;
    open.push(createPrefsSync(a, { send: (x) => server.patch(x), fetch: () => server.get(), channel, timers, storage: null }));
    const syncB = createPrefsSync(b, { send: (x) => server.patch(x), fetch: () => server.get(), channel, timers, storage: null });
    open.push(syncB);
    setSectionPref(a, "board.theme", "walnut", null);
    await settle();
    assert.equal(b.getState().prefs.board.theme, "walnut");
    timers.advance(PREFS_PATCH_DEBOUNCE_MS);
    await settle();
    assert.equal(b.getState().version, 1);
    assert.equal(await syncB.onRemoteVersion(1), false);
    assert.deepEqual(
      server.log.map((l) => l.method),
      ["PATCH"],
    );
  });
});

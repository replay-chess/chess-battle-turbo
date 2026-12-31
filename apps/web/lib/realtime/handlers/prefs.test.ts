// `prefs:updated` and resync → the prefs sync (phase-09 plan §5.4 prefs row; api-perf AP-24): the frame's version goes
// to the sync (which decides whether to refetch), malformed frames are ignored, `useq` is noted, the "user" hold is
// taken while subscribed and released on stop, and only a hello with a gap asks for a refetch.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { attachAppPrefsEvents, detachAppPrefsEvents, PREFS_EVENT, prefsUpdatedVersion, subscribePrefsEvents, type PrefsEventTarget } from "./prefs";

function fakeRealtime() {
  const handlers = new Map<string, (frame: unknown) => void>();
  let hello: ((h: unknown, resync: boolean) => void) | null = null;
  const holds: string[] = [];
  const useqs: number[] = [];
  return {
    holds,
    useqs,
    fire: (name: string, frame: unknown) => handlers.get(name)?.(frame),
    hello: (resync: boolean) => hello?.({}, resync),
    acquire(reason: string) {
      holds.push(reason);
      return () => {
        holds.splice(holds.indexOf(reason), 1);
      };
    },
    on<P>(name: string, fn: (payload: P) => void) {
      handlers.set(name, fn as (frame: unknown) => void);
      return () => handlers.delete(name);
    },
    noteUseq(u: number) {
      useqs.push(u);
    },
    onHello(fn: (h: unknown, resync: boolean) => void) {
      hello = fn;
      return () => {
        hello = null;
      };
    },
    has: (name: string) => handlers.has(name),
  };
}

describe("prefs realtime handler", () => {
  it("prefsUpdatedVersion reads {v:1, version}; anything else is null", () => {
    assert.equal(prefsUpdatedVersion({ v: 1, version: 12, useq: 3 }), 12);
    assert.equal(prefsUpdatedVersion({ v: 1, version: 0 }), 0);
    for (const bad of [null, "x", { v: 2, version: 3 }, { v: 1, version: -1 }, { v: 1, version: 1.5 }, { v: 1 }]) {
      assert.equal(prefsUpdatedVersion(bad), null, JSON.stringify(bad));
    }
  });

  it("subscribes with the user hold, forwards versions, notes useq, refetches on a resync only, and releases on stop", async () => {
    const rt = fakeRealtime();
    const calls: (number | "resync")[] = [];
    const target: PrefsEventTarget = {
      onRemoteVersion: async (v) => {
        calls.push(v);
        return false;
      },
      onResync: async () => {
        calls.push("resync");
      },
    };
    const stop = subscribePrefsEvents(rt as unknown as Parameters<typeof subscribePrefsEvents>[0], target);
    assert.deepEqual(rt.holds, ["user"]);
    rt.fire(PREFS_EVENT, { v: 1, version: 5, useq: 41 });
    rt.fire(PREFS_EVENT, { v: 1, version: "6" });
    rt.fire(PREFS_EVENT, null);
    rt.hello(false);
    rt.hello(true);
    assert.deepEqual(calls, [5, "resync"]);
    assert.deepEqual(rt.useqs, [41]);
    stop();
    assert.deepEqual(rt.holds, []);
    assert.equal(rt.has(PREFS_EVENT), false);
  });

  // verify-1 C3: the app-wide sync (<PrefsRoot>) must never open the socket by itself: a bot game boots
  // <RealtimeBoot> and opens no connection by contract (P2's bot-game.spec "no socket connection").
  it("the app-wide attach listens without a hold (passive), once per connection, and detaches", async () => {
    const rt = fakeRealtime();
    const versions: number[] = [];
    const target: PrefsEventTarget = {
      onRemoteVersion: async (v) => {
        versions.push(v);
        return false;
      },
      onResync: async () => {},
    };
    const conn = rt as unknown as Parameters<typeof attachAppPrefsEvents>[1];
    assert.equal(attachAppPrefsEvents(target, conn), true);
    assert.equal(attachAppPrefsEvents(target, conn), true);
    assert.deepEqual(rt.holds, [], "no hold: the socket stays as other holds leave it");
    rt.fire(PREFS_EVENT, { v: 1, version: 9 });
    assert.deepEqual(versions, [9]);
    detachAppPrefsEvents(conn);
    assert.equal(rt.has(PREFS_EVENT), false);
    assert.equal(attachAppPrefsEvents(null, conn), false);
  });

  it("an explicit { hold: false } subscription takes no hold; the default takes the user hold", () => {
    const rt = fakeRealtime();
    const target: PrefsEventTarget = { onRemoteVersion: async () => false, onResync: async () => {} };
    const conn = rt as unknown as Parameters<typeof subscribePrefsEvents>[0];
    const passive = subscribePrefsEvents(conn, target, { hold: false });
    assert.deepEqual(rt.holds, []);
    passive();
    const active = subscribePrefsEvents(conn, target);
    assert.deepEqual(rt.holds, ["user"]);
    active();
  });
});

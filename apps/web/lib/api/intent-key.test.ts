// lib/api/intent-key.ts (fix-r5 F1, staging 2026-12-16 N1): an Idempotency-Key names one press. It is reused only
// while that press's request is running (a double press, a reload during the request), and forgotten on any terminal
// answer, so the same settings pressed again after a finished creation always send a NEW key.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { INTENT_IN_FLIGHT_MS, beginIntent, endIntent, newIntentKey, withIntent } from "./intent-key";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function memoryStore() {
  const m = new Map<string, string>();
  return {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, v),
    removeItem: (k: string) => void m.delete(k),
    m,
  };
}

const throwing = {
  getItem: () => {
    throw new Error("blocked");
  },
  setItem: () => {
    throw new Error("blocked");
  },
  removeItem: () => {
    throw new Error("blocked");
  },
};

describe("one Idempotency-Key per intent", () => {
  it("a press after a completed creation with the SAME settings gets a new key (the N1 replay)", async () => {
    const store = memoryStore();
    const seen: string[] = [];
    await withIntent("rc:idem:bot:abc", async (key) => void seen.push(key), { store, now: 1_000 });
    await withIntent("rc:idem:bot:abc", async (key) => void seen.push(key), { store, now: 2_000 });
    assert.equal(seen.length, 2);
    assert.match(seen[0]!, UUID);
    assert.notEqual(seen[0], seen[1], "the second press is a new intent");
    assert.equal(store.m.size, 0, "nothing outlives the answer");
  });

  it("an error is a terminal answer too: the retry press sends a new key (never a stored 4xx replay)", async () => {
    const store = memoryStore();
    let first = "";
    await assert.rejects(
      withIntent("s", async (key) => {
        first = key;
        throw new Error("409 already_in_game");
      }, { store }),
    );
    assert.equal(store.m.size, 0);
    await withIntent("s", async (key) => assert.notEqual(key, first), { store });
  });

  it("a second press while the first request runs (or a reload during it) reuses the in-flight key", async () => {
    const store = memoryStore();
    let release!: () => void;
    const keys: string[] = [];
    const running = withIntent("s", (key) => {
      keys.push(key);
      return new Promise<void>((r) => (release = r));
    }, { store, now: 10_000 });
    keys.push(beginIntent("s", 10_500, store));
    assert.equal(keys[0], keys[1]);
    release();
    await running;
    assert.equal(store.m.size, 0);
  });

  it("an in-flight record is never reused past the server's in-flight window (a page that died mid-request)", () => {
    const store = memoryStore();
    const k = beginIntent("s", 0, store);
    assert.equal(beginIntent("s", INTENT_IN_FLIGHT_MS - 1, store), k);
    assert.notEqual(beginIntent("s", INTENT_IN_FLIGHT_MS, store), k);
  });

  it("endIntent leaves a newer press's key alone; old bare-key values are ignored", () => {
    const store = memoryStore();
    const older = beginIntent("s", 0, store);
    store.m.set("s", JSON.stringify({ key: newIntentKey(), at: 1 }));
    endIntent("s", older, store);
    assert.equal(store.m.size, 1);
    // A bare key stored by the pre-fix-r5 client (`rc:idem:challenge:<hash>`) is never reused.
    const bare = newIntentKey();
    store.m.set("old", bare);
    assert.notEqual(beginIntent("old", 5, store), bare);
  });

  it("works without storage, and with storage that throws", async () => {
    assert.match(beginIntent("s", 0, null), UUID);
    assert.match(beginIntent("s", 0, throwing), UUID);
    assert.doesNotThrow(() => endIntent("s", "k", throwing));
    assert.equal(await withIntent("s", async (k) => UUID.test(k), { store: throwing }), true);
  });
});

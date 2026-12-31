// lib/offline/idb.ts (phase-11 plan S19, D12) on a real IndexedDB (fake-indexeddb): per-user keys, the device's
// current member, shape checks on read (missing or foreign data → null, so the row is hidden), sign-out clearing
// (snapshots.ts clearSessionSnapshots takes the `u:<ref>:*` keys, clearCurrentUser the rest), and the labels.
import "fake-indexeddb/auto";
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";
import { createStore, set } from "idb-keyval";
import {
  clearCurrentUser,
  dayLabel,
  initialsOf,
  readCurrentUser,
  readOfflineSummary,
  readSnapshot,
  savedLabel,
  userKey,
  writeCurrentUser,
  writeSnapshot,
} from "./idb";
import { clearAllSnapshots, clearSessionSnapshots, OFFLINE_DB, OFFLINE_STORE } from "./snapshots";

const FEN = "r2r2k1/p1q2pp1/2p2n1p/5b2/8/1PNNP1bP/P1P1B1P1/R2Q1RK1 w - - 1 19";

beforeEach(async () => {
  await clearAllSnapshots();
  await clearCurrentUser();
});

describe("snapshots", () => {
  it("writes and reads per user; another user's keys are separate", async () => {
    await writeCurrentUser("userA");
    await writeSnapshot("userA", "shell", { v: 1, savedAt: 1, initials: "KO", name: "knightowl_88" });
    await writeSnapshot("userA", "bank:due", { v: 1, savedAt: 2, due: 6, thumbs: [{ fen: FEN, orient: "w", label: "Loose piece, move 19" }] });
    await writeSnapshot("userA", "review:last", { v: 1, savedAt: 3, gameRef: "g_123", title: "Two Knights vs tal_fan_77", playedAt: "2026-11-19T08:00:00.000Z" });
    await writeSnapshot("userB", "bank:due", { v: 1, savedAt: 4, due: 1, thumbs: [] });
    const s = await readOfflineSummary();
    assert.equal(s.ref, "userA");
    assert.equal(s.shell?.initials, "KO");
    assert.equal(s.bank?.due, 6);
    assert.equal(s.review?.title, "Two Knights vs tal_fan_77");
    assert.equal(s.engine, null, "missing → null (the row is hidden)");
    assert.equal((await readSnapshot("userB", "bank:due"))?.due, 1);
  });

  it("no current member → nothing, whatever is stored", async () => {
    await writeSnapshot("userA", "bank:due", { v: 1, savedAt: 2, due: 6, thumbs: [] });
    assert.deepEqual(await readOfflineSummary(), { ref: null, shell: null, bank: null, review: null, engine: null });
  });

  it("refuses bad shapes on write and on read", async () => {
    // A wrong value is refused at runtime.
    await writeSnapshot("userA", "bank:due", { v: 1, savedAt: 2, due: -1, thumbs: [] });
    assert.equal(await readSnapshot("userA", "bank:due"), null);
    await set(userKey("userA", "review:last"), { v: 1, savedAt: 1, gameRef: "../x", title: "t", playedAt: "x" }, createStore(OFFLINE_DB, OFFLINE_STORE));
    assert.equal(await readSnapshot("userA", "review:last"), null);
    await writeSnapshot("bad ref!", "engine:ready", { v: 1, savedAt: 1 });
    assert.equal(await readSnapshot("bad ref!", "engine:ready"), null);
  });

  it("sign-out: the member's keys and the device's current member go", async () => {
    await writeCurrentUser("userA");
    await writeSnapshot("userA", "engine:ready", { v: 1, savedAt: 1 });
    await writeSnapshot("userB", "engine:ready", { v: 1, savedAt: 1 });
    await clearSessionSnapshots("userA");
    await clearCurrentUser();
    assert.equal(await readCurrentUser(), null);
    assert.equal(await readSnapshot("userA", "engine:ready"), null);
    assert.notEqual(await readSnapshot("userB", "engine:ready"), null);
  });
});

describe("labels", () => {
  const at = (y: number, m: number, d: number, h: number) => new Date(y, m, d, h).getTime();
  it("saved …", () => {
    const now = at(2026, 10, 19, 20);
    assert.equal(savedLabel(at(2026, 10, 19, 8), now), "saved this morning");
    assert.equal(savedLabel(at(2026, 10, 19, 14), now), "saved this afternoon");
    assert.equal(savedLabel(at(2026, 10, 19, 19), now), "saved this evening");
    assert.equal(savedLabel(at(2026, 10, 18, 9), now), "saved yesterday");
    assert.equal(savedLabel(at(2026, 10, 12, 9), now), "saved Nov 12");
  });
  it("day", () => {
    const now = at(2026, 10, 19, 20);
    assert.equal(dayLabel(new Date(at(2026, 10, 19, 7)).toISOString(), now), "Today");
    assert.equal(dayLabel(new Date(at(2026, 10, 18, 7)).toISOString(), now), "Yesterday");
    assert.equal(dayLabel(new Date(at(2026, 9, 27, 7)).toISOString(), now), "Oct 27");
    assert.equal(dayLabel("nope", now), "");
  });
  it("initials", () => {
    assert.equal(initialsOf("knightowl_88"), "KN");
    assert.equal(initialsOf("Magnus Carlsen"), "MC");
    assert.equal(initialsOf("  "), "?");
  });
});

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PreferencesV1, PreferencesV1Patch } from "@repo/contracts/http/preferences";
import { adoptServerDoc, diffPrefs, fitsPrefsCap, leafPaths, markDirty, mergePrefs, PREFS_MAX_BYTES, prefsByteSize } from "./merge";

const parse = (doc: unknown) => PreferencesV1.parse(doc);

describe("mergePrefs (§8.10)", () => {
  it("merges per leaf: other leaves and sections stay", () => {
    const stored = {
      board: { theme: "walnut", coords: "outside" },
      sound: { volume: 40 },
    };
    const merged = mergePrefs(stored, { board: { coords: "inside" } });
    assert.deepEqual(merged, {
      board: { theme: "walnut", coords: "inside" },
      sound: { volume: 40 },
    });
    assert.deepEqual(stored.board, { theme: "walnut", coords: "outside" }, "the stored document is not mutated");
  });

  it("arrays replace instead of merging", () => {
    assert.deepEqual(mergePrefs({ x: { list: [1, 2, 3] } }, { x: { list: [4] } }), { x: { list: [4] } });
  });

  it("null resets the leaf to its default once parsed", () => {
    const stored = {
      play: { tc: "5+0", botStrength: 1600 },
      board: { theme: "walnut" },
    };
    const merged = mergePrefs(stored, { play: { tc: null } });
    assert.deepEqual(merged, {
      play: { botStrength: 1600 },
      board: { theme: "walnut" },
    });
    const prefs = parse(merged);
    assert.equal(prefs.play.tc, parse({}).play.tc);
    assert.equal(prefs.play.botStrength, 1600);
  });

  it("unknown keys are stripped by the schema after the merge", () => {
    const patch = PreferencesV1Patch.parse({
      board: { theme: "sage", sparkle: true },
      nonsense: { a: 1 },
    });
    const prefs = parse(mergePrefs({ board: { theme: "walnut" } }, patch));
    assert.equal(prefs.board.theme, "sage");
    assert.equal("sparkle" in prefs.board, false);
    assert.equal("nonsense" in prefs, false);
  });

  it("v1 defaults fill every missing section", () => {
    const prefs = parse(mergePrefs({}, { sound: { volume: 80 } }));
    for (const section of ["board", "pieces", "sound", "appearance", "notifications", "play"] as const) {
      assert.equal(typeof prefs[section], "object", section);
    }
    assert.equal(prefs.sound.volume, 80);
    assert.equal(prefs.board.theme, "graphite");
    assert.deepEqual(prefs.notifications.channels.challenge, {
      push: true,
      email: false,
    });
    assert.equal(prefs.v, 1);
  });

  it("a non-object stored document or patch is treated as empty", () => {
    assert.deepEqual(mergePrefs(null, { a: 1 }), { a: 1 });
    assert.deepEqual(mergePrefs({ a: 1 }, "x"), { a: 1 });
  });
});

describe("4 KB cap", () => {
  it("a full default document is far below the cap; an oversized one is refused", () => {
    const full = parse({});
    assert.ok(prefsByteSize(full) < 1500, `${prefsByteSize(full)} bytes`);
    assert.equal(fitsPrefsCap(full), true);
    const big = mergePrefs(full, {
      junk: { text: "x".repeat(PREFS_MAX_BYTES) },
    });
    assert.equal(fitsPrefsCap(big), false);
  });

  it("counts UTF-8 bytes, not characters", () => {
    assert.equal(prefsByteSize({ s: "é" }), JSON.stringify({ s: "" }).length + 2);
    assert.equal(fitsPrefsCap({ s: "é".repeat(2040) }), true);
    assert.equal(fitsPrefsCap({ s: "é".repeat(2050) }), false);
  });
});

describe("per-leaf dirtyAt (last write wins per leaf)", () => {
  it("leaf paths of a patch", () => {
    assert.deepEqual(
      leafPaths({
        board: { theme: "sage" },
        notifications: { channels: { challenge: { push: false } } },
      }),
      ["board.theme", "notifications.channels.challenge.push"],
    );
  });

  it("a stale server document never overwrites a leaf changed after the request was sent", () => {
    // t=100: theme → sage sent. t=150: the member flips coords locally. t=200: the PATCH response (merged doc) arrives.
    let dirty = markDirty({}, { board: { theme: "sage" } }, 100);
    const sentAt = 100;
    dirty = markDirty(dirty, { board: { coords: "off" } }, 150);
    const local = { board: { theme: "sage", coords: "off", lastMove: true } };
    const server = {
      board: { theme: "sage", coords: "inside", lastMove: false },
      sound: { volume: 30 },
    };
    const adopted = adoptServerDoc(local, server, dirty, sentAt);
    assert.deepEqual(adopted.doc, {
      board: { theme: "sage", coords: "off", lastMove: false },
      sound: { volume: 30 },
    });
    assert.deepEqual(adopted.dirty, { "board.coords": 150 });
  });

  it("another device's change is adopted when this device has nothing pending on that leaf", () => {
    const local = { board: { theme: "walnut" }, sound: { volume: 60 } };
    const remote = { board: { theme: "contrast" }, sound: { volume: 60 } };
    assert.deepEqual(adoptServerDoc(local, remote, {}, 0).doc, remote);
  });

  it("the same leaf changed on two devices: the later local write stays and is re-sent", () => {
    const dirty = markDirty({}, { sound: { volume: 20 } }, 500);
    const adopted = adoptServerDoc({ sound: { volume: 20 } }, { sound: { volume: 90 } }, dirty, 400);
    assert.equal((adopted.doc.sound as { volume: number }).volume, 20);
    assert.deepEqual(diffPrefs({ sound: { volume: 90 } }, adopted.doc), {
      sound: { volume: 20 },
    });
  });

  it("markDirty keeps the newest stamp", () => {
    const d = markDirty(markDirty({}, { a: { b: 1 } }, 300), { a: { b: 2 } }, 200);
    assert.equal(d["a.b"], 300);
  });

  it("diffPrefs sends only changed leaves; a removed leaf is sent as null", () => {
    assert.deepEqual(diffPrefs({ board: { theme: "a", coords: "x" } }, { board: { theme: "b", coords: "x" } }), { board: { theme: "b" } });
    assert.deepEqual(diffPrefs({ play: { tc: "5+0" } }, { play: {} }), {
      play: { tc: null },
    });
  });
});

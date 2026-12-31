import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildGameMeta, emptyGameMeta, parseGameMeta } from "./game-meta";

describe("GameMetaV1", () => {
  it("fills the defaults", () => {
    const meta = buildGameMeta({ v: 1, header: "C41 · Philidor", prefixSan: ["e4", "e5"], prefixStartMoveNo: 1, position: null });
    assert.deepEqual(meta.assists, { hints: 0, undos: 0 });
    assert.deepEqual(meta.drawOffers, { w: 0, b: 0 });
    assert.deepEqual(meta.premoves, { w: 0, b: 0 });
    assert.equal(meta.rev, 0);
    assert.equal(meta.abortedBy, null);
    assert.deepEqual(emptyGameMeta().prefixSan, []);
  });

  it("rejects an over-long header or prefix on write", () => {
    assert.throws(() => buildGameMeta({ v: 1, header: "x".repeat(81), prefixSan: [], prefixStartMoveNo: 1, position: null }));
    assert.throws(() =>
      buildGameMeta({ v: 1, header: "", prefixSan: Array.from({ length: 121 }, () => "e4"), prefixStartMoveNo: 1, position: null }),
    );
  });

  it("parseGameMeta is tolerant: legacy and malformed values read as null", () => {
    assert.equal(parseGameMeta(null), null);
    assert.equal(parseGameMeta({ gameMode: "friend" }), null);
    assert.equal(parseGameMeta("x"), null);
    const ok = parseGameMeta({
      v: 1,
      header: "",
      prefixSan: [],
      prefixStartMoveNo: 1,
      position: { name: "Opera Game", event: "Paris", year: 1858, afterLabel: "after 9...b5", legendSide: "w" },
      abortedBy: "stale",
    });
    assert.equal(ok?.position?.year, 1858);
    assert.equal(ok?.abortedBy, "stale");
  });

  it("P9: source and notBefore are optional and additive; abortedBy accepts no_show (plan 6.2, 8.2.6)", () => {
    const legacy = buildGameMeta({ v: 1, header: "", prefixSan: [], prefixStartMoveNo: 1, position: null });
    assert.equal(legacy.source, undefined);
    assert.equal(legacy.notBefore, undefined);
    assert.equal("source" in legacy, false, "a game without the keys is written without them");
    const notBefore = Date.UTC(2026, 10, 18, 9, 0, 3);
    const queue = buildGameMeta({ v: 1, header: "", prefixSan: [], prefixStartMoveNo: 1, position: null, source: "queue", notBefore });
    assert.equal(queue.source, "queue");
    assert.equal(queue.notBefore, notBefore);
    // Round trip through the column (JSON) keeps both.
    assert.deepEqual(parseGameMeta(JSON.parse(JSON.stringify(queue))), queue);
    assert.equal(buildGameMeta({ ...queue, source: "challenge" }).source, "challenge");
    assert.throws(() => buildGameMeta({ ...queue, source: "bot" as never }));
    assert.throws(() => buildGameMeta({ ...queue, notBefore: 1.5 }));
    const noShow = parseGameMeta({ ...queue, abortedBy: "no_show" });
    assert.equal(noShow?.abortedBy, "no_show");
    // An unknown abort reason still reads as null (tolerant reader), never throws.
    assert.equal(parseGameMeta({ ...queue, abortedBy: "vanished" }), null);
  });
});

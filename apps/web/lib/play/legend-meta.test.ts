// metaFromDetail (the game meta from Phase 8's PositionDetail fields; used by the adapter after the P8 swap). The
// values below are what P2's `metaForPosition` writes for the seeded Opera Game and Topalov–Shirov rows
// (legend-source.int.test.ts proves the agreement on the real rows); here the rule's edges, pure.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { metaFromDetail } from "./legend-meta";

const OPERA = {
  white: "Paul Morphy",
  black: "Duke Karl of Brunswick and Count Isouard",
  event: "Paris Opera",
  year: 1858,
  prefixSans: "e4 e5 Nf3 d6 d4 Bg4 dxe5 Bxf3 Qxf3 dxe5 Bc4 Nf6 Qb3 Qe7 Nc3 c6 Bg5 b5",
  startPly: 18,
  heroSide: "w" as const,
};

describe("metaFromDetail", () => {
  it("builds the header, the whole prefix from move 1 and the position card with the after label", () => {
    const meta = metaFromDetail(OPERA);
    assert.equal(meta.header, "Paul Morphy vs Duke Karl of Brunswick and Count Isouard 1858");
    assert.equal(meta.prefixSan.length, 18);
    assert.equal(meta.prefixStartMoveNo, 1);
    assert.deepEqual(meta.position, {
      name: "Paul Morphy vs Duke Karl of Brunswick and Count Isouard",
      event: "Paris Opera",
      year: 1858,
      afterLabel: "after 9…b5",
      legendSide: "w",
    });
  });

  it("a position with no prefix (the score starts at it) has none and no after label", () => {
    const meta = metaFromDetail({ ...OPERA, white: "Veselin Topalov", black: "Alexei Shirov", event: "Linares", year: 1998, prefixSans: "", startPly: 93, heroSide: "b" });
    assert.deepEqual(meta.prefixSan, []);
    assert.equal(meta.prefixStartMoveNo, 1);
    assert.equal(meta.position?.afterLabel, null);
    assert.equal(meta.position?.legendSide, "b");
  });

  it("keeps the last 120 prefix moves and numbers the first kept one", () => {
    const sans = Array.from({ length: 130 }, (_, i) => (i % 2 === 0 ? "Nf3" : "Nf6"));
    const meta = metaFromDetail({ ...OPERA, prefixSans: sans.join(" "), startPly: 130 });
    assert.equal(meta.prefixSan.length, 120);
    assert.equal(meta.prefixStartMoveNo, 6); // ply 10 is White's 6th move
    assert.equal(meta.position?.afterLabel, "after 65…Nf6");
  });

  it("a black last move after a white start: '24.Rxd4' style numbering", () => {
    const meta = metaFromDetail({ ...OPERA, prefixSans: "e4 e5 Nf3", startPly: 3 });
    assert.equal(meta.position?.afterLabel, "after 2.Nf3");
  });

  it("drops a prefix with an over-long move and has no legend header for placeholder players", () => {
    assert.deepEqual(metaFromDetail({ ...OPERA, prefixSans: "e4 e5 Nf3xxxxxxxx" }).prefixSan, []);
    const opening = metaFromDetail({ ...OPERA, white: "Various", black: "Various" });
    assert.equal(opening.header, "");
    assert.equal(opening.position, null);
  });
});

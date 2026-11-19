// components/learn/og/board-svg.ts: the pure board model and SVG markup shared by MiniBoardClient and the OG route.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { boardModel, boardSvgMarkup, pieceHref, placementOf, BOARD_COLORS_PAPER } from "./board-svg";

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
// Kasparov–Topalov, Wijk aan Zee 1999, after 23…Qd6 (the practice set's first position).
const KT = "b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4P/1K1RR3 w - - 1 24";

describe("boardModel", () => {
  it("has 64 cells and 32 pieces at the start, a1 dark in the bottom-left for White", () => {
    const m = boardModel(START);
    assert.equal(m.orientation, "w");
    assert.equal(m.cells.length, 64);
    assert.equal(m.pieces.length, 32);
    const a1 = m.cells.find((c) => c.sq === "a1")!;
    assert.deepEqual([a1.col, a1.row, a1.dark], [0, 7, true]);
    const h8 = m.cells.find((c) => c.sq === "h8")!;
    assert.deepEqual([h8.col, h8.row, h8.dark], [7, 0, true]);
    assert.equal(m.pieces.find((p) => p.sq === "e1")?.piece, "wk");
  });

  it("flips for Black, and defaults the orientation to the side to move", () => {
    const m = boardModel(START, { orientation: "b" });
    const a1 = m.cells.find((c) => c.sq === "a1")!;
    assert.deepEqual([a1.col, a1.row], [7, 0]);
    assert.equal(boardModel("rnbqkbnr/pppppppp/8/8/4P3/8/PPPP1PPP/RNBQKBNR b KQkq e3 0 1").orientation, "b");
  });

  it("reads a placement-only string (OpeningCard.placement) and marks the last move", () => {
    const m = boardModel(placementOf(KT), { orientation: "w", lastMove: ["d4", "f4"] });
    assert.equal(m.pieces.length, 26);
    assert.equal(m.pieces.find((p) => p.sq === "a7")?.piece, "bk");
    assert.deepEqual(m.cells.filter((c) => c.last).map((c) => c.sq).sort(), ["d4", "f4"]);
  });

  it("tolerates malformed input", () => {
    assert.equal(boardModel("").pieces.length, 0);
    assert.equal(boardModel("zz/9x").pieces.length, 0);
  });
});

describe("placementOf / pieceHref", () => {
  it("cuts FEN field 1 and builds piece URLs", () => {
    assert.equal(placementOf(START), "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR");
    assert.equal(pieceHref("bq"), "/chess-icons/bq.png");
    assert.equal(pieceHref("wn", "https://www.playchess.tech/"), "https://www.playchess.tech/chess-icons/wn.png");
  });
});

describe("boardSvgMarkup", () => {
  it("draws 64 squares, the last-move overlay and one image per piece, labelled or hidden", () => {
    const svg = boardSvgMarkup(KT, { lastMove: ["d4", "f4"], label: `Kasparov vs Topalov <1999> & "co"`, size: 120 });
    assert.match(svg, /^<svg xmlns="http:\/\/www.w3.org\/2000\/svg" viewBox="0 0 8 8" width="120" height="120" role="img" aria-label="Kasparov vs Topalov &lt;1999&gt; &amp; &quot;co&quot;"/);
    assert.equal(svg.match(/<rect /g)?.length, 66);
    assert.equal(svg.match(/<image /g)?.length, 26);
    assert.ok(svg.includes(`fill="${BOARD_COLORS_PAPER.dark}"`));
    assert.ok(svg.includes('href="/chess-icons/bk.png"'));
    assert.match(boardSvgMarkup(START), /aria-hidden="true"/);
  });

  it("uses the caller's piece URLs and colours", () => {
    const svg = boardSvgMarkup("8/8/8/8/8/8/8/K6k w - - 0 1", {
      pieceHref: (p) => `data:image/png;base64,${p}`,
      colors: { light: "#fff", dark: "#000", last: "red" },
    });
    assert.ok(svg.includes('href="data:image/png;base64,wk"'));
    assert.ok(svg.includes('fill="#000"') && svg.includes('fill="#fff"'));
  });
});

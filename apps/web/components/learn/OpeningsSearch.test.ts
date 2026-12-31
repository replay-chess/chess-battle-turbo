// OpeningsSearch's pure parts (P8 plan S9, §8.9, §9.4): the query as sent, the count line, the stale-cursor test and
// the sprite board. The sprite board must draw exactly the position it is given: every opening of the repo's ECO
// catalogue (`public/openings/*.tsv`, the rows the seed loads) is replayed with chess.js, drawn as the start board +
// covers + moved pieces, and compared square by square with the position's own placement.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Chess } from "chess.js";
import { pgnSans } from "@repo/chess-training/opening/line";

(globalThis as unknown as { React: typeof React }).React = React;
const { boardDiff, browseKeyOf, countLine, isStaleCursor, searchKeyOf, searchQueryOf, SpriteBoard, OpeningBoardSprite } = await import("./OpeningsSearch");
const { hashKey } = await import("@tanstack/react-query");
const { ApiError } = await import("@/lib/api/errors");
const { boardModel } = await import("./og/board-svg");

const ECO_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../public/openings");
const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR";

/** The 8×8 grid a sprite board shows: the start position, then the covers, then the moved pieces. */
function drawn(placement: string): (string | null)[][] {
  const grid: (string | null)[][] = Array.from({ length: 8 }, () => Array<string | null>(8).fill(null));
  for (const p of boardModel(START, { orientation: "w" }).pieces) grid[p.row]![p.col] = p.piece;
  const { covers, pieces } = boardDiff(placement);
  for (const c of covers) grid[c.row]![c.col] = null;
  for (const p of pieces) grid[p.row]![p.col] = p.piece;
  return grid;
}

function expected(placement: string): (string | null)[][] {
  const grid: (string | null)[][] = Array.from({ length: 8 }, () => Array<string | null>(8).fill(null));
  for (const p of boardModel(placement, { orientation: "w" }).pieces) grid[p.row]![p.col] = p.piece;
  return grid;
}

describe("the sprite board", () => {
  it("draws every catalogue opening's final position exactly", () => {
    let n = 0;
    for (const letter of ["a", "b", "c", "d", "e"]) {
      for (const line of readFileSync(path.join(ECO_DIR, `${letter}.tsv`), "utf8").split("\n").slice(1)) {
        const [, name, pgn] = line.split("\t");
        if (!pgn) continue;
        const chess = new Chess();
        for (const san of pgnSans(pgn)) chess.move(san);
        const placement = chess.fen().split(" ")[0]!;
        assert.deepEqual(drawn(placement), expected(placement), name);
        n++;
      }
    }
    assert.ok(n > 3000, `the whole catalogue (${n} rows)`);
  });

  it("covers a vacated start square with its own colour and draws a capture on an occupied one", () => {
    // 1.e4 d5 2.exd5: e2 and d7 vacated, d5 holds the white pawn.
    const { covers, pieces } = boardDiff("rnbqkbnr/ppp1pppp/8/3P4/8/8/PPPP1PPP/RNBQKBNR");
    assert.deepEqual(
      covers.map((c) => `${c.col},${c.row},${c.dark ? "d" : "l"}`).sort(),
      ["3,1,l", "4,6,l"].sort(),
      "d7 (col 3, row 1) and e2 (col 4, row 6) are light squares",
    );
    assert.deepEqual(pieces, [{ col: 3, row: 3, piece: "wp" }]);
  });

  it("stays small: an Italian Game card board is a few hundred bytes", () => {
    const html = renderToStaticMarkup(React.createElement(SpriteBoard, { placement: "r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R" }));
    assert.ok(html.length < 500, `${html.length} bytes`);
    assert.match(html, /aria-hidden="true"/);
    const sprite = renderToStaticMarkup(React.createElement(OpeningBoardSprite));
    assert.equal((sprite.match(/<image /g) ?? []).length, 12, "one image per piece kind");
  });
});

describe("searchQueryOf", () => {
  it("normalises like the server and needs 2 characters", () => {
    assert.equal(searchQueryOf("  C50 "), "c50");
    assert.equal(searchQueryOf("1. e4 e5 2.Nf3"), "e4 e5 nf3");
    assert.equal(searchQueryOf("Café  Ruy"), "cafe ruy");
    assert.equal(searchQueryOf("e"), null);
    assert.equal(searchQueryOf("   "), null);
  });
});

describe("countLine", () => {
  it("browse totals, search matches and the 48 cap", () => {
    assert.equal(countLine({ searching: false, results: 0, total: 3149 }), "3,149 openings");
    assert.equal(countLine({ searching: true, results: 1, total: 0 }), "1 match");
    // S9 `searching`: before the first answer of a query, no count is claimed (the browse grid stays on screen).
    assert.equal(countLine({ searching: true, pending: true, results: 0, total: 3149 }), "Searching…");
    assert.equal(countLine({ searching: false, pending: true, results: 0, total: 3149 }), "3,149 openings");
    assert.equal(countLine({ searching: true, results: 7, total: 0 }), "7 matches");
    assert.equal(countLine({ searching: true, results: 48, total: 0 }), "Showing the 48 best matches. Refine your search.");
  });
});

describe("isStaleCursor", () => {
  it("is CAT-3's 400 cursor_stale only", () => {
    assert.equal(isStaleCursor(new ApiError({ status: 400, code: "validation_failed", fields: { cursor: "cursor_stale" } })), true);
    assert.equal(isStaleCursor(new ApiError({ status: 400, code: "validation_failed", fields: { q: "too_short" } })), false);
    assert.equal(isStaleCursor(new ApiError({ status: 429, code: "rate_limited" })), false);
    assert.equal(isStaleCursor(new Error("x")), false);
  });
});

describe("query keys (FIX-2, round-2 R2-2: the first search kept the browse pages as its placeholder)", () => {
  it("the search key never hashes like the browse key, with or without a query", () => {
    for (const family of [null, "c"] as const) {
      const browse = hashKey(browseKeyOf(family, "3"));
      assert.notEqual(hashKey(searchKeyOf(null, family, "3")), browse);
      assert.notEqual(hashKey(searchKeyOf("sicilian", family, "3")), browse);
    }
  });
  it("both keep the catalogue prefix, so a purge of the openings reaches them", () => {
    assert.deepEqual(searchKeyOf("sicilian", null, "3").slice(0, 2), ["catalog", "openings"]);
    assert.deepEqual(browseKeyOf(null, "3").slice(0, 2), ["catalog", "openings"]);
    assert.notEqual(hashKey(searchKeyOf("sicilian", null, "3")), hashKey(searchKeyOf("sicilian", "b", "3")));
  });
});

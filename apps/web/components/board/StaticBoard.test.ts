// StaticBoard (phase-11 plan §4.0, §12.1 `StaticBoard.test.ts`): FEN → 64 squares for the boards' positions, the
// orientation flip, the variants and marks, the invalid-FEN fallback, and every FEN in the blog content is legal
// (chess.js `validateFen`, in this test only: the component itself never loads chess.js).
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { validateFen } from "chess.js";
import * as React from "react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { StaticBoard, arrowPolygon, isValidPlacement, staticBadgeHref, type StaticBoardProps } from "./StaticBoard";

// The component is TSX compiled with the classic runtime under tsx (tsconfig `jsx: preserve`).
(globalThis as unknown as { React: typeof React }).React = React;

const WEB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/** The positions the P11 boards draw (V3Landing hero; V3SignIn / V3BlogIndex aside) and the start position. */
const BOARD_FENS = {
  landing: "r2r2k1/p1q2pp1/2p2n1p/5b2/8/1PNNP1bP/P1P1B1P1/R2Q1RK1 w - - 1 19",
  signInBlogAside: "b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4P/1K1RR3 w - - 1 24",
  start: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
};

const html = (props: Partial<StaticBoardProps> & { fen: string }) =>
  renderToStaticMarkup(createElement(StaticBoard, { label: "A board", ...props }));
const count = (s: string, re: RegExp) => (s.match(re) ?? []).length;
const piecesIn = (fen: string) => count(fen.split(" ")[0]!, /[pnbrqkPNBRQK]/g);

describe("StaticBoard renders the boards' positions", () => {
  for (const [name, fen] of Object.entries(BOARD_FENS)) {
    it(`${name}: 64 squares, one image per piece, role=img with the label`, () => {
      assert.equal(validateFen(fen).ok, true, `${name} is a legal FEN`);
      const out = html({ fen, label: `${name} position` });
      assert.equal(count(out, /<rect /g), 64);
      assert.equal(count(out, /<image /g), piecesIn(fen));
      assert.match(out, /role="img"/);
      assert.match(out, new RegExp(`aria-label="${name} position"`));
      assert.match(out, /viewBox="0 0 8 8"/);
      assert.doesNotMatch(out, /\sid="/, "no ids inside (the same board may render twice)");
    });
  }

  it("orientation flips the board (a1 bottom-left for White, top-right for Black)", () => {
    const white = html({ fen: BOARD_FENS.start, orientation: "w" });
    const black = html({ fen: BOARD_FENS.start, orientation: "b" });
    // The white rook on a1: x=0,y=7 from White's side, x=7,y=0 from Black's.
    assert.match(white, /href="\/chess-icons\/wr.png" x="0.04" y="7.04"/);
    assert.match(black, /href="\/chess-icons\/wr.png" x="7.04" y="0.04"/);
  });

  it("defaults to the side to move", () => {
    const blackToMove = BOARD_FENS.start.replace(" w ", " b ");
    assert.equal(html({ fen: blackToMove }), html({ fen: blackToMove, orientation: "b" }));
  });
});

describe("variants and marks", () => {
  it("live uses the board's neutral colours; article and thumb the article colours; thumb is 56 px", () => {
    assert.match(html({ fen: BOARD_FENS.start }), /var\(--board-dark-center\)/);
    const article = html({ fen: BOARD_FENS.start, variant: "article" });
    assert.match(article, /var\(--article-board-dark\)/);
    assert.match(article, /width:100%/);
    const thumb = html({ fen: BOARD_FENS.start, variant: "thumb" });
    assert.match(thumb, /var\(--article-board-light\)/);
    assert.match(thumb, /width:56px;height:56px/);
  });

  it("last move (marks.last or the P4 lastMove prop) shades two squares", () => {
    assert.equal(count(html({ fen: BOARD_FENS.start, marks: { last: ["e2", "e4"] } }), /article-board-last/g), 2);
    assert.equal(count(html({ fen: BOARD_FENS.start, lastMove: ["g1", "f3"] }), /article-board-last/g), 2);
  });

  it("arrows are polygons (no <marker>, no ids); a null arrow draws nothing", () => {
    const out = html({ fen: BOARD_FENS.start, marks: { arrows: [{ from: "e2", to: "e4" }, { from: "g1", to: "f3", color: "red" }, { from: "a1", to: "a1" }] } });
    assert.equal(count(out, /<polygon /g), 2);
    assert.match(out, /data-arrow="g1f3"/);
    assert.match(out, /fill:red/);
    assert.doesNotMatch(out, /<marker/);
    assert.equal(arrowPolygon("e2", "e2", "w"), "");
    assert.equal(arrowPolygon("e2", "e4", "w").split(" ").length, 7);
  });

  it("a badge uses the owner's icon, inside the board on the top row and the right file", () => {
    const out = html({ fen: BOARD_FENS.start, badge: { square: "h8", kind: "brilliant" }, orientation: "w" });
    assert.match(out, /href="\/board_icons\/svg\/brilliant.svg" x="7.66" y="0"/);
    assert.equal(staticBadgeHref("mate", "e8", BOARD_FENS.start), "/board_icons/svg/checkmate_black.svg");
    assert.equal(staticBadgeHref("mate", "e1", BOARD_FENS.start), "/board_icons/svg/checkmate_white.svg");
    assert.equal(staticBadgeHref("interesting", "e1", BOARD_FENS.start), null);
  });
});

describe("invalid FEN", () => {
  it("isValidPlacement accepts the boards' FENs and refuses broken placements", () => {
    for (const fen of Object.values(BOARD_FENS)) assert.equal(isValidPlacement(fen), true, fen);
    for (const bad of ["", "not a fen", "8/8/8/8/8/8/8 w - - 0 1", "9/8/8/8/8/8/8/8 w", "44/8/8/8/8/8/8/8 w", "rnbqkbnrr/8/8/8/8/8/8/8 w", "x7/8/8/8/8/8/8/8 w"]) {
      assert.equal(isValidPlacement(bad), false, JSON.stringify(bad));
    }
  });

  it("renders a text fallback with the same accessible name, never a broken board", () => {
    const out = html({ fen: "8/8/8 w - - 0 1", label: "Kasparov vs Topalov" });
    assert.match(out, /role="img"/);
    assert.match(out, /aria-label="Kasparov vs Topalov"/);
    assert.match(out, /data-invalid-fen=""/);
    assert.match(out, /Board unavailable/);
    assert.doesNotMatch(out, /<svg/);
    assert.doesNotMatch(html({ fen: "", variant: "thumb" }), /Board unavailable/, "a thumbnail stays wordless");
  });
});

describe("content FENs", () => {
  it("every FEN in the blog posts is legal chess (and a valid StaticBoard placement)", () => {
    const dir = path.join(WEB, "content/blog");
    const fens: string[] = [];
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".mdx"))) {
      const text = readFileSync(path.join(dir, f), "utf8");
      for (const m of text.matchAll(/fen(?:=\{?|:\s*)["']([^"']+)["']/gi)) fens.push(m[1]!);
    }
    assert.ok(fens.length >= 5, `found ${fens.length} FENs`);
    for (const fen of fens) {
      assert.equal(validateFen(fen).ok, true, fen);
      assert.equal(isValidPlacement(fen), true, fen);
    }
  });
});

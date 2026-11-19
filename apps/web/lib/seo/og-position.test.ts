// The position social card's input (phase-08 plan §11 "OG image params are length-capped and the FEN is validated").
// Real FENs: the five verified practice positions of the seed fixture (packages/db/prisma/fixtures).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { FIXTURE_POSITIONS } from "../../../../packages/db/prisma/fixtures/design-legend-positions";
import { isValidFen, positionCardInput, positionTitleSize } from "./og-position";

const KT = "b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4P/1K1RR3 w - - 1 24";

describe("isValidFen", () => {
  it("accepts every seeded legend position and the start position", () => {
    assert.ok(FIXTURE_POSITIONS.length >= 5);
    for (const p of FIXTURE_POSITIONS) assert.equal(isValidFen(p.fen), true, p.fen);
    assert.equal(isValidFen("rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1"), true);
    assert.equal(isValidFen(`${KT.split(" ")[0]} b`), true, "placement + side is enough");
  });

  it("rejects malformed boards", () => {
    for (const bad of [
      "",
      "not a fen",
      KT.split(" ")[0]!, // no side to move
      KT.replace(" w ", " x "),
      "b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4P w - - 1 24", // 7 ranks
      "b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4P/1K1RR3/8 w - - 1 24", // 9 ranks
      "b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4P/1K1RR4 w - - 1 24", // 9 squares
      "b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4P/1K1RR2 w - - 1 24", // 7 squares
      "b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4P/1K1RR12 w - - 1 24", // two digits in a row
      "b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4P/1Q1RR3 w - - 1 24", // no white king
      "b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4P/KK1RR3 w - - 1 24", // two white kings
      "P1kr3r/5p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4P/1K1RR3 w - - 1 24", // pawn on the 8th rank
      "b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4P/1K1RR3 w XY - 1 24",
      "b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4P/1K1RR3 w - e4 1 24",
      "b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4P/1K1RR3 w - - x 24",
      "b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4P/1K1RR3 w - - 1 0",
      "b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4P/1K1RR3 w - - 1 24 extra",
      "<svg/>/8/8/8/8/8/8/8 w",
      `${KT} ${"x".repeat(100)}`,
    ]) {
      assert.equal(isValidFen(bad), false, bad);
    }
  });
});

describe("positionCardInput", () => {
  it("the KT card: White to move, oriented for the side to move unless asked", () => {
    const input = positionCardInput({ fen: KT, title: "Kasparov vs Topalov", subtitle: "Wijk aan Zee 1999" });
    assert.deepEqual(input, {
      fen: KT,
      orientation: "w",
      sideToMove: "w",
      title: "Kasparov vs Topalov",
      subtitle: "Wijk aan Zee 1999",
      toMove: "White to move",
    });
    assert.equal(positionCardInput({ fen: KT, orient: "b" })?.orientation, "b");
    assert.equal(positionCardInput({ fen: KT, orient: "sideways" })?.orientation, "w");
    const blackToMove = FIXTURE_POSITIONS.filter((p) => p.fen.split(" ")[1] === "b");
    assert.ok(blackToMove.length > 0, "the fixture has Black-to-move positions (Byrne–Fischer, Topalov–Shirov)");
    for (const p of blackToMove) assert.equal(positionCardInput({ fen: p.fen })?.orientation, "b", p.fen);
  });

  it("caps and collapses the text; an empty title becomes the wordmark", () => {
    const input = positionCardInput({ fen: KT, title: `  ${"a".repeat(300)}  `, subtitle: "x\n\ny".repeat(100) })!;
    assert.equal(input.title.length, 120);
    assert.ok(input.subtitle.length <= 160);
    assert.ok(!/\s{2}|\n/.test(input.subtitle));
    assert.equal(positionCardInput({ fen: KT })?.title, "ReplayChess");
  });

  it("no card for a missing or invalid FEN (the route falls back to the generic card)", () => {
    assert.equal(positionCardInput({}), null);
    assert.equal(positionCardInput({ fen: "8/8/8/8/8/8/8/8 w" }), null);
  });

  it("title size steps down with length", () => {
    assert.equal(positionTitleSize("Opera Game"), 48);
    assert.equal(positionTitleSize("Kasparov vs Topalov, Wijk aan Zee"), 40);
    assert.equal(positionTitleSize("x".repeat(61)), 34);
  });
});

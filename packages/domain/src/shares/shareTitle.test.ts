import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { afterLabel, catalogueHeading, catalogueTitle, fenHeading, fullmoveOf, gameHeading, shareThemes, surname } from "./shareTitle";

describe("shareTitle (phase-09 plan §8.10 Title and subtitle)", () => {
  it("surnames from catalogue names", () => {
    assert.equal(surname("Garry Kasparov"), "Kasparov");
    assert.equal(surname("Morphy, Paul"), "Morphy");
    assert.equal(surname("Duke of Brunswick and Count Isouard"), "Isouard");
    assert.equal(surname("Allies"), "Allies");
  });

  it("practice position: 'Kasparov vs Topalov, 1999' / 'After 23…Qd6' + themes", () => {
    assert.equal(catalogueTitle({ white: "Garry Kasparov", black: "Veselin Topalov", year: 1999 }), "Kasparov vs Topalov, 1999");
    assert.equal(catalogueTitle({ white: "Paul Morphy", black: "Allies", year: null }), "Morphy vs Allies");
    // After 23…Qd6 White is to move on move 24: startPly = 2·23 = 46, the last move is ply 45 (black's).
    assert.equal(afterLabel(46, "e4 d6 d4 Nf6 Qd6"), "After 23…Qd6");
    // After 9.Nxb5 Black is to move: startPly = 17.
    assert.equal(afterLabel(17, "e4 e5 Nf3 Nxb5"), "After 9.Nxb5");
    assert.equal(afterLabel(0, ""), null);
    assert.deepEqual(
      catalogueHeading({
        white: "Garry Kasparov",
        black: "Veselin Topalov",
        year: 1999,
        startPly: 46,
        prefixSans: "e4 d6 Qd6",
        sideToMove: "w",
        themes: ["Sacrifice", "attack", "sacrifice", "king-hunt", "endgame", "extra"],
      }),
      { title: "Kasparov vs Topalov, 1999", subtitle: "After 23…Qd6", themes: ["sacrifice", "attack", "king-hunt", "endgame"] },
    );
  });

  it("a catalogue position with no prefix falls back to the side to move", () => {
    assert.equal(
      catalogueHeading({ white: "A B", black: "C D", year: 1900, startPly: 0, prefixSans: "", sideToMove: "b", themes: [] }).subtitle,
      "Black to move",
    );
  });

  it("the viewer's own game: 'From {name}'s game' / 'Move n · Side to move', never the opponent", () => {
    const fen = "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3";
    assert.equal(fullmoveOf(fen), 3);
    assert.deepEqual(gameHeading("Martin", fen, "w"), { title: "From Martin's game", subtitle: "Move 3 · White to move", themes: [] });
    assert.equal(gameHeading("   ", fen, "b").title, "From a player's game");
    const long = gameHeading("x".repeat(100), fen, "w");
    assert.ok(Array.from(long.title!).length <= 80);
  });

  it("a raw FEN: no title, the side to move", () => {
    assert.deepEqual(fenHeading("w"), { title: null, subtitle: "White to move", themes: [] });
    assert.deepEqual(fenHeading("b"), { title: null, subtitle: "Black to move", themes: [] });
  });

  it("themes: ≤ 4, lower case, ≤ 24 characters, deduplicated", () => {
    assert.deepEqual(shareThemes(["  Attack ", "x".repeat(30)]), ["attack", "x".repeat(24)]);
  });
});

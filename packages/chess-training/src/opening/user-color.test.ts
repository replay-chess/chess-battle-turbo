// opening/user-color.ts: the drilled side is the side of pgn's last ply (phase-08 plan §8.8, S11).
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { colorName, drillProgressLabel, isUserPly, opponentMovesFirst, userColorOf, userMoveCount } from "./user-color";

describe("userColorOf", () => {
  it("odd ply counts are White's, even Black's", () => {
    assert.equal(userColorOf(5), "w", "Italian 1.e4 e5 2.Nf3 Nc6 3.Bc4");
    assert.equal(userColorOf(2), "b", "Sicilian 1.e4 c5");
    assert.equal(userColorOf(3), "w", "Queen's Gambit 1.d4 d5 2.c4");
    assert.equal(userColorOf(1), "w");
  });

  it("refuses an empty or fractional line", () => {
    assert.throws(() => userColorOf(0), RangeError);
    assert.throws(() => userColorOf(2.5), RangeError);
  });
});

describe("plies and counts", () => {
  it("isUserPly: White owns the even indices, Black the odd", () => {
    assert.deepEqual([0, 1, 2, 3].map((i) => isUserPly(i, "w")), [true, false, true, false]);
    assert.deepEqual([0, 1, 2, 3].map((i) => isUserPly(i, "b")), [false, true, false, true]);
  });

  it("Black drills start with White's autoplayed move", () => {
    assert.equal(opponentMovesFirst("b"), true);
    assert.equal(opponentMovesFirst("w"), false);
  });

  it("counts the user's moves of a line", () => {
    assert.equal(userMoveCount(10, "w"), 5, "the Italian drill: 5 White moves");
    assert.equal(userMoveCount(10, "b"), 5);
    assert.equal(userMoveCount(5, "w"), 3);
    assert.equal(userMoveCount(5, "b"), 2);
    assert.equal(userMoveCount(0, "w"), 0);
  });

  it("labels", () => {
    assert.equal(colorName("w"), "White");
    assert.equal(colorName("b"), "Black");
    assert.equal(drillProgressLabel(2, 5, "w"), "2 of 5 White moves");
    assert.equal(drillProgressLabel(0, 1, "b"), "0 of 1 Black move");
  });
});

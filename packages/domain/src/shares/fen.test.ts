import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ShareError } from "./errors";
import { fenAtPly } from "./createPositionShare";
import { checkShareFen } from "./fen";

const START = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";
/** Kasparov–Topalov, Wijk aan Zee 1999, after 23…Qd6 (white to move). */
const KT = "b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4P/1K1RR3 w - - 1 24";

describe("checkShareFen (phase-09 plan §8.10 FEN validation)", () => {
  it("accepts legal positions and normalises them", () => {
    assert.deepEqual(checkShareFen(START), { ok: true, fen: START, sideToMove: "w" });
    assert.deepEqual(checkShareFen(`  ${KT}  `), { ok: true, fen: KT, sideToMove: "w" });
    // Without the clock fields (the contracts' FenLoose): completed with "0 1".
    assert.deepEqual(checkShareFen("b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4P/1K1RR3 w - -"), {
      ok: true,
      fen: "b2r3r/k4p1p/p2q1np1/NppP4/3p1Q2/P4PPB/1PP4P/1K1RR3 w - - 0 1",
      sideToMove: "w",
    });
    assert.equal(checkShareFen("8/8/8/8/8/8/k7/2K5 b - - 0 60").ok, true);
    // Kings side by side: each attacks the other, so the side not to move is in check.
    assert.equal(checkShareFen("8/8/8/8/8/8/k7/K7 b - - 0 60").ok, false);
  });

  it("refuses garbage, missing or extra kings, pawns on the back ranks, > 32 pieces", () => {
    assert.equal(checkShareFen("not a fen").ok, false);
    assert.equal(checkShareFen("").ok, false);
    assert.deepEqual(checkShareFen("8/8/8/8/8/8/8/K7 w - - 0 1"), { ok: false, reason: "fen_rejected" });
    assert.equal(checkShareFen("kk6/8/8/8/8/8/8/K7 w - - 0 1").ok, false);
    assert.equal(checkShareFen("k6P/8/8/8/8/8/8/K7 w - - 0 1").ok, false);
    assert.equal(checkShareFen("k7/8/8/8/8/8/8/K5p1 w - - 0 1").ok, false);
    const crowded = "rnbqkbnr/pppppppp/pppppppp/8/8/PPPPPPPP/PPPPPPPP/RNBQKBNR w - - 0 1";
    assert.equal(checkShareFen(crowded).ok, false);
  });

  it("refuses a position where the side not to move is in check", () => {
    // Black's king on e8 attacked by the white rook on e1, and it is White's move.
    assert.deepEqual(checkShareFen("4k3/8/8/8/8/8/8/K3R3 w - - 0 1"), { ok: false, reason: "opponent_in_check" });
    // The same with Black to move is a legal check.
    assert.equal(checkShareFen("4k3/8/8/8/8/8/8/K3R3 b - - 0 1").ok, true);
  });
});

describe("fenAtPly", () => {
  it("replays UCI moves from the start position", () => {
    assert.equal(fenAtPly(START, "e2e4 e7e5 g1f3", 0), START);
    assert.equal(fenAtPly(START, "e2e4 e7e5 g1f3", 3), "rnbqkbnr/pppp1ppp/8/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R b KQkq - 1 2");
    assert.equal(fenAtPly(START, "e2e4 e7e5 g1f3 b8c6", 4), "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3");
  });

  it("a ply past the end is 400 validation_failed on sourcePly; a broken move list is 422", () => {
    assert.throws(() => fenAtPly(START, "e2e4", 2), (e: unknown) => e instanceof ShareError && e.code === "validation_failed" && !!e.fields?.sourcePly);
    assert.throws(() => fenAtPly(START, "e2e5 e7e5", 1), (e: unknown) => e instanceof ShareError && e.code === "illegal_position");
  });
});

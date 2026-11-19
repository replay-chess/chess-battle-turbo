// Engine-line fallback text (phase-07 plan §8.11, §12.1 `engine-line.test.ts`).
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { encodeMate } from "../codec";
import { ENGINE_LINE_MAX_PLIES, engineLine, engineLineMoves, engineLineText } from "./engine-line";

const G01_36 = "r2r2k1/p1q2pp1/2p2n1p/5b2/8/1PNNP1bP/P1P1B1P1/R2Q1RK1 w - - 1 19";

describe("engineLine", () => {
  it("numbers a line with White to move", () => {
    const l = engineLine(G01_36, ["f1f5", "g3h2", "g1h1"], 270)!;
    assert.deepEqual(l, { fen: G01_36, moveNo: 19, sideToMove: "w", san: ["Rxf5", "Bh2+", "Kh1"], uci: ["f1f5", "g3h2", "g1h1"], evalText: "+2.7" });
    assert.equal(engineLineText(l), "19.Rxf5 Bh2+ 20.Kh1 (+2.7)");
  });
  it("numbers a line with Black to move", () => {
    const fen = "r2r2k1/p1q2pp1/2p2n1p/5b2/8/1PNNP1bP/P1PQB1P1/R4RK1 b - - 2 19";
    const l = engineLine(fen, ["f5h7", "e2f3", "d8e8"], -62)!;
    assert.equal(engineLineMoves(l), "19…Bh7 20.Bf3 Re8");
    assert.equal(engineLineText(l), "19…Bh7 20.Bf3 Re8 (−0.6)");
  });
  it("writes mates and keeps at most three full moves", () => {
    const fen = "6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1";
    const mate = engineLine(fen, ["d1d8"], encodeMate("w", 1))!;
    assert.equal(engineLineText(mate), "1.Rd8# (M1)");
    const long = engineLine(G01_36, ["f1f5", "g3h2", "g1h1", "h2d6", "d1d2", "d8e8", "a1f1", "a8d8"], 290)!;
    assert.equal(long.san.length, ENGINE_LINE_MAX_PLIES);
  });
  it("keeps the legal prefix and refuses an empty line or a bad FEN", () => {
    assert.deepEqual(engineLine(G01_36, ["f1f5", "a1a8"], 290)?.san, ["Rxf5"]);
    assert.equal(engineLine(G01_36, ["a1a8"], 290), null);
    assert.equal(engineLine("not a fen", ["e2e4"], 0), null);
  });
});

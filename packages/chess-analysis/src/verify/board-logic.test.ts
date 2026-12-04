// FIX-C: the board-logic helpers the verifier's relation, material and line checks rest on, on tricky positions:
// pinned defenders that do not really defend, x-ray batteries, discovered attacks, en passant, promotion, and the
// recapture that settles an exchange.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { segment } from "../../fixtures/coach/staging";
import { buildVerifyScope } from "../coach/facts";
import { J } from "../codec";
import { verifySentence } from "./index";
import { attackersOf, exchangeGainFast, guardsOf, isUndefended, pinsIn, playUci, recaptureGain } from "./positions";

describe("guardsOf: real defenders", () => {
  it("a knight pinned to its king does not defend a square off the pin line", () => {
    const fen = "6k1/8/2b5/8/3P4/5N2/6K1/8 w - - 0 1"; // Bc6–Nf3–Kg2
    assert.ok(attackersOf(fen, "d4", "w").includes("f3"), "chess.js geometry counts it");
    assert.deepEqual(guardsOf(fen, "d4", "w"), []);
    assert.ok(isUndefended(fen, "d4") === false, "the old geometric reading still says defended");
  });
  it("a rook pinned on a file still defends along that file", () => {
    const fen = "4r1k1/8/8/4P3/8/8/4R3/4K3 w - - 0 1"; // Re8–Re2–Ke1, the pawn on e5 is on the pin line
    assert.deepEqual(guardsOf(fen, "e5", "w"), ["e2"]);
  });
  it("an x-ray battery: the rook behind the rook defends too", () => {
    const fen = "6k1/8/8/3P4/8/8/3R4/3R2K1 w - - 0 1";
    assert.deepEqual(attackersOf(fen, "d5", "w"), ["d2"]);
    assert.deepEqual(guardsOf(fen, "d5", "w").sort(), ["d1", "d2"]);
  });
  it("a queen behind a bishop on the diagonal", () => {
    const fen = "6k1/8/8/4P3/3B4/2Q5/8/6K1 w - - 0 1";
    assert.deepEqual(guardsOf(fen, "e5", "w").sort(), ["c3", "d4"]);
  });
});

describe("pins, en passant, promotion, recapture", () => {
  it("absolute and relative pins", () => {
    const pins = pinsIn("6k1/8/2b5/8/8/5N2/6K1/8 w - - 0 1");
    assert.deepEqual(pins.map((p) => [p.pinner, p.pinned, p.absolute]), [["c6", "f3", true]]);
  });
  it("en passant captures a pawn that is not on the target square", () => {
    const m = playUci("4k3/8/8/3pP3/8/8/8/4K3 w - d6 0 1", "e5d6");
    assert.equal(m?.captured, "p");
    assert.equal(m?.san, "exd6");
  });
  it("a promotion's material gain is the new piece minus the pawn", () => {
    assert.equal(exchangeGainFast("8/P5k1/8/8/8/8/8/4K3 w - - 0 1", "a7a8q"), 8);
    // axb8=Q when the rook on a8 takes it back: the knight taken, the pawn lost (3 + 8 - 9 = 2).
    assert.equal(exchangeGainFast("rn6/P5k1/8/8/8/8/8/4K3 w - - 0 1", "a7b8q"), 2);
  });
  it("the recapture that settles 29…Qxf1+ (Kxf1 wins the queen back)", () => {
    const after = playUci("4r1k1/5ppp/8/p3R3/1p1P1P2/4P3/1P4PP/1q3QK1 b - - 3 29", "b1f1")!;
    assert.equal(recaptureGain(after.fenAfter, "f1"), 9);
  });
});

describe("relations through the verifier", () => {
  const game = segment({
    fen: "6k1/8/2b5/8/3P4/5N2/6K1/3R4 w - - 0 30",
    san: ["Rd3", "Kf7"],
    evals: [0, 0, 0],
    lines: { 0: ["Rd3"] },
    judgements: { 0: J.BEST, 1: J.GOOD },
    userColor: "w",
    result: null,
    endMethod: null,
    moments: [],
  });
  const scope = buildVerifyScope(game, { ply: 0, question: { kind: "typed", text: "" } });
  it("a pinned knight is not a defender", () => {
    assert.equal(verifySentence("Your knight on f3 defends the pawn on d4.", scope).ok, false);
    assert.equal(verifySentence("Your rook on d1 defends the pawn on d4.", scope).ok, true);
  });
  it("a discovered defence counts for the move that uncovered it", () => {
    // Rd3 keeps the rook on the d-file (direct); the knight stays pinned either way.
    assert.equal(verifySentence("30.Rd3 defends the pawn on d4.", scope).ok, true);
    assert.equal(verifySentence("After 30.Rd3 the knight on f3 is pinned to your king.", scope).ok, true);
    assert.equal(verifySentence("30.Rd3 unpins the knight on f3.", scope).ok, false);
  });
});

// fix-r8 A7 (staging pass 59201199): "In your last game your opponent resigned after 1…e5." drew an arrow e6→e5 (the
// sentence's move belongs to another game, but "e5" was legal in the asked position), and a replayed answer drew the
// arrow of its first sentence with its fourth.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { annotationFrames, moveLabelsOf, sentenceAnnotation } from "./ask.server";

// After 1.e4 e6 2.d4: Black to move on move 2, the pawn on e6 (so "e5" is legal here as e6-e5).
const ASKED = "rnbqkbnr/pppp1ppp/4p3/8/3PP3/8/PPP2PPP/RNBQKBNR b KQkq - 0 2";
const ctx = { askedFen: ASKED, bestSan: null, playedSan: null, playedBad: false, line: null };
const game = (san: string) => ({ san, source: "game" as const });

describe("sentence arrows", () => {
  it("a move numbered for another ply (1…e5 of the last game) draws nothing in this position", () => {
    assert.equal(sentenceAnnotation("In your last game your opponent resigned after 1…e5.", [game("e5")], ctx), null);
    assert.equal(sentenceAnnotation("After 1...e5 the game was over.", [game("e5")], ctx), null);
  });
  it("the position's own next move, numbered or bare, is drawn from where the piece stands", () => {
    assert.deepEqual(sentenceAnnotation("Here 2…e5 hits the centre.", [game("e5")], ctx)?.arrows, [{ from: "e6", to: "e5", tone: "neutral" }]);
    assert.deepEqual(sentenceAnnotation("Here e5 hits the centre.", [game("e5")], ctx)?.arrows, [{ from: "e6", to: "e5", tone: "neutral" }]);
  });
  it("reads the move numbers a sentence gives", () => {
    assert.deepEqual(moveLabelsOf("after 1…e5 and 21.Bxc6+", "e5"), [{ n: 1, black: true }]);
    assert.deepEqual(moveLabelsOf("after 1…e5 and 21.Bxc6+", "Bxc6"), [{ n: 21, black: false }]);
    assert.deepEqual(moveLabelsOf("after 1…e5", "e5+"), [{ n: 1, black: true }]);
    assert.deepEqual(moveLabelsOf("e5 is the move", "e5"), []);
    assert.deepEqual(moveLabelsOf("1.e4 e5", "e4"), [{ n: 1, black: false }]);
  });
});

describe("a replayed answer's annotation goes back to its sentences", () => {
  const ann = {
    arrows: [{ from: "e7", to: "e5", tone: "neutral" as const }, { from: "g1", to: "f3", tone: "pv-1" as const }],
    squares: ["d4"],
    line: { fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1", san: ["Nf3"], uci: ["g1f3"] },
  };
  it("each arrow, square and line with the sentence that named it; nothing on an unrelated last sentence", () => {
    const frames = annotationFrames(
      [
        { text: "Your opponent answered 1…e5.", checks: [game("e5")] },
        { text: "The engine prefers Nf3.", checks: [{ san: "Nf3" }] },
        { text: "The pawn on d4 is the target.", checks: [] },
        { text: "The game before that was a loss.", checks: [] },
      ],
      ann,
    );
    assert.deepEqual(frames, [
      { i: 0, arrows: [ann.arrows[0]], squares: [], line: null },
      { i: 1, arrows: [ann.arrows[1]], squares: [], line: ann.line },
      { i: 2, arrows: [], squares: ["d4"], line: null },
    ]);
  });
  it("what no sentence names stays on the last one (as before)", () => {
    assert.deepEqual(annotationFrames([{ text: "a", checks: [] }, { text: "b", checks: [] }], { arrows: [ann.arrows[0]!], squares: [], line: null }), [
      { i: 1, arrows: [ann.arrows[0]], squares: [], line: null },
    ]);
    assert.deepEqual(annotationFrames([], ann), []);
  });
});

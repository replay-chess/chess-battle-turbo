// fix-r8 A7 (staging pass 59201199): "In your last game your opponent resigned after 1…e5." drew an arrow e6→e5 (the
// sentence's move belongs to another game, but "e5" was legal in the asked position), and a replayed answer drew the
// arrow of its first sentence with its fourth.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { annotationFrames, moveLabelsOf, sentenceAnnotation } from "./ask.server";
import { drawableAnnotation, drawableFromBoard } from "./drawable";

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

// Orchestrator's dev check (59201199): 11…d5 drawn d4→d5, 27…Bg5 e3→g5, 26…f4 f2→f4, 62.Kf5 from the king's square
// before the line. On a static board only the first move of a line, played from the board's position, is drawn.
describe("lines of three and more plies, both colours", () => {
  const arrowsOf = (fen: string, text: string, sans: string[]) =>
    sentenceAnnotation(text, sans.map(game), { ...ctx, askedFen: fen })?.arrows.map((a) => `${a.from}${a.to}`) ?? [];
  it("Black to move: only the line's first move; Nf6, legal here but played later in the line, is not drawn", () => {
    assert.deepEqual(arrowsOf(ASKED, "The line goes 2…d5 3.Nc3 Nf6 4.Bg5.", ["d5", "Nc3", "Nf6", "Bg5"]), ["d7d5"]);
    assert.deepEqual(arrowsOf(ASKED, "Best is d5 Nc3 Nf6.", ["d5", "Nc3", "Nf6"]), ["d7d5"]);
  });
  it("White to move: the same, and a numbered move of another ply draws nothing", () => {
    const afterE5 = "rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2";
    assert.deepEqual(arrowsOf(afterE5, "2.Nf3 Nc6 3.Bb5 a6 is the Ruy Lopez.", ["Nf3", "Nc6", "Bb5", "a6"]), ["g1f3"]);
    assert.deepEqual(arrowsOf(afterE5, "Later 5.Bb5 pinned the knight.", ["Bb5"]), []);
    assert.deepEqual(arrowsOf(afterE5, "If Nf3, then Nc6 Bb5 follows.", ["Nf3", "Nc6", "Bb5"]), ["g1f3"]);
  });
  it("drawableFromBoard: first of a line, the board's own number, or a bare move", () => {
    const next = { n: 2, black: true };
    assert.equal(drawableFromBoard("2…d5 3.Nc3", "d5", next), true);
    assert.equal(drawableFromBoard("2…d5 3.Nc3", "Nc3", next), false);
    assert.equal(drawableFromBoard("after 11…d5", "d5", next), false);
    assert.equal(drawableFromBoard("Nf6 and d5 are both fine", "d5", next), true);
    assert.equal(drawableFromBoard("the pawn on d4 is weak", "Nf6", next), true, "a move the sentence does not spell is judged as before");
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

// fix-r9 item 2 (staging c2ef30cd: on /coach the board showed "After 10.Bxe7 · Black to move" and a saved answer about
// "1…e5" drew e6→e5 there): a stored annotation is checked against the board it is shown on, when it is read.
describe("a stored annotation on the board it is shown on", () => {
  const AFTER_BXE7 = "r1bqk2r/pp2Bppp/2n1p3/3p4/3P4/2N2N2/PP3PPP/R2QKB1R b KQkq - 0 10";
  const stored = { arrows: [{ from: "e6", to: "e5", tone: "neutral" as const }], squares: [] as string[], line: null };
  it("a move of another position (numbered for another ply) is dropped, even when it is legal here", () => {
    assert.equal(drawableAnnotation(stored, AFTER_BXE7, [{ text: "Your opponent resigned after 1…e5.", checks: [game("e5")] }]), null);
  });
  it("a move the sentences name for this position stays; one no sentence names goes", () => {
    const ok = drawableAnnotation(stored, AFTER_BXE7, [{ text: "Here e5 frees the bishop.", checks: [game("e5")] }]);
    assert.deepEqual(ok?.arrows, stored.arrows);
    assert.equal(drawableAnnotation(stored, AFTER_BXE7, [{ text: "Here Qxe7 is forced.", checks: [game("Qxe7")] }]), null);
  });
  it("an illegal arrow on this board is dropped", () => {
    assert.equal(drawableAnnotation({ ...stored, arrows: [{ from: "e2", to: "g4", tone: "neutral" as const }] }, AFTER_BXE7, [{ text: "Qg4 wins.", checks: [game("Qg4")] }]), null);
  });
});

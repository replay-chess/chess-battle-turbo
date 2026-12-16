// The coach board (phase-07 plan §4.2.2, §4.2.4) on G-01: the position after 18…Bg3, the what-if marker, "Show on
// board", the mover rule and the accessible name.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { ARROW_TONE_COLOURS, boardLabel, checkSquare, coachBoardView, coachDests, whatIfAsk } from "./boardOverlay";
import { g01Annotation, g01PlyView } from "./fixtures";

const view = g01PlyView();

describe("coachBoardView", () => {
  it("the board's position: G-01 after 18…Bg3, White at the bottom, the last move d6–g3", () => {
    const b = coachBoardView({ plyView: view, mover: "w", whatIf: null, shown: null });
    assert.equal(b.fen, view.position.fen);
    assert.equal(b.orientation, "w");
    assert.deepEqual(b.lastMove, ["d6", "g3"]);
    assert.equal(b.check, null);
    assert.deepEqual(b.arrows, []);
    assert.deepEqual(b.highlights, {});
    assert.equal(b.label, "Position after 18…Bg3, White to move. Play a move to ask what if.");
    assert.equal(coachBoardView({ plyView: view, mover: null, whatIf: null, shown: null }).label, "Position after 18…Bg3, White to move.");
  });

  it("the what-if marker is a neutral arrow; Show on board adds the answer's arrows and squares without duplicates", () => {
    const what = coachBoardView({ plyView: view, mover: null, whatIf: { uci: "c3d5" }, shown: null });
    assert.deepEqual(what.arrows, [{ from: "c3", to: "d5", color: "arrow-default" }]);
    const both = coachBoardView({ plyView: view, mover: null, whatIf: { uci: "c3d5" }, shown: { annotation: g01Annotation("what_if") } });
    assert.deepEqual(both.arrows, [
      { from: "c3", to: "d5", color: "arrow-default" },
      { from: "f6", to: "d5", color: "cb-bad" },
    ]);
    assert.deepEqual(both.highlights, { d5: "yellow" });
    const best = coachBoardView({ plyView: view, mover: "w", whatIf: null, shown: { annotation: g01Annotation("why_marked") } });
    assert.deepEqual(best.arrows, [{ from: "f1", to: "f5", color: "mq-best" }]);
    assert.deepEqual(best.highlights, { f5: "yellow" });
    assert.deepEqual(Object.keys(ARROW_TONE_COLOURS).sort(), ["bad", "neutral", "pv-1", "pv-2"]);
  });

  it("the start position and a position in check", () => {
    const start = g01PlyView({ ply: 0 });
    const b = coachBoardView({ plyView: start, mover: "w", whatIf: null, shown: null });
    assert.equal(b.lastMove, null);
    assert.equal(b.label, "Start position, White to move. Play a move to ask what if.");
    assert.equal(checkSquare("rnb1kbnr/pppp1ppp/8/4p3/6Pq/5P2/PPPPP2P/RNBQKBNR w KQkq - 1 3"), "e1");
    assert.equal(checkSquare("not a fen"), null);
  });

  it("boardLabel without a side-to-move part", () => {
    assert.equal(boardLabel("After 18…Bg3", false), "Position after 18…Bg3.");
    assert.equal(boardLabel("Before 19.Qd2 · White to move", false), "Position before 19.Qd2, White to move.");
  });
});

describe("what-if moves", () => {
  it("a legal move becomes the question with chess.js's SAN; an illegal one is null", () => {
    assert.deepEqual(whatIfAsk(view.position.fen, { from: "c3", to: "d5" }), { uci: "c3d5", san: "Nd5", question: "What if Nd5?" });
    assert.deepEqual(whatIfAsk(view.position.fen, { from: "f1", to: "f5" }), { uci: "f1f5", san: "Rxf5", question: "What if Rxf5?" });
    assert.equal(whatIfAsk(view.position.fen, { from: "f1", to: "f8" }), null);
    assert.equal(whatIfAsk(view.position.fen, { from: "e8", to: "e7" }), null, "not White's piece");
    assert.deepEqual(whatIfAsk("8/P7/8/8/8/8/8/k6K w - - 0 1", { from: "a7", to: "a8", promotion: "q" }), { uci: "a7a8q", san: "a8=Q+", question: "What if a8=Q+?" });
  });

  it("dests: the rook on f1 reaches f5; Black's pieces have none with White to move", () => {
    const dests = coachDests(view.position.fen);
    assert.ok(dests("f1").includes("f5"));
    assert.ok(dests("c3").includes("d5"));
    assert.deepEqual(dests("f6"), []);
    assert.deepEqual(coachDests("garbage")("e2"), []);
  });
});

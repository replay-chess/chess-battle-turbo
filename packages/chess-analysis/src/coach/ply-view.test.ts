// The per-ply view (phase-07 plan D20, §4.2, §12.1 `ply-view.test.ts`): G-01 at ply 36 (the design boards), ply 0,
// a clean game, a FEN start, and the engine line's numbering with Black to move.
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { G01 } from "../../fixtures/coach";
import { loadGolden } from "../../fixtures/coach-corpus";
import { engineLineText } from "./engine-line";
import { buildPlyView, defaultPly, explainQuestion, positionLabel } from "./ply-view";
import { J } from "../codec";

const golden = loadGolden();
const byId = (id: string) => golden.find((g) => g.id === id)!;

describe("G-01 at ply 36 (V3CoachSuggested, V3iPhoneCoach)", () => {
  const view = buildPlyView({ ...G01.game, ply: 36, explain: true, opponentName: "tal_fan_77", explainedPlies: [32, 36, 40] });
  it("shows the position before 19.Qd2 with the board's label", () => {
    assert.deepEqual(view.position, {
      fen: "r2r2k1/p1q2pp1/2p2n1p/5b2/8/1PNNP1bP/P1P1B1P1/R2Q1RK1 w - - 1 19",
      sideToMove: "w",
      orient: "w",
      lastMove: { from: "d6", to: "g3", san: "Bg3" },
      label: "After 18…Bg3 · White to move",
    });
  });
  it("opens the explain card for the move played there", () => {
    assert.deepEqual(view.explain, {
      ply: 36,
      san: "19.Qd2",
      judgement: "MISS",
      label: "Miss",
      question: "Why was 19.Qd2 a miss?",
      cached: true,
    });
    assert.equal(buildPlyView({ ...G01.game, ply: 36, explain: false, opponentName: "x" }).explain, null);
  });
  it("writes the phone starter word for word", () => {
    assert.deepEqual(view.starter?.sentences, [
      "I’ve been through your game against tal_fan_77. This is the moment that mattered: after 18…Bg3 you played 19.Qd2, and the review marked it a miss.",
      "Ask me why, pick a question, or play a move on the board to ask “what if”. Every answer is checked against the engine before you see it.",
    ]);
  });
  it("offers the board's chips (the legend chip only behind its flag)", () => {
    assert.deepEqual(view.suggestions, [
      { key: "why_marked", label: "Why was 19.Qd2 a miss?" },
      { key: "plan", label: "What’s the plan here?" },
      { key: "what_if", label: "What if Nd5?" },
    ]);
    const withLegend = buildPlyView({ ...G01.game, ply: 36, explain: false, opponentName: "tal_fan_77", legendName: "Tal" });
    assert.deepEqual(
      withLegend.suggestions.map((s) => s.label),
      ["Why was 19.Qd2 a miss?", "What’s the plan here?", "What would Tal play?", "What if Nd5?"],
    );
  });
  it("carries the engine line the fallback shows", () => {
    assert.ok(view.engineLine);
    assert.deepEqual(
      { ...view.engineLine, fen: undefined },
      { fen: undefined, moveNo: 19, sideToMove: "w", san: ["Rxf5", "Bh2+", "Kh1"], uci: ["f1f5", "g3h2", "g1h1"], evalText: "+2.9" },
    );
    assert.equal(engineLineText(view.engineLine), "19.Rxf5 Bh2+ 20.Kh1 (+2.9)");
  });
});

describe("other positions", () => {
  it("ply 0: the start position, a Book move, no why chip", () => {
    const v = buildPlyView({ ...G01.game, ply: 0, explain: true, opponentName: "tal_fan_77" });
    assert.equal(v.position.label, "Start position · White to move");
    assert.equal(v.position.lastMove, null);
    assert.equal(v.explain?.question, "Why is 1.e4 marked Book?");
    assert.ok(!v.suggestions.some((s) => s.key === "why_marked" || s.key === "why_good"));
    assert.deepEqual(v.starter?.sentences[0], "I’ve been through your game against tal_fan_77.");
  });
  it("past the last move: no explain card, no move to ask about", () => {
    const v = buildPlyView({ ...G01.game, ply: 999, explain: true, opponentName: "tal_fan_77" });
    assert.equal(v.ply, 54);
    assert.equal(v.explain, null);
    assert.equal(v.position.label, "After 27…Kh8 · White to move");
  });
  it("a clean game: the clean starter and the brilliant chip", () => {
    const clean = byId("clean-30");
    const v = buildPlyView({ ...clean.game, ply: clean.ply, explain: true, opponentName: "Engine 1200" });
    assert.deepEqual(v.starter?.sentences, [
      "I’ve been through your game against Engine 1200. No mistakes went into your Mistake Bank. Your best decision: 16.Qb8+.",
      "Pick a question, or play a move on the board to ask “what if”. Every answer is checked against the engine before you see it.",
    ]);
    assert.deepEqual(v.suggestions[0], { key: "why_good", label: "Why was 16.Qb8+ brilliant?" });
    assert.equal(v.explain?.question, "Why was 16.Qb8+ brilliant?");
  });
  it("a FEN start numbers from its start ply", () => {
    const kt = byId("legend-kt");
    assert.equal(kt.game.startPly, 46);
    const v0 = buildPlyView({ ...kt.game, ply: 0, explain: false, opponentName: "Topalov" });
    assert.equal(v0.position.label, "Start position · White to move");
    const v1 = buildPlyView({ ...kt.game, ply: 1, explain: false, opponentName: "Topalov" });
    assert.equal(v1.position.label, "After 24.Rxd4 · Black to move");
    assert.equal(v1.engineLine?.moveNo, 24);
    assert.equal(v1.engineLine?.sideToMove, "b");
    assert.match(engineLineText(v1.engineLine!), /^24…\S+ \([+−]\d+\.\d\)$/);
  });
  it("the engine line with Black to move in a Black member's game", () => {
    const g = golden.find((x) => x.category === "black")!;
    const v = buildPlyView({ ...g.game, ply: g.ply, explain: true, opponentName: "x" });
    assert.equal(v.position.sideToMove, "b");
    assert.equal(v.position.orient, "b");
    assert.match(engineLineText(v.engineLine!), /^\d+…/);
    assert.equal(v.suggestions[0]?.key, "why_marked");
  });
});

describe("helpers", () => {
  it("defaults to the first key moment, then the best decision, then the last ply", () => {
    assert.equal(defaultPly(G01.game), 32);
    assert.equal(defaultPly({ moments: [], bestPly: 30, moves: ["a"] }), 30);
    assert.equal(defaultPly({ moments: [], bestPly: null, moves: ["a", "b", "c"] }), 2);
  });
  it("labels and explain questions", () => {
    assert.equal(positionLabel({ startPly: 0 }, 36, "Bg3", "w"), "After 18…Bg3 · White to move");
    assert.equal(explainQuestion("24.Rxd4", J.BEST), "Why was 24.Rxd4 marked Best?");
    assert.equal(explainQuestion("5.Bc4", J.BOOK), "Why is 5.Bc4 marked Book?");
    assert.equal(explainQuestion("17.b3", J.INACCURACY), "Why was 17.b3 an inaccuracy?");
  });
});

// Suggested questions (phase-07 plan §8.7, §4.3, §12.1 `suggest.test.ts`).
import { strict as assert } from "node:assert";
import { describe, it } from "node:test";
import { G01 } from "../../fixtures/coach";
import { loadGolden } from "../../fixtures/coach-corpus";
import { J, moverAt } from "../codec";
import { replayOf } from "./facts";
import { gameSuggestions, generalSuggestions, MAX_SUGGESTIONS, openingFamily, sideToMoveHangs, whatIfCandidate, whyLabel } from "./suggest";

const r = replayOf(G01.game);
const at = (ply: number, extra: Partial<Parameters<typeof gameSuggestions>[0]> = {}) =>
  gameSuggestions({
    fen: r.fens[ply]!,
    ply,
    startPly: 0,
    san: r.san[ply] ?? null,
    judgement: G01.game.judgements[ply] ?? 0,
    userMove: moverAt(ply, "w") === "w",
    playedUci: r.uci[ply] ?? null,
    bestUci: null,
    ...extra,
  });

describe("game chips", () => {
  it("why_marked for a MISS and a BLUNDER, with the right article", () => {
    assert.deepEqual(at(36)[0], { key: "why_marked", label: "Why was 19.Qd2 a miss?" });
    assert.deepEqual(at(40)[0], { key: "why_marked", label: "Why was 21.Bxc6 a blunder?" });
    assert.deepEqual(at(32)[0], { key: "why_marked", label: "Why was 17.b3 an inaccuracy?" });
  });
  it("why_good for BRILLIANT and GREAT; nothing for other labels", () => {
    assert.equal(whyLabel("16.Qb8+", J.BRILLIANT), "Why was 16.Qb8+ brilliant?");
    assert.equal(whyLabel("26.Rd1", J.GREAT), "Why was 26.Rd1 a great move?");
    assert.equal(whyLabel("13.h3", J.GOOD), null);
    const clean = loadGolden().find((g) => g.id === "clean-30")!;
    const cr = replayOf(clean.game);
    const chips = gameSuggestions({
      fen: cr.fens[30]!,
      ply: 30,
      startPly: 0,
      san: cr.san[30]!,
      judgement: J.BRILLIANT,
      userMove: true,
      playedUci: cr.uci[30]!,
      bestUci: cr.uci[30]!,
    });
    assert.deepEqual(chips[0], { key: "why_good", label: "Why was 16.Qb8+ brilliant?" });
  });
  it("ply 0 and book moves: only the plan chip and a what-if", () => {
    const chips = at(0);
    assert.equal(chips[0]?.key, "plan");
    assert.ok(!chips.some((c) => c.key.startsWith("why")));
  });
  it("an opponent's move gets no why chip", () => {
    assert.ok(!at(35).some((c) => c.key.startsWith("why")), "18…Bg3 was the opponent's blunder");
  });
  it("the what-if is the tempting move that drops material: Nd5 for G-01", () => {
    assert.deepEqual(whatIfCandidate(r.fens[36]!, ["d1d2", "f1f5"]), { uci: "c3d5", san: "Nd5" });
    assert.deepEqual(at(36).at(-1), { key: "what_if", label: "What if Nd5?" });
    assert.equal(whatIfCandidate("8/8/8/8/8/8/8/K6k w - - 0 1", []), null);
  });
  it("staging m3: no label puts a space before its question mark ('What if Bg7?', never 'What if Bg7 ?'), at any ply", () => {
    for (let ply = 0; ply <= r.san.length; ply++) {
      for (const c of at(ply, { legendName: "Tal" })) {
        assert.doesNotMatch(c.label, /\s[?!.,]/, `ply ${ply} ${c.key}: "${c.label}"`);
        if (c.key === "what_if") assert.match(c.label, /^What if [^\s?]+\?$/, `ply ${ply}: "${c.label}"`);
      }
    }
    // A black move with a number prefix and a check sign stays glued to the mark too.
    assert.equal(whyLabel("18…Bg3+", J.BLUNDER), "Why was 18…Bg3+ a blunder?");
  });
  it("the legend chip only when the caller passes a legend (flag coach-legend-chip)", () => {
    assert.ok(!at(36).some((c) => c.key === "legend_style"));
    const chips = at(36, { legendName: "Tal" });
    assert.deepEqual(chips.map((c) => c.key), ["why_marked", "plan", "legend_style", "what_if"]);
    assert.equal(chips.length, MAX_SUGGESTIONS);
  });
  it("the threat chip when a piece of the side to move hangs", () => {
    const fen = "4k3/8/8/3q4/8/8/N7/4K3 w - - 0 1";
    assert.equal(sideToMoveHangs(fen), true);
    const chips = gameSuggestions({ fen, ply: 0, startPly: 0, san: null, judgement: 0, userMove: true, playedUci: null, bestUci: null });
    assert.ok(chips.some((c) => c.key === "threat" && c.label === "What is Black threatening?"));
    assert.equal(sideToMoveHangs(r.fens[36]!), false);
  });
});

describe("general chips", () => {
  it("by data: last game lost, a weakness snapshot, the opening, a brilliant move this week", () => {
    assert.deepEqual(
      generalSuggestions({ lastResult: "loss", hasWeakness: true, lastOpening: "Italian Game: Two Knights Defense", bestMoveThisWeek: true }),
      [
        { key: "lost_last", label: "Why did I lose my last game?" },
        { key: "study_week", label: "What should I study this week?" },
        { key: "explain_opening", label: "Explain the Italian Game" },
        { key: "best_move_week", label: "What was my best move this week?" },
      ],
    );
  });
  it("without P6 the study chip stays hidden; a win and no opening leave the rest", () => {
    assert.deepEqual(generalSuggestions({ lastResult: "win", hasWeakness: false, lastOpening: null, bestMoveThisWeek: false }), []);
    assert.equal(openingFamily("Two Knights Defense"), "Two Knights Defense");
    assert.equal(openingFamily(null), null);
  });
});

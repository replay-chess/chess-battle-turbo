// Round 7 D1/D2: "Analyse with the Coach" from the Mistake Bank and "Explain this move" never need the model.
//   - bankTextsOf: the bank card's own texts (stored verified P7 text, else P5's read-time text of the same row);
//   - explainKeys: without stored text, the move's own claims by code (grade + swing, hanging, the reply line, the
//     engine's choice), every one a catalogue claim the verifier accepts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { G01 } from "@repo/chess-analysis/fixtures/coach";
import { buildGameCatalogue } from "@repo/chess-analysis/coach/claims";
import { renderAnswer } from "@repo/chess-analysis/coach/answer";
import { verifySentence } from "@repo/chess-analysis/verify/index";
import { bankSentences, bankTextsOf, type BankMistakeRow } from "./bank-explain.server";
import { explainKeys } from "./explain";

const ROW: BankMistakeRow = {
  fen: "r2r2k1/p1q2pp1/2p2n1p/5b2/8/1PNNP1bP/P1P1B1P1/R2Q1RK1 w - - 0 19",
  setupUci: null,
  solution: "f1f5",
  playedUci: "d1d2",
  refuteUci: null,
  cpBest: 270,
  mateBest: null,
  theme: "hangingPiece",
  kind: "MISTAKE",
  texts: null,
  textVerifiedAt: null,
};

describe("bank Explain texts (the card's own)", () => {
  it("no stored text (most mistakes): P5's read-time texts of the same row, as the card shows them", () => {
    const t = bankTextsOf(ROW);
    assert.equal(t?.source, "read_time");
    assert.ok(t!.parts.length >= 1);
    assert.ok(bankSentences(t!.parts).length >= 1);
    assert.ok(t!.parts.some((x) => /Rxf5/.test(x)), t!.parts.join(" | "));
    // Not the runner's feedback to a repeated game move.
    assert.ok(t!.parts.every((x) => !/^Not the move/.test(x)), t!.parts.join(" | "));
    // Every sentence of it passes today's verifier at the mistake's ply (so the coach shows it, no model).
    const cat = buildGameCatalogue(G01.game, { ply: 36, question: { kind: "explain", text: "" } });
    for (const s of bankSentences(t!.parts)) assert.ok(verifySentence(s, cat.verifyScope).ok, s);
  });
  it("stored verified text wins; stored text without textVerifiedAt is ignored", () => {
    const texts = { v: 1, hint: "h", correct: "19.Rxf5 wins a whole piece.", wrong: "19.Qd2 missed Rxf5.", cost: "Nothing defends the bishop on f5.", model: "mock", verifiedAt: new Date().toISOString() };
    assert.deepEqual(bankTextsOf({ ...ROW, texts, textVerifiedAt: new Date() })?.parts, ["19.Qd2 missed Rxf5.", "19.Rxf5 wins a whole piece.", "Nothing defends the bishop on f5."]);
    assert.equal(bankTextsOf({ ...ROW, texts, textVerifiedAt: null })?.source, "read_time");
  });
  it("a corrupt row (no solution, an illegal solution) gives null, never throws", () => {
    assert.equal(bankTextsOf({ ...ROW, solution: null }), null);
    assert.equal(bankTextsOf({ ...ROW, solution: "a1a8" }), null);
  });
});

describe("explainKeys: an explanation by code", () => {
  const cat = buildGameCatalogue(G01.game, { ply: 36, question: { kind: "explain", text: "Explain 19.Qd2" } });
  it("the move's grade, what it allowed and the engine's choice, all verified", () => {
    const keys = explainKeys(cat, 36);
    assert.ok(keys.length >= 2 && keys.length <= 7, keys.join(","));
    assert.ok(keys[0] === "move.36.swing" || keys[0] === "move.36.grade", keys.join(","));
    assert.ok(keys.some((k) => k === "move.36.engine_kept" || k === "move.36.engine"), keys.join(","));
    const items = keys.map((k) => ({ claim: cat.claims.find((c) => c.key === k)!.id, say: null }));
    const { sentences, problems } = renderAnswer(cat, items);
    assert.deepEqual(problems, []);
    for (const s of sentences) assert.ok(verifySentence(s.text, cat.verifyScope).ok, s.text);
    assert.ok(sentences.some((s) => /19\.Qd2/.test(s.text)));
  });
  it("no game move at that ply (the final position): nothing to explain", () => {
    const n = G01.game.moves.length;
    assert.deepEqual(explainKeys(buildGameCatalogue(G01.game, { ply: n, question: { kind: "explain", text: "" } }), n), []);
  });
  it("round 8 (run 6 #15): the bank text never says the same move and number twice", () => {
    const parts = ["b3 was the move here, about +4.3 for you. Rh1+ let it go.", "b3 is the engine's choice here, about +4.3 for you."];
    assert.deepEqual(bankSentences(parts), ["b3 was the move here, about +4.3 for you.", "Rh1+ let it go."]);
  });
  it("round 8: the same move and the same piece is a repeat; a move said once more with what it wins is not", () => {
    assert.deepEqual(bankSentences(["Rxf5 won a bishop here, about +2.7 for you.", "Qd2 let it go.", "Rxf5 wins the bishop."]), ["Rxf5 won a bishop here, about +2.7 for you.", "Qd2 let it go."]);
    assert.deepEqual(bankSentences(["19.Qd2 missed Rxf5.", "19.Rxf5 wins a whole piece."]), ["19.Qd2 missed Rxf5.", "19.Rxf5 wins a whole piece."]);
  });
});

// FIX-C (2026-12-04 staging findings): what the ask pipeline feeds back and shows again.
//   B: only verified answers of the current prompt version reach the prompt history (no fallback, no stopped or
//      failed turn, no answer of an older, laxer verifier); no "[engine line shown: …]" placeholder is ever written.
//   C: a fallback whose engine line does not answer the question says so.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { historyPairsOf, type HistoryRow } from "./persist.server";
import { historyMessages } from "./prompt";
import { PROMPT_VERSION } from "./prompts/system-v1";
import { questionNamesOtherMove } from "./ask.server";

const sent = (t: string, v = true) => ({ v: 1, items: [{ t, v }] });

function rows(): HistoryRow[] {
  // Newest first, as the tail query returns them.
  return [
    { id: 12, role: "COACH", status: "COMPLETE", text: null, sentences: sent("Fresh and verified."), fallback: null, questionId: 11, verified: true, promptVersion: PROMPT_VERSION },
    { id: 11, role: "USER", status: "COMPLETE", text: "q-current", sentences: null, fallback: null, questionId: null },
    { id: 10, role: "COACH", status: "FALLBACK", text: null, sentences: null, fallback: { v: 1, reason: "unverified", text: "x", engineLine: null }, questionId: 9, verified: false, promptVersion: PROMPT_VERSION },
    { id: 9, role: "USER", status: "COMPLETE", text: "q-fallback", sentences: null, fallback: null, questionId: null },
    { id: 8, role: "COACH", status: "COMPLETE", text: null, sentences: sent("Old verifier said so."), fallback: null, questionId: 7, verified: true, promptVersion: 1 },
    { id: 7, role: "USER", status: "COMPLETE", text: "q-old", sentences: null, fallback: null, questionId: null },
    { id: 6, role: "COACH", status: "ABORTED", text: null, sentences: sent("Half an answer."), fallback: null, questionId: 5, verified: false, promptVersion: PROMPT_VERSION },
    { id: 5, role: "USER", status: "COMPLETE", text: "q-stopped", sentences: null, fallback: null, questionId: null },
  ];
}

describe("prompt history (B)", () => {
  it("keeps only verified COMPLETE answers of the current prompt version", () => {
    const pairs = historyPairsOf(rows(), () => "19.Rxf5 (+2.7)", PROMPT_VERSION);
    assert.deepEqual(pairs.map((p) => p.question), ["q-current"]);
    assert.deepEqual(pairs[0]?.sentences, ["Fresh and verified."]);
  });
  it("never writes a bracketed placeholder into the prompt", () => {
    const msgs = historyMessages(historyPairsOf(rows(), () => "19.Rxf5 (+2.7)", PROMPT_VERSION));
    assert.ok(msgs.every((m) => !JSON.stringify(m.content).includes("[engine line shown")));
  });
  it("the prompt version was bumped with the stricter verifier, so version-1 rows are history no more", () => {
    assert.ok(PROMPT_VERSION >= 2);
  });
});

describe("fallback relevance (C)", () => {
  const line = { fen: "", moveNo: 9, sideToMove: "b" as const, san: ["Rxa6", "e5"], uci: [], evalText: "−0.8" };
  it("a question about another move, the opening, or other games is not answered by this line", () => {
    assert.equal(questionNamesOtherMove("What if Nxe4?", line), true);
    assert.equal(questionNamesOtherMove("What opening was this game?", line), true);
    assert.equal(questionNamesOtherMove("What should I study this week?", line), true);
  });
  it("a question the line does answer", () => {
    assert.equal(questionNamesOtherMove("What's the plan here?", line), false);
    assert.equal(questionNamesOtherMove("Why Rxa6?", line), false);
  });
});

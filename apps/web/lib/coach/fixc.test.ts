// FIX-C (2026-12-04 staging findings): what the ask pipeline feeds back and shows again.
//   B: only verified COMPLETE answers of the current prompt version reach the prompt history (no fallback, no stopped
//      or failed turn, no answer of an older prompt); coach catalogue (v7): what is fed back is the claim KEYS of the
//      sentences shown, never their text, so a wrong sentence (were one ever shown) cannot spread through the thread.
//   C: a fallback whose engine line does not answer the question says so.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { historyPairsOf, isStreamingKeyViolation, type HistoryRow } from "./persist.server";
import { historyMessages } from "./prompt";
import { PROMPT_VERSION } from "./prompts/system-v1";
import { questionNamesOtherMove } from "./ask.server";

const sent = (t: string, keys?: string[], v = true) => ({ v: 1, items: [{ t, v, ...(keys ? { a: { k: keys } } : {}) }] });

function rows(): HistoryRow[] {
  // Newest first, as the tail query returns them.
  return [
    { id: 14, role: "COACH", status: "COMPLETE", text: null, sentences: { v: 1, items: [{ t: "19.Qd2 was a miss.", v: true, a: { k: ["move.36.grade"] } }, { t: "So, the engine's best line …", v: true, a: { k: ["line.best.36.line", "move.36.engine"], l: "So," } }, { t: "Good question.", v: true }] }, fallback: null, questionId: 13, verified: true, promptVersion: PROMPT_VERSION },
    { id: 13, role: "USER", status: "COMPLETE", text: "q-current", sentences: null, fallback: null, questionId: null },
    { id: 12, role: "COACH", status: "COMPLETE", text: null, sentences: sent("A v7 answer without keys."), fallback: null, questionId: 11, verified: true, promptVersion: PROMPT_VERSION },
    { id: 11, role: "USER", status: "COMPLETE", text: "q-no-keys", sentences: null, fallback: null, questionId: null },
    { id: 10, role: "COACH", status: "FALLBACK", text: null, sentences: null, fallback: { v: 1, reason: "unverified", text: "x", engineLine: null }, questionId: 9, verified: false, promptVersion: PROMPT_VERSION },
    { id: 9, role: "USER", status: "COMPLETE", text: "q-fallback", sentences: null, fallback: null, questionId: null },
    { id: 8, role: "COACH", status: "COMPLETE", text: null, sentences: sent("Old prose said so.", ["move.36.grade"]), fallback: null, questionId: 7, verified: true, promptVersion: 6 },
    { id: 7, role: "USER", status: "COMPLETE", text: "q-old", sentences: null, fallback: null, questionId: null },
    { id: 6, role: "COACH", status: "ABORTED", text: null, sentences: sent("Half an answer.", ["game.ending"]), fallback: null, questionId: 5, verified: false, promptVersion: PROMPT_VERSION },
    { id: 5, role: "USER", status: "COMPLETE", text: "q-stopped", sentences: null, fallback: null, questionId: null },
  ];
}

describe("prompt history (B)", () => {
  it("keeps only verified COMPLETE answers of the current prompt version, as the keys of their sentences", () => {
    const pairs = historyPairsOf(rows(), PROMPT_VERSION);
    assert.deepEqual(pairs.map((p) => p.question), ["q-current"]);
    assert.deepEqual(pairs[0]?.keys, ["move.36.grade", "line.best.36.line", "move.36.engine"]);
  });
  it("feeds back keys, never the text of an answer, and no placeholder", () => {
    const msgs = historyMessages(historyPairsOf(rows(), PROMPT_VERSION));
    const all = JSON.stringify(msgs);
    assert.ok(!all.includes("was a miss") && !all.includes("best line …") && !all.includes("Good question"), all);
    assert.ok(!all.includes("[engine line shown"));
    assert.equal(msgs.at(-1)?.content, JSON.stringify({ shown: ["move.36.grade", "line.best.36.line", "move.36.engine"] }));
  });
  it("the prompt version was bumped for the catalogue, so free-text rows (≤ 6) are history no more", () => {
    assert.ok(PROMPT_VERSION >= 7);
    assert.deepEqual(historyPairsOf(rows(), 6).map((p) => p.question), ["q-old"]);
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

// regression: streaming-key-detail-only. A lost race for the member's one streaming answer reached the client as 500:
// Prisma reported the 23505 with the detail only, and the check looked for the index's name.
describe("the streaming key's unique violation, in each form Prisma reports it", () => {
  const raw = (message: string) => Object.assign(new Error(`Raw query failed. Code: \`23505\`. Message: \`${message}\``), { code: "P2010", meta: { code: "23505", message } });
  it("by the index's name, and by the detail alone", () => {
    assert.equal(isStreamingKeyViolation(raw('duplicate key value violates unique constraint "coach_messages_streaming_key"')), true);
    assert.equal(isStreamingKeyViolation(raw('Key ("userId")=(4299) already exists.')), true);
  });
  it("not another key of the table, and not another error", () => {
    assert.equal(isStreamingKeyViolation(raw('Key ("userId", "clientId")=(4299, abc) already exists.')), false);
    assert.equal(isStreamingKeyViolation(raw('duplicate key value violates unique constraint "coach_messages_user_client_key"')), false);
    assert.equal(isStreamingKeyViolation(Object.assign(new Error("Raw query failed. Code: `23503`."), { code: "P2010", meta: { code: "23503", message: "violates foreign key constraint" } })), false);
    assert.equal(isStreamingKeyViolation(null), false);
  });
});

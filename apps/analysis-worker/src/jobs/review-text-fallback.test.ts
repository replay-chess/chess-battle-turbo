// FIX-C D (staging run 1, M2): the `review text fallback` log line says WHY a game side's review text kept template
// fields: reasons, the failing field names with their verify rule ids, the requested and served model, effort and token
// counts. Never the text, the facts or a token of them. The handler wiring (gates, model path, transport failure,
// terminal fallback) is exercised by review-text.int.test.ts; these are the pure parts.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { JsonResult } from "../llm";
import { callFallbackReason, fallbackLogFields, GATE_REASON, problemCode, verifyFailureSummary } from "./review-text";

const A = "test/model-a";
const B = "test/model-b";

function call(over: Partial<JsonResult<unknown>> = {}): JsonResult<unknown> {
  return {
    provider: "openrouter",
    outcome: "ok",
    value: {},
    raw: "THE MODEL TEXT Qh5 wins",
    issues: [],
    model: A,
    requestedModel: A,
    usage: { promptTokens: 1500, completionTokens: 300, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 120, costUsd: null },
    cost: { microUsd: 900, source: "price" },
    capabilityFallbacks: [],
    attempts: 1,
    finishReason: "stop",
    nativeFinishReason: "stop",
    refusalCategory: null,
    generationId: "gen-1",
    latencyMs: 1200,
    requestedEffort: "low",
    effort: "low",
    effortFallbacks: [],
    emptyRetry: false,
    emptyReason: null,
    ...over,
  };
}

describe("REVIEW_TEXT fallback reasons (FIX-C D)", () => {
  it("each model outcome has its reason; the gates map to theirs", () => {
    assert.equal(callFallbackReason(call()), null);
    assert.equal(callFallbackReason(call({ outcome: "refusal" })), "refusal");
    assert.equal(callFallbackReason(call({ outcome: "invalid_json" })), "schema_invalid");
    assert.equal(callFallbackReason(call({ outcome: "schema_mismatch" })), "schema_invalid");
    assert.equal(callFallbackReason(call({ outcome: "max_tokens" })), "max_tokens");
    assert.equal(callFallbackReason(call({ outcome: "max_tokens", emptyReason: "max_tokens_no_content" })), "max_tokens_no_content");
    assert.deepEqual(GATE_REASON, { breaker: "breaker", disabled: "llm_off", not_entitled: "not_entitled", member_cap: "budget", ai_permission: "ai_permission" });
  });

  it("problems become rule ids or fixed codes, never the token they quote", () => {
    assert.equal(problemCode('V3 "Qh5": not a legal move here'), "V3");
    assert.equal(problemCode('attack: V10 "e4": not in the facts'), "V10");
    assert.equal(problemCode("empty"), "empty");
    assert.equal(problemCode("defend: empty"), "empty");
    assert.equal(problemCode("missing from the answer"), "missing");
    assert.equal(problemCode("more than 3 sentences"), "too_many_sentences");
    assert.equal(problemCode("a sentence longer than 160 characters"), "sentence_too_long");
    assert.equal(problemCode("longer than 140 characters"), "too_long");
    // the catalogue's item and field problems (coach catalogue)
    assert.equal(problemCode("unknown_claim: m36.t99"), "unknown_claim");
    assert.equal(problemCode('chess_in_say: chess word "knight"'), "chess_in_say");
    assert.equal(problemCode("empty_field: no usable claim"), "empty_field");
    assert.equal(problemCode("too_long: a sentence longer than 160 characters"), "too_long");
    assert.equal(problemCode("backstop: move.36.grade"), "backstop");
    assert.deepEqual(verifyFailureSummary([{ field: "moments[ply 36].why", problems: ['V3 "Qh5": x', 'V3 "Rf1": y', "empty"] }]), [{ field: "moments[ply 36].why", rules: ["V3", "empty"] }]);
  });

  it("max_tokens_no_content: both calls empty after the lowered retry → reasons, models, effort and tokens, no text", () => {
    const empty = call({
      outcome: "max_tokens",
      value: null,
      raw: "",
      finishReason: "length",
      model: B,
      usage: { promptTokens: 3000, completionTokens: 4000, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 4000, costUsd: null },
      emptyRetry: true,
      emptyReason: "max_tokens_no_content",
      effort: "none",
      effortFallbacks: [{ from: "low", to: "none", reason: "max_tokens_no_content" }],
      attempts: 2,
    });
    const fields = fallbackLogFields({ gameId: "42", color: "w", status: "FALLBACK", reasons: ["max_tokens_no_content", "max_tokens_no_content"], calls: [empty, empty], failedFields: 9, regenerated: true });
    assert.deepEqual(fields.reasons, ["max_tokens_no_content"]);
    assert.deepEqual([fields.gameId, fields.color, fields.status, fields.requestedModel, fields.servedModel], ["42", "w", "FALLBACK", A, B]);
    assert.deepEqual([fields.promptTokens, fields.completionTokens, fields.reasoningTokens], [6000, 8000, 8000]);
    const calls = fields.calls as Record<string, unknown>[];
    assert.deepEqual(
      calls.map((c) => [c.call, c.reason, c.finish, c.requestedEffort, c.effort, c.emptyRetry]),
      [
        ["first", "max_tokens_no_content", "length", "low", "none", true],
        ["regenerate", "max_tokens_no_content", "length", "low", "none", true],
      ],
    );
    assert.deepEqual(calls[0]!.effortFallbacks, ["low>none:max_tokens_no_content"]);
    assert.equal(fields.verifyFailures, undefined);
  });

  it("verify_failed: the failing fields and their rule ids; the model's text and quoted tokens never appear", () => {
    const fields = fallbackLogFields({
      gameId: "42",
      color: "b",
      status: "FALLBACK",
      reasons: ["verify_failed"],
      failed: [
        { field: "summary", problems: ['V3 "Qh5": not a legal move here'] },
        { field: "moments[ply 36].plan", problems: ['attack: V10 "e4": not in the facts', "defend: empty"] },
        { field: "mistakes[m_abc].correct", problems: ["missing from the answer"] },
      ],
      calls: [call(), call({ model: B })],
      failedFields: 3,
      regenerated: true,
    });
    assert.deepEqual(fields.reasons, ["verify_failed"]);
    assert.deepEqual(fields.verifyFailures, [
      { field: "summary", rules: ["V3"] },
      { field: "moments[ply 36].plan", rules: ["V10", "empty"] },
      { field: "mistakes[m_abc].correct", rules: ["missing"] },
    ]);
    assert.deepEqual([fields.requestedModel, fields.servedModel, fields.failedFields, fields.regenerated], [A, B, 3, true]);
    const line = JSON.stringify(fields);
    assert.ok(!line.includes("Qh5") && !line.includes("THE MODEL TEXT") && !line.includes('"e4"'), "no text and no quoted token in the log line");
  });

  it("a gate: the reason alone (no model was called)", () => {
    assert.deepEqual(fallbackLogFields({ gameId: "7", color: "w", status: "TEMPLATE", reasons: [GATE_REASON.member_cap] }), { gameId: "7", color: "w", status: "TEMPLATE", reasons: ["budget"] });
  });
});

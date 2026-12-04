// Coach events (phase-07 plan §10.1): every §10.1 event registered once (client and server), closed property sets
// with no text, FEN, SAN, refs or names, the enums they repeat equal to the wire contracts (drift guard only: the
// analytics package has no runtime dependency on the contracts package), and the documented shapes parse.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  COACH_FEEDBACK_REASONS as WIRE_FEEDBACK_REASONS,
  COACH_KINDS,
  COACH_QUOTA_PERIODS,
  COACH_QUOTA_STATES as WIRE_QUOTA_STATES,
  COACH_SCOPES,
  FALLBACK_REASONS,
} from "../../../contracts/src/http/coach";
import { FAIR_USE_SCOPES, SUBSCRIPTION_REASONS } from "../../../contracts/src/http/codes";
import { JUDGEMENT_KEYS } from "../../../contracts/src/http/review";
import { EVENTS, FORBIDDEN_PROPERTY_NAMES, parseEvent } from "../index";
import { findPii } from "../pii";
import {
  COACH_EVENT_KINDS,
  COACH_EVENT_SCOPES,
  COACH_FAIR_USE_SCOPES,
  COACH_FALLBACK_REASONS,
  COACH_FEEDBACK_REASONS,
  COACH_JUDGEMENTS,
  COACH_PAYWALL_REASONS,
  COACH_PERIODS,
  COACH_QUOTA_STATES,
  coachClientEvents,
  coachEvents,
  coachServerEvents,
} from "./coach";

const CLIENT = [
  "coach_opened", "coach_suggestion_shown", "coach_question_sent", "coach_first_sentence", "coach_answer_shown",
  "coach_stopped", "coach_stream_error", "coach_fallback_shown", "coach_retry_clicked", "coach_show_on_board",
  "coach_listen", "coach_copy", "coach_rate_limited", "coach_in_flight", "coach_paywall_shown",
  "coach_paywall_renew_clicked", "coach_engine_line_clicked", "coach_paywall_dismissed", "coach_feedback",
  "coach_explain_clicked", "palette_ask", "review_text_viewed",
];
const SERVER = [
  "coach_answer_completed", "coach_verification_failed", "coach_tool_called", "coach_refusal", "coach_breaker_tripped",
  "coach_quota_reached", "review_text_generated", "coach_hint_served",
];

const answerCompleted = {
  kind: "whatif", scope: "game", status: "complete", verified: true, truncated: false, counted: true, replay: false,
  stored: false, sentences: 3, toolRounds: 1, regenerated: false, failedRules: [], model: "acme/chat-model-1.5-mini",
  inputTokens: 4_812, outputTokens: 214, cacheRead: 2_304, cacheWrite: 0, reasoningTokens: 0, costMicroUsd: 1_342,
  latencyMs: 3_480, firstSentenceMs: 1_910, reasoning: false, promptVersion: 1, period: "month",
};

describe("coach events", () => {
  it("registers every §10.1 event exactly once, client and server, and all of them reach EVENTS", () => {
    assert.deepEqual(Object.keys(coachClientEvents).sort(), [...CLIENT].sort());
    assert.deepEqual(Object.keys(coachServerEvents).sort(), [...SERVER].sort());
    assert.deepEqual(Object.keys(coachEvents).sort(), [...CLIENT, ...SERVER].sort());
    for (const name of [...CLIENT, ...SERVER]) assert.ok(name in EVENTS, name);
  });

  it("the enums it repeats equal the wire contracts (no drift)", () => {
    assert.deepEqual([...COACH_EVENT_SCOPES], [...COACH_SCOPES]);
    assert.deepEqual([...COACH_EVENT_KINDS], [...COACH_KINDS]);
    assert.deepEqual([...COACH_FALLBACK_REASONS], [...FALLBACK_REASONS]);
    assert.deepEqual([...COACH_QUOTA_STATES], [...WIRE_QUOTA_STATES]);
    assert.deepEqual([...COACH_PERIODS], [...COACH_QUOTA_PERIODS]);
    assert.deepEqual([...COACH_FAIR_USE_SCOPES], [...FAIR_USE_SCOPES]);
    assert.deepEqual([...COACH_FEEDBACK_REASONS], [...WIRE_FEEDBACK_REASONS]);
    assert.deepEqual([...COACH_PAYWALL_REASONS], [...SUBSCRIPTION_REASONS]);
    assert.deepEqual([...COACH_JUDGEMENTS], [...JUDGEMENT_KEYS]);
  });

  it("declares no free-text or personal property (q, query, fen, pgn, name, email, text, question, san, ref)", () => {
    const banned = [...FORBIDDEN_PROPERTY_NAMES, "text", "question", "answer", "san", "ref", "gameref", "threadref", "opponent", "label"];
    for (const [name, schema] of Object.entries(coachEvents)) {
      for (const key of Object.keys(schema.shape)) assert.ok(!banned.includes(key.toLowerCase()), `${name}.${key}`);
    }
  });

  it("accepts the documented shapes and refuses text, exact plies and extra keys", () => {
    const opened = { source: "moment", scope: "game", hasExplain: true, ply: 30, threadMessages: 4, quotaState: "ok" };
    assert.deepEqual(parseEvent("coach_opened", { ...opened, app_env: "test", $lib: "web" }), { ok: true });
    assert.equal(parseEvent("coach_opened", { ...opened, ply: 36 }).ok, false, "plies are bucketed");
    assert.equal(parseEvent("coach_opened", { ...opened, scope: "general", ply: null }).ok, true);
    assert.equal(parseEvent("coach_question_sent", { kind: "chip", chipKey: "why_bad", length: 24, scope: "game", retry: false }).ok, true);
    assert.equal(parseEvent("coach_question_sent", { kind: "typed", length: 24, scope: "game", retry: false, question: "Why?" }).ok, false);
    assert.equal(parseEvent("coach_question_sent", { kind: "chip", chipKey: "Why was this bad?", length: 24, scope: "game", retry: false }).ok, false, "keys, not labels");
    assert.equal(parseEvent("coach_suggestion_shown", { keys: ["why_bad", "best_move", "plan:attack"], scope: "game" }).ok, true);
    assert.equal(parseEvent("coach_rate_limited", { code: "fair_use_limit", scope: "day", retryAfterSec: 15_120 }).ok, true);
    assert.equal(parseEvent("coach_rate_limited", { code: "rate_limited", scope: "burst", retryAfterSec: 41 }).ok, true);
    assert.equal(parseEvent("coach_in_flight", {}).ok, true);
    assert.equal(parseEvent("coach_paywall_shown", { reason: "expired", trigger: "entitlement_event" }).ok, true);
    assert.equal(parseEvent("coach_explain_clicked", { ply: 30, judgement: "miss", cached: false }).ok, true);
    assert.equal(parseEvent("coach_explain_clicked", { ply: 30, judgement: "MISS", cached: false }).ok, false);
    assert.equal(parseEvent("palette_ask", { q_len: 31, suggested: false, from_review: true }).ok, true);
    assert.equal(parseEvent("review_text_viewed", { source: "llm", verified: true, surface: "game_over" }).ok, true);
    assert.equal(parseEvent("coach_stream_error", { code: "idle", sentencesShown: 2 }).ok, true);
  });

  it("server records: cost and usage numbers, rule ids, model ids as strings", () => {
    assert.deepEqual(parseEvent("coach_answer_completed", answerCompleted), { ok: true });
    assert.equal(parseEvent("coach_answer_completed", { ...answerCompleted, fallbackFrom: "acme/chat-model-2:beta", model: "example-lab/fast-2.5-chat" }).ok, true);
    assert.equal(parseEvent("coach_answer_completed", { ...answerCompleted, status: "aborted", stopSource: "beacon", counted: false }).ok, true);
    const stored = { ...answerCompleted, stored: true, counted: false } as Record<string, unknown>;
    delete stored.model;
    assert.equal(parseEvent("coach_answer_completed", stored).ok, true, "no model call, no model");
    assert.equal(parseEvent("coach_answer_completed", { ...answerCompleted, failedRules: ["V2", "V7"], regenerated: true }).ok, true);
    // FIX-C: V12-V14 are rules now (unchecked assertions, played/story claims, a cut line); V15 is not.
    assert.equal(parseEvent("coach_answer_completed", { ...answerCompleted, failedRules: ["V12", "V13", "V14"] }).ok, true);
    assert.equal(parseEvent("coach_answer_completed", { ...answerCompleted, failedRules: ["V15"] }).ok, false);
    assert.equal(parseEvent("coach_answer_completed", { ...answerCompleted, model: "bad model id!" }).ok, false);
    assert.equal(parseEvent("coach_answer_completed", { ...answerCompleted, thinkingMode: "adaptive" }).ok, false, "replaced by reasoning");
    assert.equal(parseEvent("coach_answer_completed", { ...answerCompleted, costMicroUsd: 1.5 }).ok, false, "µUSD are integers");
    assert.equal(parseEvent("coach_verification_failed", { rules: ["V1"], attempt: 1, kind: "typed" }).ok, true);
    assert.equal(parseEvent("coach_verification_failed", { rules: [], attempt: 1, kind: "typed" }).ok, false);
    assert.equal(parseEvent("coach_tool_called", { tool: "analyse_position", ms: 412, cached: false, ok: true, source: "worker" }).ok, true);
    assert.equal(parseEvent("coach_tool_called", { tool: "evaluate", ms: 1, cached: false, ok: true, source: "worker" }).ok, false);
    assert.equal(parseEvent("coach_refusal", { category: "content_filter", fallbackServed: true }).ok, true);
    assert.equal(parseEvent("coach_refusal", { category: "SAFETY", fallbackServed: true }).ok, false);
    assert.equal(parseEvent("coach_breaker_tripped", { spendUsd: 5.12, budgetUsd: 5 }).ok, true);
    assert.equal(parseEvent("coach_quota_reached", { scope: "trial", period: "trial" }).ok, true);
    assert.equal(parseEvent("review_text_generated", { status: "ready", model: "acme/text-model-1.5-nano", ms: 2_210, costMicroUsd: 520, failedFields: 0, regenerated: false, promptVersion: 1 }).ok, true);
    assert.equal(parseEvent("review_text_generated", { status: "fallback", ms: 4, costMicroUsd: 0, failedFields: 0, regenerated: false, promptVersion: 1 }).ok, true, "breaker: no model");
    assert.equal(parseEvent("coach_hint_served", { level: 2, source: "template", cached: true }).ok, true);
  });

  it("valid property values carry no PII (model ids and rule ids are not move text)", () => {
    assert.deepEqual(findPii(answerCompleted), []);
    assert.deepEqual(findPii({ model: "example-lab/model-3.1-8b-instruct", fallbackFrom: "acme/model-2.5-72b-instruct:free" }), []);
    assert.deepEqual(findPii({ rules: ["V1", "V11"], category: "content_filter", keys: ["why_bad", "plan:attack"] }), []);
  });
});

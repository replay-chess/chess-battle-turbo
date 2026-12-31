// Langfuse tracing of the review text (docs/decisions.md "Langfuse"; obs/langfuse.ts): off without keys, off for the
// mock provider, one trace per job with a generation per model call, and no failure of the sink reaches the job.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { LlmTraceConfig, PreparedTrace } from "@repo/contracts/internal/llm-trace";
import { ZERO_USAGE } from "@repo/contracts/internal/openrouter";
import { parseCoachSettings } from "../config/env";
import { LlmError, type JsonResult } from "../llm";
import { createLlmTracing, recordReviewCall } from "./langfuse";

const CONFIG: LlmTraceConfig = { publicKey: "pk-lf-test", secretKey: "sk-lf-test", baseUrl: "http://127.0.0.1:9", sampleRate: 1, environment: "test", release: "analysis-worker@test" };
const START = { name: "review-text", tags: ["review-text"], sessionId: "review-g_abc", userId: "cuser000000000000000000001", flatten: true, input: { gameRef: "g_abc", color: "w" } };

function result(over: Partial<JsonResult<unknown>> = {}): JsonResult<unknown> {
  return {
    provider: "openrouter",
    outcome: "ok",
    value: {},
    raw: '{"summary":[{"claim":"c1"}]}',
    issues: [],
    model: "vendor-a/text-model",
    requestedModel: "vendor-a/text-model",
    usage: { ...ZERO_USAGE, promptTokens: 1500, completionTokens: 300, reasoningTokens: 120, costUsd: 0.0009 },
    cost: { microUsd: 900, source: "usage" },
    capabilityFallbacks: [],
    attempts: 1,
    finishReason: "stop",
    nativeFinishReason: "stop",
    refusalCategory: null,
    generationId: "gen-1",
    latencyMs: 1200,
    ...over,
  };
}

const call = (name: string, settled: { result: JsonResult<unknown> } | { error: unknown }, messages = [{ role: "user", content: "FACTS: 19.Rxf5 wins a piece." }]) => ({
  name,
  startMs: Date.now() - 5,
  system: "You write the review.",
  messages,
  maxTokens: 2000,
  schemaName: "review_text",
  settled,
});

describe("worker LLM tracing", () => {
  it("is off (null) without a config and without a sink", () => {
    assert.equal(createLlmTracing(null), null);
  });

  it("coach.langfuse: only with both keys, REVIEW_LLM_TEXT on and the OpenRouter provider; LANGFUSE_TRACING=off turns it off", () => {
    const keys = { LANGFUSE_PUBLIC_KEY: "pk-lf-test", LANGFUSE_SECRET_KEY: "sk-lf-test" };
    const openrouter = { REVIEW_LLM_TEXT: "on", COACH_LLM_PROVIDER: "openrouter", OPENROUTER_API_KEY: "sk-or-local-fake", COACH_TEXT_MODEL: "vendor-a/text-model" };
    assert.equal(parseCoachSettings({}, "dev").langfuse, null);
    assert.equal(parseCoachSettings({ ...keys }, "dev").langfuse, null, "REVIEW_LLM_TEXT off");
    assert.equal(parseCoachSettings({ ...keys, REVIEW_LLM_TEXT: "on", COACH_LLM_PROVIDER: "mock" }, "dev").langfuse, null, "the mock is never traced");
    assert.equal(parseCoachSettings({ ...openrouter }, "dev").langfuse, null, "no keys");
    assert.equal(parseCoachSettings({ ...openrouter, ...keys, LANGFUSE_TRACING: "off" }, "dev").langfuse, null);
    const on = parseCoachSettings({ ...openrouter, ...keys, RELEASE_TAG: "abc123" }, "production").langfuse;
    assert.deepEqual(on, { publicKey: "pk-lf-test", secretKey: "sk-lf-test", baseUrl: "https://us.cloud.langfuse.com", sampleRate: 1, environment: "production", release: "analysis-worker@abc123" });
  });

  it("the mock provider is never traced, and a trace outside the sample is not recorded", () => {
    const tracing = createLlmTracing({ ...CONFIG, sampleRate: 0.5 }, { random: () => 0.5 });
    assert.ok(tracing);
    assert.equal(tracing.start(START, "mock"), null);
    assert.equal(tracing.start(START, "openrouter"), null, "not sampled");
    assert.ok(createLlmTracing({ ...CONFIG, sampleRate: 0.5 }, { random: () => 0.49 })?.start(START, "openrouter"));
  });

  it("one call: the trace is that one generation (2 units) with the prompt, the answer, tokens, cost and the outcome", async () => {
    const got: PreparedTrace[] = [];
    const tracing = createLlmTracing(null, { sink: (t) => void got.push(t) })!;
    const trace = tracing.start(START, "openrouter");
    recordReviewCall(trace, call("review-text-first", { result: result() }));
    await tracing.send(trace, { output: { status: "READY", source: "llm", failedFields: [] }, metadata: { status: "READY", regenerated: false } });
    assert.equal(got.length, 1);
    const t = got[0]!;
    assert.equal(t.traceAttributes["session.id"], "review-g_abc");
    assert.equal(t.traceAttributes["user.id"], "cuser000000000000000000001");
    assert.deepEqual(t.traceAttributes["langfuse.trace.tags"], ["review-text"]);
    assert.equal(t.observations.length, 1);
    const g = t.observations[0]!;
    assert.equal(g.asType, "generation");
    assert.equal(g.attributes.model, "vendor-a/text-model");
    assert.deepEqual(g.attributes.input, [
      { role: "system", content: "You write the review." },
      { role: "user", content: "FACTS: 19.Rxf5 wins a piece." },
    ]);
    assert.deepEqual(g.attributes.output, { role: "assistant", content: '{"summary":[{"claim":"c1"}]}' });
    assert.deepEqual(g.attributes.usageDetails, { input: 1500, output: 180, total: 1800, output_reasoning_tokens: 120 });
    assert.deepEqual(g.attributes.costDetails, { total: 0.0009 });
    const meta = g.attributes.metadata as Record<string, unknown>;
    assert.equal(meta.status, "READY");
    assert.equal(meta.outcome, "ok");
    assert.deepEqual(meta.result, { status: "READY", source: "llm", failedFields: [] });
  });

  it("a regenerate: a root with both calls; a transport failure is an ERROR generation", async () => {
    const got: PreparedTrace[] = [];
    const tracing = createLlmTracing(null, { sink: (t) => void got.push(t) })!;
    const trace = tracing.start(START, "openrouter");
    recordReviewCall(trace, call("review-text-first", { result: result({ outcome: "invalid_json", issues: ["not JSON"] }) }));
    const failure = new LlmError({ kind: "upstream", status: 502, retryable: true, capability: null, moderated: false, message: "bad gateway" }, { attempts: 3 });
    recordReviewCall(trace, call("review-text-regenerate", { error: failure }));
    await tracing.send(trace, { metadata: { status: "RETRY" }, level: "ERROR", statusMessage: "upstream_upstream" });
    const t = got[0]!;
    assert.deepEqual(t.observations.map((o) => [o.parent, o.asType, o.name]), [
      [null, "span", "review-text"],
      [0, "generation", "review-text-first"],
      [0, "generation", "review-text-regenerate"],
    ]);
    assert.equal(t.observations[0]!.attributes.level, "ERROR");
    assert.equal(t.observations[1]!.attributes.level, "WARNING");
    assert.equal(t.observations[2]!.attributes.level, "ERROR");
    assert.equal(t.observations[2]!.attributes.statusMessage, "upstream (502)");
  });

  it("a job with no model call sends nothing; a sink that throws or a null trace never rejects", async () => {
    const got: PreparedTrace[] = [];
    const tracing = createLlmTracing(null, { sink: (t) => void got.push(t) })!;
    await tracing.send(tracing.start(START, "openrouter"), {});
    assert.deepEqual(got, []);
    const broken = createLlmTracing(null, {
      sink: () => {
        throw new Error("langfuse is down");
      },
    })!;
    const trace = broken.start(START, "openrouter");
    recordReviewCall(trace, call("review-text-first", { result: result() }));
    await assert.doesNotReject(broken.send(trace, {}));
    await assert.doesNotReject(broken.send(null, {}));
    assert.doesNotThrow(() => recordReviewCall(null, call("x", { result: result() })));
    await assert.doesNotReject(broken.flush(100));
  });

  it("the real SDK against an unreachable host: send resolves, nothing is thrown", async () => {
    const tracing = createLlmTracing(CONFIG)!;
    const trace = tracing.start(START, "openrouter");
    recordReviewCall(trace, call("review-text-first", { result: result() }));
    await assert.doesNotReject(tracing.send(trace, { metadata: { status: "READY" } }));
    await assert.doesNotReject(tracing.flush(500));
  });
});

// LLM tracing core (docs/decisions.md "Langfuse"): off without both keys, the mask, the recorder never throws, and a
// recorded trace becomes the Langfuse observations (root + children, or one flattened generation).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  generationOf,
  LANGFUSE_DEFAULT_BASE_URL,
  llmTraceConfigFromEnv,
  LlmTraceRecorder,
  maskText,
  maskValue,
  prepareTrace,
  TRACE_OBSERVATIONS_MAX,
  TRACE_STRING_MAX,
  traceEnvironment,
  traceUnits,
  traceUsage,
} from "../llm-trace";
import { ZERO_USAGE } from "../openrouter";

const KEYS = { LANGFUSE_PUBLIC_KEY: "pk-lf-test", LANGFUSE_SECRET_KEY: "sk-lf-test" };
const OPTS = { environment: "dev", release: "web@abc123" };

describe("llmTraceConfigFromEnv", () => {
  it("is off unless both keys are set", () => {
    assert.equal(llmTraceConfigFromEnv({}, OPTS), null);
    assert.equal(llmTraceConfigFromEnv({ LANGFUSE_PUBLIC_KEY: "pk-lf-test" }, OPTS), null);
    assert.equal(llmTraceConfigFromEnv({ LANGFUSE_SECRET_KEY: "sk-lf-test" }, OPTS), null);
    assert.equal(llmTraceConfigFromEnv({ LANGFUSE_PUBLIC_KEY: " ", LANGFUSE_SECRET_KEY: "sk-lf-test" }, OPTS), null);
  });

  it("defaults to the US cloud, sample rate 1, the app's environment and release", () => {
    assert.deepEqual(llmTraceConfigFromEnv(KEYS, OPTS), {
      publicKey: "pk-lf-test",
      secretKey: "sk-lf-test",
      baseUrl: LANGFUSE_DEFAULT_BASE_URL,
      sampleRate: 1,
      environment: "dev",
      release: "web@abc123",
    });
    assert.equal(LANGFUSE_DEFAULT_BASE_URL, "https://us.cloud.langfuse.com");
  });

  it("LANGFUSE_TRACING=off is the kill switch", () => {
    for (const v of ["off", "OFF", "false", "0", " off "]) assert.equal(llmTraceConfigFromEnv({ ...KEYS, LANGFUSE_TRACING: v }, OPTS), null, v);
    assert.ok(llmTraceConfigFromEnv({ ...KEYS, LANGFUSE_TRACING: "on" }, OPTS));
  });

  it("reads the base URL and the sample rate; a bad URL turns tracing off, a bad rate counts as 1", () => {
    assert.equal(llmTraceConfigFromEnv({ ...KEYS, LANGFUSE_BASE_URL: "https://cloud.langfuse.com/" }, OPTS)?.baseUrl, "https://cloud.langfuse.com");
    assert.equal(llmTraceConfigFromEnv({ ...KEYS, LANGFUSE_BASE_URL: "cloud.langfuse.com" }, OPTS), null);
    assert.equal(llmTraceConfigFromEnv({ ...KEYS, LANGFUSE_SAMPLE_RATE: "0.25" }, OPTS)?.sampleRate, 0.25);
    assert.equal(llmTraceConfigFromEnv({ ...KEYS, LANGFUSE_SAMPLE_RATE: "0" }, OPTS)?.sampleRate, 0);
    for (const v of ["2", "-1", "half"]) assert.equal(llmTraceConfigFromEnv({ ...KEYS, LANGFUSE_SAMPLE_RATE: v }, OPTS)?.sampleRate, 1, v);
  });

  it("an environment Langfuse would refuse becomes `local`", () => {
    assert.equal(traceEnvironment("production"), "production");
    assert.equal(traceEnvironment("Dev"), "dev");
    assert.equal(traceEnvironment(undefined), "local");
    assert.equal(traceEnvironment("langfuse-x"), "local");
    assert.equal(traceEnvironment("has space"), "local");
  });
});

describe("masking", () => {
  it("replaces e-mail addresses and obvious secrets, and keeps chess text", () => {
    assert.equal(maskText("write to rohit.p+x@example.co.uk please"), "write to [email] please");
    assert.equal(maskText("key sk-or-v1-0123456789abcdef0123456789abcdef end"), "key [secret] end");
    assert.equal(maskText("pk-lf-0123456789abcdef0123 and sk-lf-0123456789abcdef0123"), "[secret] and [secret]");
    assert.equal(maskText("Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345"), "Authorization: Bearer [secret]");
    assert.equal(maskText("my password=hunter2hunter2 ok"), "my password=[secret] ok");
    assert.equal(maskText("eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U"), "[secret]");
    const chess = "19.Rxf5 Bh2+ 20.Kh1, about +2.7. r2r2k1/p1q2pp1/2p2n1p/5b2/8/1PNNP1bP/P1P1B1P1/R2Q1RK1 w - - 1 19";
    assert.equal(maskText(chess), chess);
  });

  it("walks a JSON-like value, keeps keys, cuts very long text and never throws", () => {
    assert.deepEqual(maskValue({ messages: [{ role: "user", content: "I am a@b.io" }], n: 3, ok: true, none: null }), {
      messages: [{ role: "user", content: "I am [email]" }],
      n: 3,
      ok: true,
      none: null,
    });
    const long = maskValue("x".repeat(TRACE_STRING_MAX + 50)) as string;
    assert.ok(long.length < TRACE_STRING_MAX + 40 && long.endsWith("[cut 50 characters]"));
    assert.equal(maskValue(10n), "10");
    const loop: Record<string, unknown> = {};
    loop.self = loop;
    assert.doesNotThrow(() => maskValue(loop));
    const hostile = { get boom(): string { throw new Error("no"); } };
    assert.equal(maskValue(hostile), "[unreadable]");
  });
});

describe("LlmTraceRecorder and prepareTrace", () => {
  const usage = { ...ZERO_USAGE, promptTokens: 1000, completionTokens: 120, cacheReadTokens: 800, reasoningTokens: 20, costUsd: 0.0004 };

  it("usage parts add up to the total (cached and reasoning tokens are separate parts)", () => {
    assert.deepEqual(traceUsage(usage), { input: 200, output: 100, total: 1120, input_cached_tokens: 800, output_reasoning_tokens: 20 });
  });

  it("a chat trace: an agent root with the trace attributes, a tool and a generation in start order", () => {
    let now = 1_000;
    const t = new LlmTraceRecorder(
      { name: "coach-chat", tags: ["coach-chat"], sessionId: "thr_1", userId: "cuser1", rootType: "agent", input: { question: "Why Rxf5? mail me at a@b.io" }, metadata: { request_id: "req-1" } },
      () => now,
    );
    now = 1_200;
    t.generation(
      generationOf({
        name: "answer",
        startMs: 1_050,
        endMs: 1_200,
        messages: [{ role: "user", content: "Why Rxf5?" }],
        model: "vendor/model-b",
        requestedModel: "vendor/model-a",
        output: { role: "assistant", content: "{}" },
        usage,
        cost: { microUsd: 400, source: "usage" },
        firstTokenMs: 60,
        modelParameters: { purpose: "chat", max_tokens: 1500, tools: undefined },
      }),
    );
    t.tool({ name: "engine.whatif", startMs: 1_010, endMs: 1_040, input: { fen: "8/8/8/8/8/8/8/K6k w - - 0 1" }, output: { ok: true } });
    t.meta({ verify_1: { shown: 2 } });
    now = 1_300;
    const recorded = t.finish({ output: { status: "complete" }, metadata: { status: "complete" } });
    assert.ok(recorded);
    const p = prepareTrace(recorded);
    assert.deepEqual(p.traceAttributes, {
      "langfuse.trace.name": "coach-chat",
      "session.id": "thr_1",
      "user.id": "cuser1",
      "langfuse.trace.tags": ["coach-chat"],
      "langfuse.trace.metadata.request_id": "req-1",
      "langfuse.trace.metadata.verify_1": '{"shown":2}',
      "langfuse.trace.metadata.status": "complete",
    });
    assert.deepEqual(p.observations.map((o) => [o.parent, o.asType, o.name]), [
      [null, "agent", "coach-chat"],
      [0, "tool", "engine.whatif"],
      [0, "generation", "answer"],
    ]);
    const [root, tool, gen] = p.observations;
    assert.deepEqual(root!.attributes.input, { question: "Why Rxf5? mail me at [email]" });
    assert.deepEqual(root!.attributes.output, { status: "complete" });
    assert.equal(root!.startTime.getTime(), 1_000);
    assert.equal(root!.endTime.getTime(), 1_300);
    assert.equal(tool!.endTime.getTime() - tool!.startTime.getTime(), 30);
    assert.equal(gen!.attributes.model, "vendor/model-b");
    assert.deepEqual(gen!.attributes.costDetails, { total: 0.0004 });
    assert.deepEqual(gen!.attributes.usageDetails, traceUsage(usage));
    assert.equal(gen!.attributes.completionStartTime?.getTime(), 1_110);
    assert.deepEqual(gen!.attributes.modelParameters, { purpose: "chat", max_tokens: 1500 });
    assert.deepEqual(gen!.attributes.metadata, { requested_model: "vendor/model-a", cost_source: "usage" });
    assert.equal(traceUnits(p), 4);
  });

  it("an unpriced call sends no cost; a failed call is an ERROR generation", () => {
    const g = generationOf({ name: "answer", startMs: 0, endMs: 5, messages: [], model: "unknown", output: null, cost: { microUsd: 900, source: "unknown" }, error: "upstream (502)" });
    assert.equal(g.costUsd, null);
    assert.equal(g.level, "ERROR");
    assert.equal(g.statusMessage, "upstream (502)");
  });

  it("flatten: one model call and nothing else is sent as that one generation, with the trace's outcome in its metadata", () => {
    const t = new LlmTraceRecorder({ name: "coach-hint", tags: ["coach-hint"], userId: "cuser1", flatten: true, metadata: { request_id: "r" } }, () => 50);
    t.generation(generationOf({ name: "hint-wording", startMs: 10, endMs: 40, messages: [{ role: "user", content: "{}" }], model: "vendor/text", output: { content: "ok" } }));
    const p = prepareTrace(t.finish({ output: { text: "Look at f5." }, metadata: { source: "llm" } })!);
    assert.equal(p.observations.length, 1);
    assert.equal(p.observations[0]!.asType, "generation");
    assert.equal(p.observations[0]!.parent, null);
    assert.deepEqual(p.observations[0]!.attributes.metadata, { request_id: "r", source: "llm", result: { text: "Look at f5." } });
    assert.equal(p.traceAttributes["langfuse.trace.name"], "coach-hint");
    assert.equal(traceUnits(p), 2);
  });

  it("never throws, stops at the observation cap, and does nothing after finish or discard", () => {
    const t = new LlmTraceRecorder({ name: "x", tags: [] });
    for (let i = 0; i < TRACE_OBSERVATIONS_MAX + 10; i += 1) t.span({ name: `s${i}`, startMs: i, endMs: i - 5 });
    assert.equal(t.observationCount, TRACE_OBSERVATIONS_MAX);
    const recorded = t.finish();
    assert.ok(recorded && recorded.observations.every((o) => o.endMs >= o.startMs));
    t.span({ name: "late", startMs: 0, endMs: 1 });
    assert.equal(t.observationCount, TRACE_OBSERVATIONS_MAX);
    assert.equal(t.finish(), null, "finished once");
    const d = new LlmTraceRecorder({ name: "y", tags: [] });
    d.discard();
    d.generation(generationOf({ name: "g", startMs: 0, endMs: 1, messages: [], model: "m", output: null }));
    assert.equal(d.finish(), null);
  });
});

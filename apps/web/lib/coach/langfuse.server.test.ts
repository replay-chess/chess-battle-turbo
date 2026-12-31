// Langfuse tracing of the coach (docs/decisions.md "Langfuse"; lib/coach/langfuse.server.ts):
//   (a) with no keys (or the mock provider) nothing is initialised and the pipeline behaves identically;
//   (b) with a sink, a chat answer yields ONE trace with its generation and tool observations and the trace attributes;
//   (c) a tracing failure never fails the answer;
//   (d) the real SDK path: one OTLP request to LANGFUSE_BASE_URL, no global tracer provider registered, Sentry's spans
//       still recorded, and an unreachable host costs at most the flush limit.
import assert from "node:assert/strict";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { after, afterEach, describe, it } from "node:test";
import { gunzipSync } from "node:zlib";
import { LANGFUSE_FLUSH_TIMEOUT_MS, type PreparedTrace } from "@repo/contracts/internal/llm-trace";
import { ZERO_USAGE } from "@repo/contracts/internal/openrouter";
import { setRouteDeps } from "../api/context";
import type { EngineClient, EngineResult } from "./engine-client";
import { serveHint } from "./hint.server";
import { coachTraceConfig, coachTracingLoads, resetCoachTracingForTests, sendCoachTrace, setCoachTraceSink, startCoachTrace, tracedEngine, tracedLlm } from "./langfuse.server";
import { createLlmStream, LlmError, type LlmEvent, type LlmFinal, type LlmProvider, type LlmRequest } from "./llm/types";

const FEN = "r2r2k1/p1q2pp1/2p2n1p/5b2/8/1PNNP1bP/P1P1B1P1/R2Q1RK1 w - - 1 19";
const KEYS = { LANGFUSE_PUBLIC_KEY: "pk-lf-test", LANGFUSE_SECRET_KEY: "sk-lf-test", COACH_LLM_PROVIDER: "openrouter" };
const TRACE_ENV = ["LANGFUSE_PUBLIC_KEY", "LANGFUSE_SECRET_KEY", "LANGFUSE_BASE_URL", "LANGFUSE_SAMPLE_RATE", "LANGFUSE_TRACING", "COACH_LLM_PROVIDER", "NEXT_PUBLIC_APP_ENV", "APP_ENV", "NEXT_PUBLIC_BUILD_ID"] as const;

function withEnv(values: Record<string, string>): () => void {
  const saved = Object.fromEntries(TRACE_ENV.map((k) => [k, process.env[k]]));
  for (const k of TRACE_ENV) delete process.env[k];
  Object.assign(process.env, values);
  resetCoachTracingForTests();
  return () => {
    for (const k of TRACE_ENV) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    resetCoachTracingForTests();
  };
}

function finalOf(over: Partial<LlmFinal> = {}): LlmFinal {
  return {
    provider: "openrouter",
    model: "vendor-a/chat-model",
    requestedModel: "vendor-a/chat-model",
    text: '{"items":[{"claim":"c1"}]}',
    refusal: null,
    toolCalls: [],
    message: { role: "assistant", content: '{"items":[{"claim":"c1"}]}' },
    stop: "end_turn",
    nativeFinishReason: "stop",
    refusalCategory: null,
    usage: { ...ZERO_USAGE, promptTokens: 1200, completionTokens: 60, cacheReadTokens: 1000, costUsd: 0.00031, estimated: false },
    cost: { microUsd: 310, source: "usage" },
    capabilityFallbacks: [],
    attempts: 1,
    generationId: "gen-abc",
    firstTokenMs: 40,
    latencyMs: 90,
    ...over,
  };
}

/** A provider like the real ones: `stream` emits text events then resolves `final()`; `complete` resolves it. */
function fakeLlm(answer: () => LlmFinal | Error, name: LlmProvider["name"] = "openrouter"): LlmProvider & { calls: LlmRequest[] } {
  const calls: LlmRequest[] = [];
  return {
    name,
    calls,
    stream(req) {
      calls.push(req);
      return createLlmStream(async (emit) => {
        const a = answer();
        if (a instanceof Error) throw a;
        emit({ type: "text", delta: a.text });
        emit({ type: "stop", reason: a.stop, nativeReason: a.nativeFinishReason, category: null });
        return a;
      }, req.signal);
    },
    async complete(req) {
      calls.push(req);
      const a = answer();
      if (a instanceof Error) throw a;
      return a;
    },
  };
}

const engineOk: EngineResult = { ok: true, ms: 12, result: { fen: FEN, nodes: 100_000, depth: 18, cached: false, ms: 11, lines: [{ cp: 270, mate: null, pvUci: ["f1f5", "g3h2", "g1h1"] }] } };
const fakeEngine = (res: EngineResult = engineOk): EngineClient & { calls: number } => {
  const fn: EngineClient & { calls: number } = Object.assign(
    async (): Promise<EngineResult> => {
      fn.calls += 1;
      return res;
    },
    { calls: 0 },
  );
  return fn;
};

/** What the ask pipeline does with a trace: an engine search, one streamed model call, the outcome sent in after(). */
async function chatAnswer(llm: LlmProvider, engine: EngineClient, question: string) {
  const trace = startCoachTrace({
    name: "coach-chat",
    tags: ["coach-chat", "scope-game"],
    sessionId: "thr_0123456789abcdef",
    userId: "cuser000000000000000000001",
    rootType: "agent",
    input: { question, kind: "typed", scope: "game", ply: 36 },
    metadata: { request_id: "req-1", prompt_version: 7 },
  });
  const search = await tracedEngine(engine, trace)({ v: 1, fen: FEN, moves: ["f1f5"], multipv: 1, reqId: "whatif-req-1" });
  const traced = tracedLlm(llm, trace, (_req, call) => ({ name: call === 1 ? "answer" : "regenerate", metadata: { attempt: call } }));
  const stream = traced.stream({ purpose: "chat", messages: [{ role: "system", content: "You are the coach." }, { role: "user", content: question }], responseFormat: { name: "coach_answer", schema: {} } });
  const events: LlmEvent[] = [];
  let final: LlmFinal | null = null;
  let error: unknown = null;
  try {
    for await (const ev of stream) events.push(ev);
    final = await stream.final();
  } catch (err) {
    error = err;
  }
  trace?.meta({ verify_1: { shown: 1, accepted: 1, failed_rules: "" } });
  await sendCoachTrace(trace, { output: { status: "complete", sentences: ["19.Rxf5 wins a piece."] }, metadata: { status: "complete", fallback_reason: "none" } });
  return { search, events, final, error, traced: trace !== null };
}

after(async () => (await import("@/lib/sentry/lazy")).resetSentryForTests());

let cleanup: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanup.reverse()) fn();
  cleanup = [];
});

describe("coach tracing: off", () => {
  it("coachTraceConfig is null without both keys, with the kill switch, and for the mock provider", () => {
    assert.equal(coachTraceConfig({}), null);
    assert.equal(coachTraceConfig({ LANGFUSE_PUBLIC_KEY: "pk-lf-test", COACH_LLM_PROVIDER: "openrouter" }), null);
    assert.equal(coachTraceConfig({ ...KEYS, LANGFUSE_TRACING: "off" }), null);
    assert.equal(coachTraceConfig({ ...KEYS, COACH_LLM_PROVIDER: "mock" }), null);
    assert.equal(coachTraceConfig({ LANGFUSE_PUBLIC_KEY: "pk-lf-test", LANGFUSE_SECRET_KEY: "sk-lf-test" }), null, "provider unset outside production = mock");
    const on = coachTraceConfig({ ...KEYS, NEXT_PUBLIC_APP_ENV: "production", NEXT_PUBLIC_BUILD_ID: "abc123" });
    assert.deepEqual(on && { baseUrl: on.baseUrl, environment: on.environment, release: on.release, sampleRate: on.sampleRate }, {
      baseUrl: "https://us.cloud.langfuse.com",
      environment: "production",
      release: "web@abc123",
      sampleRate: 1,
    });
    assert.ok(coachTraceConfig({ LANGFUSE_PUBLIC_KEY: "pk-lf-test", LANGFUSE_SECRET_KEY: "sk-lf-test", NEXT_PUBLIC_APP_ENV: "production" }), "provider unset in production = openrouter");
  });

  it("(a) no keys: no trace, the provider and the engine are returned as they are, the SDK is never loaded, the answer is identical", async () => {
    cleanup.push(withEnv({}));
    assert.equal(startCoachTrace({ name: "coach-chat", tags: [] }), null);
    const llm = fakeLlm(() => finalOf());
    const engine = fakeEngine();
    assert.equal(tracedLlm(llm, null), llm);
    assert.equal(tracedEngine(engine, null), engine);
    const off = await chatAnswer(llm, engine, "Why Rxf5?");
    assert.equal(off.traced, false);
    assert.equal(coachTracingLoads(), 0);

    // The same answer with tracing on (a sink): same events, same result, same calls.
    const got: PreparedTrace[] = [];
    cleanup.push(setCoachTraceSink((t) => void got.push(t)));
    const llm2 = fakeLlm(() => finalOf());
    const engine2 = fakeEngine();
    const on = await chatAnswer(llm2, engine2, "Why Rxf5?");
    assert.equal(on.traced, true);
    assert.deepEqual(on.events, off.events);
    assert.deepEqual(on.final, off.final);
    assert.deepEqual(on.search, off.search);
    assert.deepEqual(llm2.calls, llm.calls);
    assert.equal(engine2.calls, engine.calls);
    assert.equal(got.length, 1);
    assert.equal(coachTracingLoads(), 0, "a sink never loads the SDK either");
  });

  it("keys set but the mock provider answers: the trace is discarded, nothing is sent", async () => {
    cleanup.push(withEnv(KEYS));
    const trace = startCoachTrace({ name: "coach-chat", tags: [] });
    assert.ok(trace, "keys + openrouter: recording");
    const mock = fakeLlm(() => finalOf({ provider: "mock" }), "mock");
    assert.equal(tracedLlm(mock, trace), mock, "the mock is not wrapped");
    await sendCoachTrace(trace, {});
    assert.equal(coachTracingLoads(), 0);
  });

  it("LANGFUSE_SAMPLE_RATE: a trace outside the sample is not recorded", () => {
    cleanup.push(withEnv({ ...KEYS, LANGFUSE_SAMPLE_RATE: "0.25" }));
    assert.equal(startCoachTrace({ name: "coach-chat", tags: [] }, () => 0.25), null);
    assert.ok(startCoachTrace({ name: "coach-chat", tags: [] }, () => 0.2499));
  });
});

describe("coach tracing: a chat answer", () => {
  it("(b) one trace: agent root, a tool observation for the engine search, a generation for the model call, the trace attributes", async () => {
    const got: PreparedTrace[] = [];
    cleanup.push(setCoachTraceSink((t) => void got.push(t)));
    const out = await chatAnswer(fakeLlm(() => finalOf()), fakeEngine(), "Why Rxf5? My mail is me@example.com");
    assert.equal(out.error, null);
    assert.equal(got.length, 1);
    const t = got[0]!;
    assert.equal(t.traceAttributes["session.id"], "thr_0123456789abcdef");
    assert.equal(t.traceAttributes["user.id"], "cuser000000000000000000001");
    assert.equal(t.traceAttributes["langfuse.trace.name"], "coach-chat");
    assert.deepEqual(t.traceAttributes["langfuse.trace.tags"], ["coach-chat", "scope-game"]);
    assert.equal(t.traceAttributes["langfuse.trace.metadata.request_id"], "req-1");
    assert.equal(t.traceAttributes["langfuse.trace.metadata.status"], "complete");
    assert.deepEqual(t.observations.map((o) => [o.parent, o.asType, o.name]), [
      [null, "agent", "coach-chat"],
      [0, "tool", "engine.whatif"],
      [0, "generation", "answer"],
    ]);
    const [root, tool, gen] = t.observations;
    assert.deepEqual(root!.attributes.input, { question: "Why Rxf5? My mail is [email]", kind: "typed", scope: "game", ply: 36 });
    assert.deepEqual(root!.attributes.output, { status: "complete", sentences: ["19.Rxf5 wins a piece."] });
    assert.deepEqual((root!.attributes.metadata as Record<string, unknown>).verify_1, { shown: 1, accepted: 1, failed_rules: "" });
    assert.deepEqual(tool!.attributes.input, { fen: FEN, moves: ["f1f5"], multipv: 1 });
    assert.deepEqual(tool!.attributes.output, { ok: true, depth: 18, nodes: 100_000, cached: false, lines: [{ pv: "f1f5 g3h2 g1h1", cp: 270 }] });
    assert.ok(tool!.endTime.getTime() >= tool!.startTime.getTime());
    assert.equal(gen!.attributes.model, "vendor-a/chat-model");
    assert.deepEqual(gen!.attributes.input, [
      { role: "system", content: "You are the coach." },
      { role: "user", content: "Why Rxf5? My mail is [email]" },
    ]);
    assert.deepEqual(gen!.attributes.output, { role: "assistant", content: '{"items":[{"claim":"c1"}]}' });
    assert.deepEqual(gen!.attributes.usageDetails, { input: 200, output: 60, total: 1260, input_cached_tokens: 1000 });
    assert.deepEqual(gen!.attributes.costDetails, { total: 0.00031 });
    assert.ok(gen!.attributes.completionStartTime instanceof Date);
    assert.deepEqual(gen!.attributes.modelParameters, { purpose: "chat", response_format: "coach_answer" });
    const meta = gen!.attributes.metadata as Record<string, unknown>;
    assert.equal(meta.attempt, 1);
    assert.equal(meta.openrouter_generation_id, "gen-abc");
    assert.equal(meta.cost_source, "usage");
    assert.equal(meta.stop, "end_turn");
    // No key, e-mail address or Clerk id anywhere in what would leave the process.
    assert.doesNotMatch(JSON.stringify(t), /example\.com|user_[A-Za-z0-9]{10}|sk-lf|pk-lf/);
  });

  it("a failed model call is an ERROR generation with what it spent; the error still reaches the pipeline", async () => {
    const got: PreparedTrace[] = [];
    cleanup.push(setCoachTraceSink((t) => void got.push(t)));
    const spent = { usage: { ...ZERO_USAGE, promptTokens: 900, completionTokens: 10, estimated: true }, model: "vendor-a/chat-model", cost: { microUsd: 50, source: "price" as const } };
    const failure = new LlmError({ kind: "upstream", status: 502, retryable: true, capability: null, moderated: false, message: "bad gateway" }, { beforeFirstByte: false, attempts: 3, spent });
    const out = await chatAnswer(fakeLlm(() => failure), fakeEngine({ ok: false, reason: "unavailable", ms: 3 }), "Why Rxf5?");
    assert.equal(out.error, failure);
    const [, tool, gen] = got[0]!.observations;
    assert.equal(tool!.attributes.level, "WARNING");
    assert.deepEqual(tool!.attributes.output, { ok: false, reason: "unavailable" });
    assert.equal(gen!.attributes.level, "ERROR");
    assert.equal(gen!.attributes.statusMessage, "upstream (502)");
    assert.equal(gen!.attributes.model, "vendor-a/chat-model");
    assert.deepEqual(gen!.attributes.costDetails, { total: 0.00005 });
  });

  it("an answer with no model call and no engine search (stored, reused, a code answer) sends nothing", async () => {
    const got: PreparedTrace[] = [];
    cleanup.push(setCoachTraceSink((t) => void got.push(t)));
    const trace = startCoachTrace({ name: "coach-chat", tags: ["coach-chat"] });
    await sendCoachTrace(trace, { output: { status: "complete" } });
    assert.deepEqual(got, []);
  });

  it("a hint: the wording call is the whole trace (one generation), the served hint is unchanged", async () => {
    cleanup.push(setRouteDeps({ dataCache: (fn) => async () => fn() }));
    const hint = { fen: FEN, bestUci: "f1f5", pv: [], level: 2 as const };
    const llm = () => fakeLlm(() => finalOf({ model: "vendor-a/text-model", text: JSON.stringify({ text: "Look at the rook on f1 and the bishop on f5." }) }));
    const plain = await serveHint(hint, { llm: true, deps: { llm: async () => llm() } });

    const got: PreparedTrace[] = [];
    cleanup.push(setCoachTraceSink((t) => void got.push(t)));
    const trace = startCoachTrace({ name: "coach-hint", tags: ["coach-hint"], userId: "cuser000000000000000000001", flatten: true, input: hint });
    const served = await serveHint(hint, { llm: true, deps: { llm: async () => llm() }, trace });
    await sendCoachTrace(trace, { output: { text: served.response.text }, metadata: { source: served.source, cached: served.cached } });
    assert.deepEqual(served, plain);
    assert.equal(got.length, 1);
    assert.deepEqual(got[0]!.observations.map((o) => [o.parent, o.asType, o.name]), [[null, "generation", "hint-wording"]]);
    assert.equal(got[0]!.observations[0]!.attributes.model, "vendor-a/text-model");
    assert.deepEqual(got[0]!.traceAttributes["langfuse.trace.tags"], ["coach-hint"]);
    assert.equal(got[0]!.traceAttributes["session.id"], undefined);
  });
});

describe("coach tracing: failures stay inside", () => {
  it("(c) a sink that throws, a label that throws and unreadable input: the answer is the same and nothing is thrown", async () => {
    cleanup.push(
      setCoachTraceSink(() => {
        throw new Error("langfuse is down");
      }),
    );
    const out = await chatAnswer(fakeLlm(() => finalOf()), fakeEngine(), "Why Rxf5?");
    assert.equal(out.error, null);
    assert.equal(out.final?.text, '{"items":[{"claim":"c1"}]}');
    assert.deepEqual(out.search, engineOk);

    const trace = startCoachTrace({ name: "coach-chat", tags: [], input: { get boom(): string { throw new Error("no"); } } });
    const traced = tracedLlm(fakeLlm(() => finalOf()), trace, () => {
      throw new Error("label");
    });
    assert.equal((await traced.complete({ purpose: "text", messages: [] })).model, "vendor-a/chat-model");
    await assert.doesNotReject(sendCoachTrace(trace, {}));
    await assert.doesNotReject(sendCoachTrace(trace, {}), "a second send is a no-op");
    await assert.doesNotReject(sendCoachTrace(null, {}));
  });

  it("an async sink that rejects does not reject the send", async () => {
    cleanup.push(setCoachTraceSink(async () => Promise.reject(new Error("503"))));
    const trace = startCoachTrace({ name: "coach-chat", tags: [] });
    trace?.tool({ name: "engine.fresh", startMs: 1, endMs: 2 });
    await assert.doesNotReject(sendCoachTrace(trace, {}));
  });
});

// ── (d) the real SDK ─────────────────────────────────────────────────────────────────────────────────────────────
type Otlp = { resourceSpans: { scopeSpans: { scope: { name: string }; spans: OtlpSpan[] }[] }[] };
type OtlpSpan = { traceId: string; spanId: string; parentSpanId?: string; name: string; attributes: { key: string; value: Record<string, unknown> }[] };

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks)));
  });
}

async function fakeLangfuse() {
  const requests: { path: string; auth: string | undefined; body: Otlp }[] = [];
  const server = createServer((req, res) => {
    void readBody(req).then((raw) => {
      const body = req.headers["content-encoding"] === "gzip" ? gunzipSync(raw) : raw;
      requests.push({ path: req.url ?? "", auth: req.headers.authorization, body: JSON.parse(body.toString("utf8")) as Otlp });
      res.writeHead(200, { "content-type": "application/json" }).end("{}");
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { requests, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

const attr = (s: OtlpSpan, key: string): unknown => {
  const v = s.attributes.find((a) => a.key === key)?.value;
  return v && ("stringValue" in v ? v.stringValue : "arrayValue" in v ? (v.arrayValue as { values: { stringValue: string }[] }).values.map((x) => x.stringValue) : v);
};

describe("coach tracing: the Langfuse SDK next to Sentry", () => {
  it("(d) exports one OTLP request with the trace; Sentry keeps the global tracer provider and still records its spans", async () => {
    const mod = await import("@sentry/nextjs");
    // (tsx loads the CommonJS server build: the whole SDK is on `default`.)
    const Sentry = ((mod as unknown as { default?: typeof mod }).default ?? mod) as typeof mod;
    const { trace: otelTrace } = await import("@opentelemetry/api");
    const transactions: { transaction?: string; spans?: { description?: string }[]; contexts?: { trace?: { trace_id?: string } } }[] = [];
    Sentry.init({
      dsn: "https://public@sentry.invalid/1",
      tracesSampleRate: 1,
      beforeSendTransaction: (event) => {
        transactions.push(event);
        return null;
      },
    });
    const providerBefore = otelTrace.getTracerProvider();
    const tracerBefore = otelTrace.getTracer("probe");

    const lf = await fakeLangfuse();
    cleanup.push(() => void lf.close());
    cleanup.push(withEnv({ ...KEYS, LANGFUSE_BASE_URL: lf.url, NEXT_PUBLIC_APP_ENV: "dev", NEXT_PUBLIC_BUILD_ID: "build123" }));

    let sentryTraceId = "";
    await Sentry.startSpan({ name: "coach.request", op: "coach" }, async (span) => {
      sentryTraceId = span.spanContext().traceId;
      const { loadSentry } = await import("@/lib/sentry/lazy");
      const savedDsn = process.env.NEXT_PUBLIC_SENTRY_DSN;
      process.env.NEXT_PUBLIC_SENTRY_DSN = "https://public@sentry.invalid/1";
      await loadSentry(async () => Sentry);
      if (savedDsn === undefined) delete process.env.NEXT_PUBLIC_SENTRY_DSN;
      else process.env.NEXT_PUBLIC_SENTRY_DSN = savedDsn;
      // Inside an active Sentry span, as in the route: the Langfuse spans must not become its children.
      await Sentry.startSpan({ name: "llm.stream", op: "llm" }, () => chatAnswer(fakeLlm(() => finalOf()), fakeEngine(), "Why Rxf5?"));
    });
    await Sentry.flush(2_000);

    assert.equal(coachTracingLoads(), 1);
    assert.equal(lf.requests.length, 1, "one HTTP request for the whole trace");
    const req = lf.requests[0]!;
    assert.equal(req.path, "/api/public/otel/v1/traces");
    assert.equal(req.auth, `Basic ${Buffer.from("pk-lf-test:sk-lf-test").toString("base64")}`);
    const spans = req.body.resourceSpans.flatMap((r) => r.scopeSpans.flatMap((s) => s.spans));
    assert.deepEqual(spans.map((s) => s.name).sort(), ["answer", "coach-chat", "engine.whatif"]);
    const root = spans.find((s) => s.name === "coach-chat")!;
    assert.ok(!root.parentSpanId, "the root has no parent: not a child of the Sentry span");
    assert.notEqual(root.traceId, sentryTraceId, "its own trace, not Sentry's");
    for (const s of spans) {
      assert.equal(s.traceId, root.traceId);
      if (s !== root) assert.equal(s.parentSpanId, root.spanId);
      assert.equal(attr(s, "session.id"), "thr_0123456789abcdef");
      assert.equal(attr(s, "user.id"), "cuser000000000000000000001");
      assert.deepEqual(attr(s, "langfuse.trace.tags"), ["coach-chat", "scope-game"]);
      assert.equal(attr(s, "langfuse.environment"), "dev");
      assert.equal(attr(s, "langfuse.release"), "web@build123");
    }
    assert.equal(attr(root, "langfuse.trace.metadata.sentry_trace_id"), sentryTraceId, "the Sentry trace id is on the Langfuse trace");
    assert.equal(attr(root, "langfuse.observation.type"), "agent");
    const gen = spans.find((s) => s.name === "answer")!;
    assert.equal(attr(gen, "langfuse.observation.type"), "generation");
    assert.equal(attr(gen, "langfuse.observation.model.name"), "vendor-a/chat-model");
    assert.match(String(attr(gen, "langfuse.observation.input")), /You are the coach\./);
    assert.match(String(attr(gen, "langfuse.observation.usage_details")), /"input_cached_tokens":1000/);
    assert.match(String(attr(gen, "langfuse.observation.cost_details")), /"total":0\.00031/);
    assert.equal(attr(spans.find((s) => s.name === "engine.whatif")!, "langfuse.observation.type"), "tool");

    // Sentry: still the global provider, and its transaction has its own spans and none of Langfuse's.
    assert.equal(otelTrace.getTracerProvider(), providerBefore);
    assert.equal(otelTrace.getTracer("probe"), tracerBefore);
    const tx = transactions.find((t) => t.transaction === "coach.request");
    assert.ok(tx, "the Sentry transaction was recorded");
    assert.equal(tx.contexts?.trace?.trace_id, sentryTraceId);
    const names = (tx.spans ?? []).map((s) => s.description);
    assert.ok(names.includes("llm.stream"), "Sentry's child span is there");
    for (const n of ["coach-chat", "answer", "engine.whatif"]) assert.ok(!names.includes(n), `${n} did not leak into Sentry`);
    await Sentry.close(1_000);
  });

  it("an unreachable Langfuse host: the send resolves within the flush limit and nothing is thrown", async () => {
    // (A closed loopback port: the connection is refused at once.)
    const lf = await fakeLangfuse();
    await lf.close();
    cleanup.push(withEnv({ ...KEYS, LANGFUSE_BASE_URL: lf.url }));
    const started = performance.now();
    const out = await chatAnswer(fakeLlm(() => finalOf()), fakeEngine(), "Why Rxf5?");
    assert.equal(out.error, null);
    assert.ok(performance.now() - started < LANGFUSE_FLUSH_TIMEOUT_MS + 1_500);
  });
});

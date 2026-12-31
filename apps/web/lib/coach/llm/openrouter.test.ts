// The OpenRouter client against the local OpenRouter fake (e2e/mocks/openrouter-server.ts, recorded-shape fixtures):
// streaming text with keep-alives, usage with and without cost, parallel tool calls, a mid-stream error, 429 / 402 /
// 503 / 401 / 403, capability errors (retry without tools / response_format / reasoning), refusals, max_tokens,
// fallback models, the non-streaming path and abort (prompt close, partial usage kept). Model names are local
// placeholders (no OpenRouter id is written in code or tests).
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import * as nodeModule from "node:module";
import { after, before, beforeEach, describe, it } from "node:test";
import { CapabilityMap, ChatRequest, UNKNOWN_MODEL_PRICE } from "@repo/contracts/internal/openrouter";

const STUB = "data:text/javascript,export%20%7B%7D";
nodeModule.registerHooks({
  resolve: (specifier, context, next) => (specifier === "server-only" ? { url: STUB, shortCircuit: true } : next(specifier, context)),
});

const { createOpenRouterProvider } = await import("./openrouter");
const { cachedText, LlmConfigError, LlmError } = await import("./types");
const { createOpenRouterFake } = await import("../../../e2e/mocks/openrouter-server");
const { openrouterFakeAt } = await import("../../../e2e/mocks/openrouter-client");
type LlmEvent = import("./types").LlmEvent;
type LlmRequest = import("./types").LlmRequest;
type OpenRouterSettings = import("./types").OpenRouterSettings;

const CHAT = "local-fake/chat-a";
const TEXT = "local-fake/text-a";
const BACKUP = "local-fake/chat-b";
const QUESTION = "Why was 19.Qd2 a miss?";

const fake = createOpenRouterFake();
let base = "";
let ctl: ReturnType<typeof openrouterFakeAt>;

before(async () => {
  await new Promise<void>((resolve) => fake.server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(fake.server.address() as AddressInfo).port}`;
  ctl = openrouterFakeAt(base);
});
after(() => {
  fake.server.closeAllConnections();
  fake.server.close();
});
beforeEach(async () => {
  await ctl.reset();
  await ctl.config({ chunkDelayMs: 1 });
});

function settings(over: Partial<OpenRouterSettings> = {}): OpenRouterSettings {
  return {
    apiKey: "sk-or-test-placeholder",
    baseUrl: `${base}/api/v1`,
    chatModel: CHAT,
    textModel: TEXT,
    chatFallbackModels: [],
    textFallbackModels: [],
    providerPrefs: null,
    prices: null,
    promptCache: true,
    systemCacheTtl: "5m",
    effort: "low",
    textEffort: "low",
    maxTokens: 1500,
    timeoutMs: 10_000,
    ...over,
  };
}

function client(over: Partial<OpenRouterSettings> = {}) {
  const sleeps: number[] = [];
  const caps = new CapabilityMap();
  const llm = createOpenRouterProvider(settings(over), {
    capabilities: caps,
    sleep: async (ms) => {
      sleeps.push(ms);
    },
  });
  return { llm, sleeps, caps };
}

const TOOLS: NonNullable<LlmRequest["tools"]> = [
  { type: "function", function: { name: "analyse_position", description: "Engine lines", parameters: { type: "object", properties: { fen: { type: "string" }, multipv: { type: "integer" } }, required: ["fen", "multipv"], additionalProperties: false }, strict: true } },
  { type: "function", function: { name: "square_facts", description: "Attackers and defenders", parameters: { type: "object", properties: { fen: { type: "string" }, squares: { type: "array", items: { type: "string" } } }, required: ["fen", "squares"], additionalProperties: false }, strict: true } },
];

function request(over: Partial<LlmRequest> = {}): LlmRequest {
  return {
    purpose: "chat",
    messages: [
      { role: "system", content: [cachedText("You coach a club player. RC-CANARY-1a2b3c4d")] },
      { role: "user", content: [cachedText('{"facts":"G-01 after 18…Bg3"}'), { type: "text", text: QUESTION }] },
    ],
    hints: { chipKey: "why_marked", fault: "refusal" },
    ...over,
  };
}

async function drain(stream: AsyncIterable<LlmEvent>): Promise<LlmEvent[]> {
  const events: LlmEvent[] = [];
  for await (const ev of stream) events.push(ev);
  return events;
}

const textOf = (events: LlmEvent[]) => events.filter((e) => e.type === "text").map((e) => (e as { delta: string }).delta).join("");

describe("OpenRouter client: streaming", () => {
  it("streams text past keep-alive comments; usage with cost; the request is a valid OpenRouter body with no hints on the wire", async () => {
    await ctl.scenario("text-stream");
    await ctl.model(CHAT, { price: { prompt: 2, completion: 10 } });
    const { llm } = client();
    const stream = llm.stream(request());
    const events = await drain(stream);
    const final = await stream.final();
    assert.match(textOf(events), /^Qd2 doesn’t lose anything by itself, but it lets Rxf5 pass\. .*about −0\.6\.$/);
    assert.equal(final.text, textOf(events));
    assert.equal(final.stop, "end_turn");
    assert.equal(final.model, CHAT);
    assert.deepEqual([final.usage.promptTokens, final.usage.completionTokens, final.usage.cacheReadTokens, final.usage.estimated], [2431, 74, 2048, false]);
    // 2431 × 2 + 74 × 10 = 5602 µUSD, reported by OpenRouter as usage.cost
    assert.deepEqual(final.cost, { microUsd: 5602, source: "usage" });
    assert.ok(final.generationId?.startsWith("gen-"));
    assert.ok(final.firstTokenMs !== null && final.firstTokenMs >= 0);
    const types = events.map((e) => e.type);
    assert.deepEqual(types.slice(-2), ["usage", "stop"]);
    const { requests } = await ctl.state();
    assert.equal(requests.length, 1);
    const sent = requests[0]!.body;
    assert.equal(ChatRequest.safeParse(sent).success, true);
    assert.equal(sent.stream, true);
    assert.equal(sent.model, CHAT);
    assert.equal(sent.max_tokens, 1500);
    assert.ok(!JSON.stringify(sent).includes("hints") && !JSON.stringify(sent).includes("refusal"));
    assert.ok(JSON.stringify(sent).includes('"cache_control":{"type":"ephemeral"}'));
    assert.deepEqual(sent.reasoning, { effort: "low" }, "FIX-C D: the effort is always explicit");
  });

  it("usage without cost is priced from the env price table; without a price at the conservative price (unknown, never free)", async () => {
    await ctl.scenario("text-no-cost", { times: 2 });
    const priced = client({ prices: { [CHAT]: { prompt: 2, completion: 10 } } });
    const a = await priced.llm.stream(request()).final();
    assert.equal(a.usage.costUsd, null);
    assert.deepEqual(a.cost, { microUsd: 1980 * 2 + 52 * 10, source: "price" });
    const unpriced = client();
    const b = await unpriced.llm.stream(request()).final();
    assert.deepEqual(b.cost, { microUsd: 1980 * UNKNOWN_MODEL_PRICE.prompt + 52 * UNKNOWN_MODEL_PRICE.completion, source: "unknown" });
    assert.equal(b.nativeFinishReason, "end_turn");
  });

  it("parallel tool calls: fragments are joined per index; the assistant turn is ready to append unchanged", async () => {
    await ctl.scenario("tool-calls-parallel");
    const { llm } = client();
    const stream = llm.stream(request({ tools: TOOLS }));
    const events = await drain(stream);
    const final = await stream.final();
    const calls = events.filter((e) => e.type === "tool_call");
    assert.equal(calls.length, 2);
    assert.equal(final.stop, "tool_calls");
    assert.deepEqual(
      final.toolCalls.map((c) => [c.id, c.name]),
      [
        ["call_0_analyse", "analyse_position"],
        ["call_1_squares", "square_facts"],
      ],
    );
    assert.deepEqual(final.toolCalls[0]!.input, { fen: "r2r2k1/p1q2pp1/2p2n1p/5b2/8/1PNNP1bP/P1P1B1P1/R2Q1RK1 w - - 1 19", multipv: 2 });
    assert.deepEqual((final.toolCalls[1]!.input as { squares: string[] }).squares, ["f5", "g3"]);
    assert.equal(final.message.content, null);
    assert.equal(final.message.tool_calls?.length, 2);
    // The next round: the turn appended unchanged + one tool message per call is a valid request.
    const next: ChatRequest = {
      model: CHAT,
      messages: [...request().messages, final.message, ...final.toolCalls.map((c) => ({ role: "tool" as const, tool_call_id: c.id, content: "+2.7" }))],
      tools: TOOLS,
    };
    assert.equal(ChatRequest.safeParse(next).success, true);
    const sent = (await ctl.state()).requests[0]!.body;
    assert.deepEqual([sent.tool_choice, sent.parallel_tool_calls, (sent.provider as { require_parameters?: boolean }).require_parameters], ["auto", true, true]);
  });

  it("a mid-stream error after text: the text events stay delivered, then an upstream LlmError (not before the first byte, not retried)", async () => {
    await ctl.scenario("mid-stream-error");
    const { llm, sleeps } = client();
    const seen: LlmEvent[] = [];
    await assert.rejects(
      (async () => {
        for await (const ev of llm.stream(request())) seen.push(ev);
      })(),
      (err: unknown) => {
        if (!(err instanceof LlmError && err.kind === "upstream" && err.status === 502 && err.beforeFirstByte === false)) return false;
        // FIX-3 M1: what the failed call still cost travels with the error (estimated: prompt and the text read).
        assert.ok(err.spent, "spent");
        assert.ok(err.spent.usage.promptTokens > 0, "the prompt was billed");
        assert.ok(err.spent.usage.completionTokens > 0, "the text read was billed");
        assert.ok(err.spent.cost.microUsd > 0, "priced (never free)");
        return true;
      },
    );
    assert.equal(textOf(seen), "Qd2 doesn’t lose anything by itself, but");
    assert.deepEqual(sleeps, []);
    assert.equal((await ctl.state()).requests.length, 1);
  });

  it("an error-only 200 stream is a failure before the first byte: retried, then the answer", async () => {
    await ctl.scenario("error-only-stream");
    const { llm, sleeps } = client();
    const final = await llm.stream(request()).final();
    assert.equal(final.attempts, 2);
    assert.deepEqual(sleeps, [300]);
    assert.match(final.text, /Rxf5/);
  });

  it("refusal: stop{refusal} with the native category, no text", async () => {
    await ctl.scenario("refusal");
    const { llm } = client();
    const stream = llm.stream(request());
    const events = await drain(stream);
    const final = await stream.final();
    assert.equal(final.stop, "refusal");
    assert.equal(final.refusal, "I can’t help with that.");
    assert.equal(final.refusalCategory, "refusal");
    assert.equal(textOf(events), "");
    assert.deepEqual(events.at(-1), { type: "stop", reason: "refusal", nativeReason: "refusal", category: "refusal" });
  });

  it("max_tokens: the cut text and stop{max_tokens}", async () => {
    await ctl.scenario("max-tokens");
    const final = await client().llm.stream(request()).final();
    assert.equal(final.stop, "max_tokens");
    assert.match(final.text, /bring the queen$/);
  });
});

describe("OpenRouter client: HTTP errors and retries", () => {
  it("429 with Retry-After 1 s is retried after 1 s, then answers", async () => {
    await ctl.scenario("http-429");
    const { llm, sleeps } = client();
    const final = await llm.stream(request()).final();
    assert.deepEqual(sleeps, [1_000]);
    assert.equal(final.attempts, 2);
  });

  it("429 with a long Retry-After is not retried: rate_limited with retryAfterSec", async () => {
    await ctl.scenario("http-429-long");
    const { llm, sleeps } = client();
    await assert.rejects(llm.stream(request()).final(), (e: unknown) => e instanceof LlmError && e.kind === "rate_limited" && e.retryAfterSec === 30 && e.beforeFirstByte);
    assert.deepEqual(sleeps, []);
  });

  it("503 three times: two retries (300, 900 ms) then upstream; 502 and 408 likewise retry", async () => {
    await ctl.scenario("http-503", { times: 3 });
    const { llm, sleeps } = client();
    await assert.rejects(llm.stream(request()).final(), (e: unknown) => e instanceof LlmError && e.kind === "upstream" && e.status === 503 && e.attempts === 3);
    assert.deepEqual(sleeps, [300, 900]);
    await ctl.scenario("http-502");
    await ctl.scenario("http-408");
    const again = await client().llm.stream(request()).final();
    assert.equal(again.attempts, 3);
  });

  it("402 credits and 401 auth are never retried", async () => {
    await ctl.scenario("http-402");
    await ctl.scenario("http-401");
    const { llm, sleeps } = client();
    await assert.rejects(llm.stream(request()).final(), (e: unknown) => e instanceof LlmError && e.kind === "credits");
    await assert.rejects(llm.stream(request()).final(), (e: unknown) => e instanceof LlmError && e.kind === "auth");
    assert.deepEqual(sleeps, []);
  });

  it("a moderation 403 is a refusal (category moderation), not an outage", async () => {
    await ctl.scenario("http-403-moderation");
    const final = await client().llm.stream(request()).final();
    assert.deepEqual([final.stop, final.refusalCategory, final.text], ["refusal", "moderation", ""]);
  });

  it("the fake's own 401 for a missing key and 400 for an invalid body come back as auth / bad_request", async () => {
    const { llm } = client({ apiKey: "" });
    await assert.rejects(llm.stream(request()).final(), (e: unknown) => e instanceof LlmError && e.kind === "auth");
    const bad = client({ maxTokens: -1 });
    await assert.rejects(bad.llm.stream(request()).final(), (e: unknown) => e instanceof LlmError && e.kind === "bad_request");
  });
});

describe("OpenRouter client: capability fallback", () => {
  it("no tool support: retried once without tools, remembered for the model; the next request skips tools at once", async () => {
    await ctl.model(CHAT, { noTools: true });
    const { llm, caps } = client();
    const first = await llm.stream(request({ tools: TOOLS })).final();
    assert.deepEqual(first.capabilityFallbacks, ["tools"]);
    assert.equal(first.attempts, 2);
    assert.match(first.text, /Rxf5/);
    assert.equal(caps.isOff(CHAT, "tools"), true);
    const second = await llm.stream(request({ tools: TOOLS })).final();
    assert.deepEqual([second.capabilityFallbacks, second.attempts], [["tools"], 1]);
    const bodies = (await ctl.state()).requests.map((r) => r.body);
    assert.deepEqual(
      bodies.map((b) => Boolean(b.tools)),
      [true, false, false],
    );
  });

  it("the fixture's 404 tool error and 400 response_format error drop exactly that capability", async () => {
    await ctl.scenario("capability-tools");
    const a = await client().llm.stream(request({ tools: TOOLS })).final();
    assert.deepEqual(a.capabilityFallbacks, ["tools"]);
    await ctl.scenario("capability-response-format");
    const b = await client().llm.stream(request({ responseFormat: { name: "hint", schema: { type: "object", properties: { text: { type: "string" } } } } })).final();
    assert.deepEqual(b.capabilityFallbacks, ["structured_output"]);
    const retried = (await ctl.state()).requests.at(-1)!.body;
    assert.equal(retried.response_format, undefined);
    assert.match(JSON.stringify(retried.messages), /Reply with one JSON object only/);
  });

  it("'requested parameters' (no name): structured output goes first, then reasoning (FIX-C D); cache markers stay", async () => {
    await ctl.model(CHAT, { noReasoning: true, noStructured: true });
    const final = await client().llm.stream(request({ responseFormat: { name: "hint", schema: { type: "object" } } })).final();
    assert.deepEqual(final.capabilityFallbacks, ["structured_output", "reasoning"]);
    assert.equal(final.attempts, 3);
    assert.equal(final.effort, null);
    const bodies = (await ctl.state()).requests.map((r) => r.body);
    assert.deepEqual((bodies[0]!.reasoning as { effort: string }).effort, "low");
    assert.deepEqual((bodies[1]!.reasoning as { effort: string }).effort, "low", "reasoning outlives structured output");
    assert.equal(bodies[2]!.reasoning, undefined);
    assert.ok(JSON.stringify(bodies[2]).includes("cache_control"));
  });

  it("only structured output missing: reasoning stays on the retried request", async () => {
    await ctl.model(CHAT, { noStructured: true });
    const final = await client().llm.stream(request({ responseFormat: { name: "hint", schema: { type: "object" } } })).final();
    assert.deepEqual([final.capabilityFallbacks, final.attempts, final.effort], [["structured_output"], 2, "low"]);
  });

  it("COACH_PROMPT_CACHE=off strips cache markers without recording a capability fallback", async () => {
    const final = await client({ promptCache: false }).llm.stream(request()).final();
    assert.deepEqual(final.capabilityFallbacks, []);
    assert.ok(!JSON.stringify((await ctl.state()).requests[0]!.body).includes("cache_control"));
  });
});

describe("OpenRouter client: models, purposes, non-streaming", () => {
  it("fallback models: models[] puts the primary first; the served model is reported and priced", async () => {
    await ctl.model(CHAT, { down: true });
    await ctl.model(BACKUP, { omitCost: true });
    const final = await client({ chatFallbackModels: [BACKUP], prices: { [BACKUP]: { prompt: 1, completion: 1 } } }).llm.stream(request()).final();
    assert.equal(final.model, BACKUP);
    assert.equal(final.requestedModel, CHAT);
    assert.equal(final.cost.source, "price");
    assert.deepEqual((await ctl.state()).requests[0]!.body.models, [CHAT, BACKUP]);
  });

  it("purpose text uses COACH_TEXT_MODEL; unset → LlmConfigError", async () => {
    await client().llm.stream(request({ purpose: "text" })).final();
    assert.equal((await ctl.state()).requests[0]!.body.model, TEXT);
    await assert.rejects(client({ textModel: null }).llm.stream(request({ purpose: "text" })).final(), LlmConfigError);
  });

  it("complete(): a non-streaming answer; a 200 carrying only an error is retried", async () => {
    await ctl.scenario("nonstream-error-200");
    await ctl.scenario("json-structured", { content: '{"text":"Look at the f-file."}' });
    const { llm, sleeps } = client();
    const final = await llm.complete(request({ purpose: "text", responseFormat: { name: "hint", schema: { type: "object" } } }));
    assert.equal(final.text, '{"text":"Look at the f-file."}');
    assert.deepEqual([final.attempts, sleeps], [2, [300]]);
    assert.equal((await ctl.state()).requests[1]!.body.stream, false);
    assert.equal(final.usage.cacheReadTokens, 1024);
  });
});

const ABORT_BOUND_MS = 2_000;

describe("OpenRouter client: abort", () => {
  // The fake's `stream-hang` never ends by itself, so any bound proves the abort ends it. The bound is 2 s, not the
  // product's 200 ms: wall-clock budgets stay out of the unit glob on a shared machine (P7-R38, verify-2 TQ F5); the
  // stop latency itself is the `coach.stop_latency_ms` metric and the stop int tests.
  it("abort mid-stream: the stream and the upstream connection close promptly (≤ 2 s; the fake never ends); partial text and estimated usage are kept", async () => {
    await ctl.scenario("stream-hang");
    const { llm } = client();
    const controller = new AbortController();
    const stream = llm.stream(request({ signal: controller.signal }));
    const events: LlmEvent[] = [];
    let abortedAt = 0;
    for await (const ev of stream) {
      events.push(ev);
      if (textOf(events) === "The f-file is open and " && abortedAt === 0) {
        abortedAt = Date.now();
        controller.abort("client");
      }
    }
    const final = await stream.final();
    const endedAt = Date.now();
    assert.ok(endedAt - abortedAt <= ABORT_BOUND_MS, `stream ended ${endedAt - abortedAt} ms after abort`);
    assert.equal(final.stop, "aborted");
    assert.equal(final.text, "The f-file is open and ");
    assert.equal(final.usage.estimated, true);
    assert.ok(final.usage.promptTokens > 0 && final.usage.completionTokens > 0);
    assert.deepEqual(events.at(-1), { type: "stop", reason: "aborted", nativeReason: null, category: null });
    for (let i = 0; i < 200; i += 1) {
      const rec = (await ctl.state()).requests[0]!;
      if (rec.closedAt) {
        assert.equal(rec.aborted, true);
        assert.ok(rec.closedAt - abortedAt <= ABORT_BOUND_MS, `upstream closed ${rec.closedAt - abortedAt} ms after abort`);
        return;
      }
      await new Promise((r) => setTimeout(r, 10));
    }
    assert.fail("the fake never saw the connection close");
  });

  it("stream.abort() and leaving the loop early abort too; an already-aborted signal sends nothing", async () => {
    await ctl.scenario("stream-hang", { times: 2 });
    const { llm } = client();
    const s1 = llm.stream(request());
    for await (const ev of s1) if (ev.type === "text") s1.abort();
    assert.equal((await s1.final()).stop, "aborted");
    const s2 = llm.stream(request());
    for await (const ev of s2) if (ev.type === "text") break;
    assert.equal((await s2.final()).stop, "aborted");
    const done = new AbortController();
    done.abort();
    const before = (await ctl.state()).requests.length;
    const s3 = await llm.stream(request({ signal: done.signal })).final();
    assert.deepEqual([s3.stop, s3.usage.promptTokens, s3.attempts], ["aborted", 0, 0]);
    assert.equal((await ctl.state()).requests.length, before);
  });
});


// FIX-C D: explicit reasoning effort, the per-model effort fallback, the empty-answer retry, reasoning continuity and the
// per-call log line. A scripted fetch (the reply is chosen from the recorded request body), no fake server.
describe("OpenRouter client: reasoning effort (FIX-C D)", () => {
  const A = "test/model-a";
  type Body = { reasoning?: { effort?: string }; messages: { role: string; reasoning_details?: unknown }[]; stream?: boolean };
  const sse = (chunks: unknown[]) =>
    new Response(chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n", { status: 200, headers: { "content-type": "text/event-stream" } });
  const json = (status: number, payload: unknown) => new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });
  const textStream = (text: string) =>
    sse([
      { id: "gen-t", model: A, choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }] },
      { id: "gen-t", model: A, choices: [{ index: 0, delta: { content: "" }, finish_reason: "stop", native_finish_reason: "stop" }], usage: { prompt_tokens: 100, completion_tokens: 10 } },
    ]);
  const reasoningOnly = () =>
    sse([
      { id: "gen-r", model: A, choices: [{ index: 0, delta: { role: "assistant", content: "", reasoning: "thinking" }, finish_reason: null }] },
      { id: "gen-r", model: A, choices: [{ index: 0, delta: { content: "" }, finish_reason: "length", native_finish_reason: "length" }], usage: { prompt_tokens: 100, completion_tokens: 1500, completion_tokens_details: { reasoning_tokens: 1500 } } },
    ]);

  function scripted(reply: (body: Body, n: number) => Response, over: Partial<OpenRouterSettings> = {}, caps = new CapabilityMap()) {
    const bodies: Body[] = [];
    const logs: { message: string; context: Record<string, unknown> }[] = [];
    const llm = createOpenRouterProvider(settings({ chatModel: A, textModel: A, prices: { [A]: { prompt: 1, completion: 1 } }, ...over }), {
      capabilities: caps,
      sleep: async () => undefined,
      log: (message, context) => logs.push({ message, context }),
      fetch: (async (_url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body)) as Body;
        bodies.push(body);
        return reply(body, bodies.length);
      }) as typeof fetch,
    });
    return { llm, bodies, logs, caps };
  }

  const withReasoningTurn = (): LlmRequest["messages"] => [
    ...request().messages,
    { role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function", function: { name: "analyse_position", arguments: "{}" } }], reasoning_details: [{ type: "reasoning.text", text: "r" }] },
    { role: "tool", tool_call_id: "call_1", content: "+0.3" },
  ];

  it("the effort is sent with continuity on and off; text requests use COACH_TEXT_EFFORT; continuity off strips reasoning_details", async () => {
    const jsonAnswer = () => json(200, { id: "gen-j", model: A, choices: [{ index: 0, message: { role: "assistant", content: '{"text":"Look at f5."}' }, finish_reason: "stop" }], usage: { prompt_tokens: 50, completion_tokens: 8 } });
    const { llm, bodies } = scripted((b) => (b.stream ? textStream("Qd2 is fine.") : jsonAnswer()), { effort: "medium", textEffort: "minimal" });
    await llm.stream(request({ reasoningContinuity: true, messages: withReasoningTurn() })).final();
    await llm.stream(request({ reasoningContinuity: false, messages: withReasoningTurn() })).final();
    await llm.stream(request({ messages: withReasoningTurn() })).final();
    await llm.complete(request({ purpose: "text" }));
    assert.deepEqual(bodies.map((b) => b.reasoning), [{ effort: "medium" }, { effort: "medium" }, { effort: "medium" }, { effort: "minimal" }]);
    const kept = (b: Body) => b.messages.some((m) => m.role === "assistant" && m.reasoning_details !== undefined);
    assert.deepEqual(bodies.slice(0, 3).map(kept), [true, false, false], "continuity (the coach-reasoning flag) keeps them; off or unset strips them");
    assert.equal(bodies[3]!.stream, false);
  });

  it("GLM-style 400 on effort none → minimal → low before the first byte; the next request of the process goes straight to low", async () => {
    const rejects = new Set(["none", "minimal"]);
    const reply = (b: Body) =>
      rejects.has(b.reasoning?.effort ?? "") ? json(400, { error: { code: 400, message: `Invalid reasoning effort "${b.reasoning?.effort}" for this model` } }) : textStream("Qd2 is fine.");
    const { llm, bodies, caps, logs } = scripted(reply, { effort: "none" });
    const first = await llm.stream(request()).final();
    assert.equal(first.text, "Qd2 is fine.");
    assert.deepEqual(bodies.map((b) => b.reasoning?.effort), ["none", "minimal", "low"]);
    assert.deepEqual([first.requestedEffort, first.effort, first.attempts], ["none", "low", 3]);
    assert.deepEqual(first.effortFallbacks?.map((f) => `${f.from}>${f.to}:${f.reason}`), ["none>minimal:rejected", "minimal>low:rejected"]);
    assert.equal(caps.isEffortRejected([A], "none"), true);
    const second = await llm.stream(request()).final();
    assert.deepEqual(bodies.slice(3).map((b) => b.reasoning?.effort), ["low"]);
    assert.deepEqual([second.attempts, second.effortFallbacks], [1, [{ from: "none", to: "low", reason: "remembered" }]]);
    assert.equal(logs.at(-1)!.context.effort_sent, "low");
  });

  it("reasoning unsupported → the parameter is dropped and remembered (capability fallback)", async () => {
    const { llm, bodies } = scripted((b) => (b.reasoning ? json(400, { error: { code: 400, message: "Reasoning is not supported by this model" } }) : textStream("Qd2 is fine.")));
    const final = await llm.stream(request()).final();
    assert.deepEqual([final.capabilityFallbacks, final.effort], [["reasoning"], null]);
    assert.deepEqual(bodies.map((b) => Boolean(b.reasoning)), [true, false]);
    await llm.stream(request()).final();
    assert.equal(bodies[2]!.reasoning, undefined, "remembered for the model");
  });

  it("FIX-C round 6: max_tokens with no content: retried once with the budget doubled (no step to an effort the model may reject) before any event; both calls billed", async () => {
    const { llm, bodies, logs } = scripted((_b, n) => (n === 1 ? reasoningOnly() : textStream("Qd2 is fine.")));
    const stream = llm.stream(request());
    const events = await drain(stream);
    const final = await stream.final();
    assert.deepEqual(bodies.map((b) => [b.reasoning?.effort, (b as { max_tokens?: number }).max_tokens]), [["low", 1500], ["low", 3000]]);
    assert.deepEqual(events.map((e) => e.type), ["text", "usage", "stop"], "the empty first answer emitted nothing");
    assert.deepEqual([final.text, final.stop, final.emptyRetry, final.emptyReason, final.effort], ["Qd2 is fine.", "end_turn", true, null, "low"]);
    assert.deepEqual([final.usage.promptTokens, final.usage.completionTokens, final.usage.reasoningTokens], [200, 1510, 1500]);
    assert.deepEqual(final.cost, { microUsd: 1710, source: "price" });
    const line = logs.at(-1)!;
    assert.equal(line.message, "coach.llm_call");
    assert.deepEqual(
      [line.context.requested_model, line.context.served_model, line.context.effort_requested, line.context.effort_sent, line.context.empty_retry, line.context.effort_fallbacks],
      [A, A, "low", "low", true, undefined],
    );
    assert.ok(!JSON.stringify(logs).includes("Qd2"), "no text in the log");
  });

  it("max_tokens with no content twice: stop max_tokens with emptyReason (the pipeline's fallback); a cut answer with text is not retried", async () => {
    const twice = scripted(() => reasoningOnly());
    const final = await twice.llm.stream(request()).final();
    assert.equal(twice.bodies.length, 2, "exactly one retry");
    assert.deepEqual([final.stop, final.text, final.emptyReason, final.emptyRetry], ["max_tokens", "", "max_tokens_no_content", true]);
    assert.equal(twice.logs.at(-1)!.context.empty_reason, "max_tokens_no_content");

    const lowest = scripted(() => reasoningOnly(), { effort: "none" });
    const none = await lowest.llm.stream(request()).final();
    assert.deepEqual([lowest.bodies.length, none.emptyReason, none.emptyRetry], [2, "max_tokens_no_content", true], "nothing under none: the budget retry only");

    await ctl.scenario("max-tokens");
    const cut = await client().llm.stream(request()).final();
    assert.deepEqual([cut.stop, cut.emptyReason, cut.emptyRetry], ["max_tokens", null, false]);
  });

  it("the lowered retry failing before any output: the empty first answer stands, billed, never an error", async () => {
    const { llm } = scripted((_b, n) => (n === 1 ? reasoningOnly() : json(401, { error: { code: 401, message: "No auth" } })));
    const final = await llm.stream(request()).final();
    assert.deepEqual([final.stop, final.emptyReason, final.usage.completionTokens], ["max_tokens", "max_tokens_no_content", 1500]);
  });
});

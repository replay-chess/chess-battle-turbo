// OpenRouter wire contract (phase-07 plan §7.4, §7.10, §8.9; interface-check §0): schemas parse the documented shapes,
// the cost rule (usage.cost first, the env price table second, rounded up), the error classifier, capability
// detection / stripping and the env parsers. Model ids here are placeholders, never real ones (orchestrator rule).
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  addUsage,
  applyKnownCapabilities,
  CapabilityMap,
  capabilitiesFromSupportedParameters,
  capabilitiesUsed,
  capabilityInMessage,
  capabilityToDrop,
  ChatChunk,
  ChatRequest,
  ChatResponse,
  classifyError,
  costMicroUsd,
  DEFAULT_PRICE_KEY,
  UNKNOWN_MODEL_PRICE,
  extractJson,
  jsonOnlyInstruction,
  modelFields,
  normaliseBaseUrl,
  OpenRouterConfigError,
  parseEffort,
  parseModelList,
  parsePositiveInt,
  parsePriceTable,
  parseProviderPrefs,
  parseSwitch,
  priceFor,
  providerFor,
  retryAfterMs,
  retryDelayMs,
  stopReasonOf,
  stripCapability,
  toTokenUsage,
  usdToMicroUsd,
  ZERO_USAGE,
} from "../openrouter";

const M = "vendor-a/chat-model";

const baseRequest = (): ChatRequest => ({
  model: M,
  stream: true,
  messages: [
    { role: "system", content: [{ type: "text", text: "rules", cache_control: { type: "ephemeral", ttl: "5m" } }] },
    { role: "user", content: [{ type: "text", text: "facts", cache_control: { type: "ephemeral" } }, { type: "text", text: "Why was 19.Qd2 a miss?" }] },
  ],
  tools: [{ type: "function", function: { name: "legal_moves", description: "Legal moves", parameters: { type: "object", properties: { fen: { type: "string" } }, required: ["fen"] }, strict: true } }],
  tool_choice: "auto",
  parallel_tool_calls: true,
  reasoning: { effort: "low" },
});

describe("wire schemas", () => {
  it("ChatRequest: our request shape parses; model or models is required; unknown keys are refused", () => {
    assert.equal(ChatRequest.safeParse(baseRequest()).success, true);
    assert.equal(ChatRequest.safeParse({ models: [M, "vendor-b/other"], messages: [{ role: "user", content: "hi" }] }).success, true);
    assert.equal(ChatRequest.safeParse({ messages: [{ role: "user", content: "hi" }] }).success, false);
    assert.equal(ChatRequest.safeParse({ ...baseRequest(), temperature: 0.2 }).success, false);
    assert.equal(ChatRequest.safeParse({ ...baseRequest(), messages: [] }).success, false);
    const withFormat = {
      model: M,
      messages: [{ role: "user", content: "facts" }],
      response_format: { type: "json_schema", json_schema: { name: "review_text", strict: true, schema: { type: "object" } } },
    };
    assert.equal(ChatRequest.safeParse(withFormat).success, true);
  });

  it("ChatRequest: a tool loop's assistant turn (tool_calls, reasoning_details) and tool results parse", () => {
    const req = {
      ...baseRequest(),
      messages: [
        ...baseRequest().messages,
        {
          role: "assistant",
          content: null,
          tool_calls: [{ id: "call_1", type: "function", function: { name: "legal_moves", arguments: '{"fen":"8/8/8/8/8/8/8/K6k w - - 0 1"}' } }],
          reasoning_details: [{ type: "reasoning.text", text: "…" }],
        },
        { role: "tool", tool_call_id: "call_1", content: "Ka2, Kb1, Kb2" },
      ],
    };
    assert.equal(ChatRequest.safeParse(req).success, true);
  });

  it("ChatChunk: content, tool-call fragments, the usage chunk and a mid-stream error parse", () => {
    const content = { id: "gen-1", object: "chat.completion.chunk", created: 1, model: M, provider: "P", choices: [{ index: 0, delta: { role: "assistant", content: "Qd2" }, finish_reason: null, native_finish_reason: null }] };
    assert.equal(ChatChunk.safeParse(content).success, true);
    const tool = { id: "gen-1", choices: [{ index: 0, delta: { tool_calls: [{ index: 1, id: "call_2", type: "function", function: { name: "square_facts", arguments: '{"fe' } }] }, finish_reason: null }] };
    assert.equal(ChatChunk.safeParse(tool).success, true);
    const usage = {
      id: "gen-1",
      choices: [{ index: 0, delta: { content: "" }, finish_reason: "stop", native_finish_reason: "stop" }],
      usage: { prompt_tokens: 2400, completion_tokens: 90, total_tokens: 2490, cost: 0.00123, prompt_tokens_details: { cached_tokens: 2000, cache_write_tokens: 0, audio_tokens: 0 }, completion_tokens_details: { reasoning_tokens: 0 } },
    };
    assert.equal(ChatChunk.safeParse(usage).success, true);
    const error = { id: "gen-1", object: "chat.completion.chunk", error: { code: 502, message: "Provider disconnected unexpectedly" }, choices: [{ index: 0, delta: { content: "" }, finish_reason: "error" }] };
    assert.equal(ChatChunk.safeParse(error).success, true);
  });

  it("ChatResponse: a non-streaming answer and a 200 carrying only an error parse", () => {
    const ok = { id: "gen-2", model: M, choices: [{ index: 0, message: { role: "assistant", content: '{"a":1}', refusal: null }, finish_reason: "stop" }], usage: { prompt_tokens: 10, completion_tokens: 5 } };
    assert.equal(ChatResponse.safeParse(ok).success, true);
    assert.equal(ChatResponse.safeParse({ error: { code: 502, message: "Provider returned error", metadata: { provider_name: "P" } } }).success, true);
  });
});

describe("usage and cost", () => {
  it("toTokenUsage maps the wire names; a missing cost stays null", () => {
    const u = toTokenUsage({ prompt_tokens: 100, completion_tokens: 20, cost: 0.0005, prompt_tokens_details: { cached_tokens: 60, cache_write_tokens: 10 }, completion_tokens_details: { reasoning_tokens: 7 } });
    assert.deepEqual(u, { promptTokens: 100, completionTokens: 20, cacheReadTokens: 60, cacheWriteTokens: 10, reasoningTokens: 7, costUsd: 0.0005 });
    assert.equal(toTokenUsage({ prompt_tokens: 1, completion_tokens: 1 }).costUsd, null);
    assert.equal(toTokenUsage({ prompt_tokens: 1, completion_tokens: 1, cost: null, prompt_tokens_details: null }).cacheReadTokens, 0);
    assert.deepEqual(toTokenUsage(null), ZERO_USAGE);
  });

  it("usdToMicroUsd rounds up without float noise", () => {
    assert.equal(usdToMicroUsd(0.000123), 123);
    assert.equal(usdToMicroUsd(0.0001231), 124);
    assert.equal(usdToMicroUsd(0.1 + 0.2), 300_000);
    assert.equal(usdToMicroUsd(0), 0);
    assert.equal(usdToMicroUsd(Number.NaN), 0);
  });

  it("costMicroUsd: usage.cost wins over the price table", () => {
    const usage = { ...ZERO_USAGE, promptTokens: 1000, completionTokens: 100, costUsd: 0.0021 };
    assert.deepEqual(costMicroUsd(usage, M, { [M]: { prompt: 100, completion: 100 } }), { microUsd: 2100, source: "usage" });
  });

  it("costMicroUsd: the price fallback prices uncached prompt, cache reads, cache writes and completion (hand-computed)", () => {
    const usage = { ...ZERO_USAGE, promptTokens: 2400, cacheReadTokens: 2000, cacheWriteTokens: 100, completionTokens: 90 };
    // uncached 300 × 2.00 + reads 2000 × 0.20 + writes 100 × 2.50 + completion 90 × 10.00 = 600 + 400 + 250 + 900
    const prices = { [M]: { prompt: 2, completion: 10, cacheRead: 0.2, cacheWrite: 2.5 } };
    assert.deepEqual(costMicroUsd(usage, M, prices), { microUsd: 2150, source: "price" });
    // No cache prices: reads and writes at the prompt price; fractional µUSD round up.
    assert.deepEqual(costMicroUsd({ ...ZERO_USAGE, promptTokens: 3, completionTokens: 1 }, M, { [M]: { prompt: 0.1, completion: 0.5 } }), { microUsd: 1, source: "price" });
  });

  it("costMicroUsd: a :variant id falls back to its base price, then to the \"*\" entry; nothing known → the conservative price, unknown (never free)", () => {
    assert.ok(priceFor(`${M}:floor`, { [M]: { prompt: 1, completion: 1 } }));
    assert.deepEqual(priceFor("vendor-z/none", { [M]: { prompt: 1, completion: 1 }, [DEFAULT_PRICE_KEY]: { prompt: 3, completion: 9 } }), { prompt: 3, completion: 9 });
    const tokens = { ...ZERO_USAGE, promptTokens: 1000, completionTokens: 100 };
    const conservative = 1000 * UNKNOWN_MODEL_PRICE.prompt + 100 * UNKNOWN_MODEL_PRICE.completion;
    assert.ok(conservative > 0);
    assert.deepEqual(costMicroUsd(tokens, "vendor-z/none", null), { microUsd: conservative, source: "unknown" });
    assert.deepEqual(costMicroUsd(tokens, "vendor-z/none", { [M]: { prompt: 1, completion: 1 } }), { microUsd: conservative, source: "unknown" });
    assert.deepEqual(costMicroUsd(tokens, "vendor-z/none", { [DEFAULT_PRICE_KEY]: { prompt: 1, completion: 2 } }), { microUsd: 1200, source: "price" });
  });

  it("addUsage sums rounds; one round without cost makes the sum's cost unknown", () => {
    const a = { ...ZERO_USAGE, promptTokens: 10, costUsd: 0.1 };
    const b = { ...ZERO_USAGE, promptTokens: 5, completionTokens: 3, costUsd: 0.2 };
    assert.equal(addUsage(a, b).promptTokens, 15);
    assert.ok(Math.abs((addUsage(a, b).costUsd ?? 0) - 0.3) < 1e-12);
    assert.equal(addUsage(a, { ...b, costUsd: null }).costUsd, null);
  });
});

describe("errors", () => {
  it("maps statuses to kinds (interface-check §0)", () => {
    assert.equal(classifyError({ status: 429, error: { code: 429, message: "Rate limit exceeded" } }).kind, "rate_limited");
    assert.equal(classifyError({ status: 402, error: { code: 402, message: "Insufficient credits" } }).kind, "credits");
    assert.equal(classifyError({ status: 401, error: { code: 401, message: "No auth credentials found" } }).kind, "auth");
    assert.equal(classifyError({ status: 403, error: { code: 403, message: "Key disabled" } }).moderated, false);
    const mod = classifyError({ status: 403, error: { code: 403, message: "Input flagged", metadata: { reasons: ["x"], flagged_input: "…", provider_name: "P", model_slug: M } } });
    assert.deepEqual([mod.kind, mod.moderated, mod.retryable], ["auth", true, false]);
    for (const s of [408, 500, 502, 503]) {
      const c = classifyError({ status: s, error: { code: s, message: "x" } });
      assert.deepEqual([c.kind, c.retryable], ["upstream", true], String(s));
    }
    assert.equal(classifyError({ status: 400, error: { code: 400, message: `${M} is not a valid model ID` } }).kind, "bad_request");
    assert.equal(classifyError({ status: 404, error: { code: 404, message: "No endpoints found matching your data policy" } }).kind, "bad_request");
  });

  it("a mid-stream (HTTP 200) error is classified by its code; a non-numeric code is an upstream failure", () => {
    const mid = classifyError({ status: 200, error: { code: 502, message: "Provider disconnected unexpectedly" } });
    assert.deepEqual([mid.kind, mid.status, mid.retryable], ["upstream", 502, true]);
    assert.equal(classifyError({ status: 200, error: { code: "server_error", message: "boom" } }).kind, "upstream");
    assert.equal(classifyError({ status: 200, error: { code: 429, message: "slow down" } }).kind, "rate_limited");
  });

  it("capability errors name the capability to drop", () => {
    const tools = classifyError({ status: 404, error: { code: 404, message: "No endpoints found that support tool use. To learn more about provider routing, visit: …" } });
    assert.deepEqual([tools.kind, tools.capability], ["capability", "tools"]);
    assert.equal(classifyError({ status: 400, error: { code: 400, message: "response_format is not supported by this model" } }).capability, "structured_output");
    assert.equal(classifyError({ status: 400, error: { code: 400, message: "Structured outputs are not supported for this provider" } }).capability, "structured_output");
    assert.equal(classifyError({ status: 400, error: { code: 400, message: "cache_control is not supported" } }).capability, "cache_control");
    assert.equal(classifyError({ status: 400, error: { code: 400, message: "Reasoning is not supported for this model" } }).capability, "reasoning");
    const generic = classifyError({ status: 404, error: { code: 404, message: "No endpoints found that can handle the requested parameters." } });
    assert.deepEqual([generic.kind, generic.capability], ["capability", null]);
    assert.equal(capabilityInMessage("Invalid JSON schema: missing type"), undefined);
  });

  it("retry policy: ≤ 2 retries, Retry-After honoured up to 2 s, non-retryable kinds never", () => {
    const up = classifyError({ status: 502, error: { code: 502, message: "x" } });
    assert.equal(retryDelayMs(up, 0, null), 300);
    assert.equal(retryDelayMs(up, 1, null), 900);
    assert.equal(retryDelayMs(up, 2, null), null);
    const rl = classifyError({ status: 429, error: { code: 429, message: "x" } });
    assert.equal(retryDelayMs(rl, 0, 1_000), 1_000);
    assert.equal(retryDelayMs(rl, 0, 30_000), null);
    assert.equal(retryDelayMs(classifyError({ status: 402, error: { code: 402, message: "x" } }), 0, null), null);
    assert.equal(retryAfterMs("1", 0), 1_000);
    assert.equal(retryAfterMs(new Date(5_000).toUTCString(), 0), 5_000);
    assert.equal(retryAfterMs("soon", 0), null);
    assert.equal(retryAfterMs(null, 0), null);
  });

  it("stopReasonOf maps finish reasons; a refusal string wins", () => {
    assert.equal(stopReasonOf("stop", null), "end_turn");
    assert.equal(stopReasonOf("tool_calls", null), "tool_calls");
    assert.equal(stopReasonOf("length", null), "max_tokens");
    assert.equal(stopReasonOf("content_filter", null), "refusal");
    assert.equal(stopReasonOf("stop", "I can't help with that."), "refusal");
    assert.equal(stopReasonOf("error", null), "error");
    assert.equal(stopReasonOf(null, ""), "end_turn");
  });
});

describe("capabilities", () => {
  it("capabilitiesUsed sees tools, cache markers and reasoning", () => {
    assert.deepEqual(capabilitiesUsed(baseRequest()), ["tools", "cache_control", "reasoning"]);
    assert.deepEqual(capabilitiesUsed({ model: M, messages: [{ role: "user", content: "x" }] }), []);
  });

  it("stripCapability(tools) removes tools and folds tool turns into text; the original is untouched", () => {
    const req = {
      ...baseRequest(),
      messages: [
        ...baseRequest().messages,
        { role: "assistant" as const, content: null, tool_calls: [{ id: "c1", type: "function" as const, function: { name: "legal_moves", arguments: "{}" } }] },
        { role: "tool" as const, tool_call_id: "c1", content: "Ka2" },
      ],
    };
    const out = stripCapability(req, "tools");
    assert.equal(out.tools, undefined);
    assert.equal(out.tool_choice, undefined);
    assert.equal(out.parallel_tool_calls, undefined);
    assert.ok(out.messages.every((m) => m.role !== "tool" && !(m.role === "assistant" && m.tool_calls)));
    assert.equal(ChatRequest.safeParse(out).success, true);
    assert.ok(req.tools && req.messages.some((m) => m.role === "tool"));
  });

  it("stripCapability(structured_output) moves the schema into a JSON-only system instruction", () => {
    const schema = { type: "object", properties: { summary: { type: "array" } } };
    const req: ChatRequest = { model: M, messages: [{ role: "user", content: "facts" }], response_format: { type: "json_schema", json_schema: { name: "review_text", strict: true, schema } } };
    const out = stripCapability(req, "structured_output");
    assert.equal(out.response_format, undefined);
    const last = out.messages.at(-1);
    assert.equal(last?.role, "system");
    assert.equal(last?.content, jsonOnlyInstruction(schema));
  });

  it("stripCapability(cache_control) and (reasoning)", () => {
    const noCache = stripCapability(baseRequest(), "cache_control");
    assert.ok(!JSON.stringify(noCache).includes("cache_control"));
    assert.equal(stripCapability(baseRequest(), "reasoning").reasoning, undefined);
  });

  it("capabilityToDrop: the named one when used; otherwise the least needed", () => {
    assert.equal(capabilityToDrop(baseRequest(), "tools"), "tools");
    assert.equal(capabilityToDrop(baseRequest(), "structured_output"), null);
    assert.equal(capabilityToDrop(baseRequest(), null), "reasoning");
    assert.equal(capabilityToDrop({ model: M, messages: [{ role: "user", content: "x" }] }, null), null);
    // Caching is content, not a routing parameter: an unnamed capability error never drops it.
    const cacheOnly = stripCapability(stripCapability(baseRequest(), "tools"), "reasoning");
    assert.equal(capabilityToDrop(cacheOnly, null), null);
    assert.equal(capabilityToDrop(cacheOnly, "cache_control"), "cache_control");
  });

  it("CapabilityMap remembers per model and applies before the first attempt; metadata marks missing ones off", () => {
    const map = new CapabilityMap();
    map.markOff(M, "tools", "No endpoints found that support tool use");
    assert.equal(map.isOff(M, "tools"), true);
    assert.equal(map.isOff("vendor-b/other", "tools"), false);
    const { request, dropped } = applyKnownCapabilities(baseRequest(), M, map);
    assert.deepEqual(dropped, ["tools"]);
    assert.equal(request.tools, undefined);
    map.learnFromMetadata("vendor-c/m", ["max_tokens", "tools"]);
    assert.deepEqual(map.offFor("vendor-c/m").sort(), ["reasoning", "structured_output"]);
    assert.deepEqual(capabilitiesFromSupportedParameters(["response_format", "reasoning"]), { tools: false, structured_output: true, cache_control: true, reasoning: true });
    map.clear();
    assert.deepEqual(map.snapshot(), {});
  });
});

describe("JSON fallback", () => {
  it("extractJson reads plain JSON, a fenced block and JSON inside prose", () => {
    assert.deepEqual(extractJson('{"a":1}'), { a: 1 });
    assert.deepEqual(extractJson('Here:\n```json\n{"a":[1,2]}\n```'), { a: [1, 2] });
    assert.deepEqual(extractJson('Sure! {"a":"b"} Hope that helps.'), { a: "b" });
    assert.equal(extractJson("no json here"), null);
    assert.equal(extractJson(""), null);
  });
});

describe("env parsers", () => {
  it("model lists, switches, ints, effort", () => {
    assert.deepEqual(parseModelList(" a/b , c/d,,"), ["a/b", "c/d"]);
    assert.deepEqual(parseModelList(undefined), []);
    assert.equal(parseSwitch("COACH_PROMPT_CACHE", undefined, true), true);
    assert.equal(parseSwitch("COACH_PROMPT_CACHE", "off", true), false);
    assert.throws(() => parseSwitch("COACH_PROMPT_CACHE", "maybe", true), OpenRouterConfigError);
    assert.equal(parsePositiveInt("COACH_MAX_TOKENS", "800", 1500, 8000), 800);
    assert.throws(() => parsePositiveInt("COACH_MAX_TOKENS", "0", 1500, 8000), OpenRouterConfigError);
    assert.equal(parseEffort(undefined, "low"), "low");
    assert.throws(() => parseEffort("extreme", "low"), OpenRouterConfigError);
  });

  it("provider prefs and the price table are validated JSON", () => {
    assert.deepEqual(parseProviderPrefs('{"data_collection":"deny","sort":"latency"}'), { data_collection: "deny", sort: "latency" });
    assert.equal(parseProviderPrefs(""), null);
    assert.throws(() => parseProviderPrefs('{"dataCollection":"deny"}'), OpenRouterConfigError);
    assert.throws(() => parseProviderPrefs("{nope"), OpenRouterConfigError);
    assert.deepEqual(parsePriceTable(`{"${M}":{"prompt":2,"completion":10}}`), { [M]: { prompt: 2, completion: 10 } });
    assert.throws(() => parsePriceTable(`{"${M}":{"prompt":-1,"completion":10}}`), OpenRouterConfigError);
  });

  it("base URLs: https anywhere, http only on loopback", () => {
    assert.equal(normaliseBaseUrl("https://openrouter.ai/api/v1/"), "https://openrouter.ai/api/v1");
    assert.equal(normaliseBaseUrl("http://127.0.0.1:4713/api/v1"), "http://127.0.0.1:4713/api/v1");
    assert.throws(() => normaliseBaseUrl("http://example.com/api/v1"), OpenRouterConfigError);
    assert.throws(() => normaliseBaseUrl("not a url"), OpenRouterConfigError);
  });

  it("modelFields puts the primary first; providerFor denies data collection by default and requires parameters with tools or a response_format", () => {
    assert.deepEqual(modelFields(M, []), { model: M });
    assert.deepEqual(modelFields(M, ["vendor-b/x", M, "vendor-b/x"]), { model: M, models: [M, "vendor-b/x"] });
    // data_collection "deny" by default (the request carries the member's question and game facts; verify-2 SEC F1)
    assert.deepEqual(providerFor({}, null), { data_collection: "deny" });
    assert.deepEqual(providerFor({ tools: baseRequest().tools }, null), { data_collection: "deny", require_parameters: true });
    assert.deepEqual(providerFor({ tools: baseRequest().tools }, { require_parameters: false, sort: "price" }), { require_parameters: false, sort: "price", data_collection: "deny" });
    assert.deepEqual(providerFor({}, { zdr: true }), { zdr: true, data_collection: "deny" });
    assert.deepEqual(providerFor({}, { data_collection: "allow" }), { data_collection: "allow" }, "the env may opt out on purpose");
  });
});

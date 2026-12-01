// The OpenRouter provider (phase-07 plan §7.4, §7.10; orchestrator decision 2026-11-17, interface-check §0): a thin
// fetch client for OpenRouter's OpenAI-compatible chat completions API, streaming (SSE) for the coach and
// non-streaming for short wording. No SDK. What it does for the caller:
//
// - model: COACH_CHAT_MODEL / COACH_TEXT_MODEL, fallbacks as OpenRouter `models[]` (the served one is `final().model`);
// - retries 408 / 429 (Retry-After ≤ 2 s) / 5xx / a mid-stream provider error twice, only before the first byte;
// - capability fallback: a 400/404 saying tools, response_format, cache_control or reasoning is unsupported marks it
//   off for that model (process lifetime, `capabilityMap`) and retries once without it; later requests skip it at once;
// - abort: the caller's signal cancels the fetch and the reader (the upstream connection closes; OpenRouter stops the
//   generation where the provider supports cancellation); the stream ends with `stop{aborted}` and the usage so far
//   (estimated when OpenRouter's usage chunk never came), never with an error;
// - cost: `usage.cost` (credits = USD), else COACH_MODEL_PRICES, else UNKNOWN_MODEL_PRICE × tokens with source `unknown`.
//
// Wire shapes: `@repo/contracts/internal/openrouter` and ./README.md. Server-only: the key never reaches a bundle.
import "server-only";
import {
  applyKnownCapabilities,
  CapabilityMap,
  capabilityToDrop,
  ChatChunk,
  ChatResponse,
  type ChatRequest,
  type ClassifiedError,
  classifyError,
  costMicroUsd,
  ErrorResponse,
  modelFields,
  OPENROUTER_CHAT_PATH,
  providerFor,
  retryAfterMs,
  retryDelayMs,
  stopReasonOf,
  stripCapability,
  toTokenUsage,
  type ErrorBody,
  type Usage,
} from "@repo/contracts/internal/openrouter";
import {
  type AssistantMessage,
  type Capability,
  createLlmStream,
  type Emit,
  estimateTokens,
  LlmConfigError,
  LlmError,
  type LlmFinal,
  type LlmProvider,
  type LlmRequest,
  type LlmStream,
  type LlmToolCall,
  type LlmUsage,
  type OpenRouterSettings,
  parseArguments,
  promptChars,
} from "./types";

/** What this process knows each model lacks (interface-check §0: a process-level capability map). */
export const capabilityMap = new CapabilityMap();

export type OpenRouterDeps = {
  fetch?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
  capabilities?: CapabilityMap;
};

function abortableSleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

type Attempt =
  | { kind: "ok"; firstTokenAt: number | null; final: Omit<LlmFinal, "provider" | "requestedModel" | "capabilityFallbacks" | "attempts" | "latencyMs" | "firstTokenMs"> }
  | { kind: "aborted"; partial: Partial<Accumulated> }
  | { kind: "error"; error: ClassifiedError; emitted: boolean; retryAfter: number | null; partial?: Partial<Accumulated> };

type Accumulated = {
  text: string;
  refusal: string;
  reasoningDetails: unknown[];
  calls: Map<number, { id: string; name: string; args: string }>;
  finish: string | null;
  native: string | null;
  usage: Usage | null;
  model: string | null;
  generationId: string | null;
  firstTokenAt: number | null;
  headersAt: number | null;
};

function freshAccumulated(): Accumulated {
  return { text: "", refusal: "", reasoningDetails: [], calls: new Map(), finish: null, native: null, usage: null, model: null, generationId: null, firstTokenAt: null, headersAt: null };
}

function toolCallsOf(acc: Accumulated): LlmToolCall[] {
  return [...acc.calls.entries()]
    .sort(([a], [b]) => a - b)
    .map(([index, c]) => ({ id: c.id || `call_${index}`, name: c.name, arguments: c.args, input: parseArguments(c.args) }));
}

function assistantMessage(acc: Accumulated, calls: LlmToolCall[]): AssistantMessage {
  const message: AssistantMessage = { role: "assistant", content: acc.text === "" && calls.length > 0 ? null : acc.text };
  if (calls.length > 0) message.tool_calls = calls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.arguments } }));
  if (acc.refusal) message.refusal = acc.refusal;
  if (acc.reasoningDetails.length > 0) message.reasoning_details = acc.reasoningDetails;
  return message;
}

async function readErrorBody(res: Response): Promise<ErrorBody | null> {
  try {
    const parsed = ErrorResponse.safeParse(await res.json());
    return parsed.success ? parsed.data.error : null;
  } catch {
    return null;
  }
}

export function createOpenRouterProvider(settings: OpenRouterSettings, deps: OpenRouterDeps = {}): LlmProvider {
  const doFetch = deps.fetch ?? fetch;
  const now = deps.now ?? (() => Date.now());
  const sleep = deps.sleep ?? abortableSleep;
  const caps = deps.capabilities ?? capabilityMap;
  const url = `${settings.baseUrl}${OPENROUTER_CHAT_PATH}`;

  function primaryModel(req: LlmRequest): { model: string; fallbacks: string[] } {
    if (req.purpose === "chat") return { model: settings.chatModel, fallbacks: settings.chatFallbackModels };
    if (!settings.textModel) throw new LlmConfigError("COACH_TEXT_MODEL is not set");
    return { model: settings.textModel, fallbacks: settings.textFallbackModels };
  }

  function buildBody(req: LlmRequest, stream: boolean, model: string, fallbacks: string[]): ChatRequest {
    let body: ChatRequest = {
      ...modelFields(model, fallbacks),
      messages: req.messages,
      stream,
      max_tokens: req.maxTokens ?? settings.maxTokens,
    };
    if (req.tools && req.tools.length > 0) {
      body.tools = req.tools;
      body.tool_choice = req.toolChoice ?? "auto";
      body.parallel_tool_calls = req.parallelToolCalls ?? true;
    }
    if (req.responseFormat) {
      body.response_format = { type: "json_schema", json_schema: { name: req.responseFormat.name, strict: req.responseFormat.strict ?? true, schema: req.responseFormat.schema } };
    }
    if (req.reasoning) body.reasoning = { effort: settings.effort };
    const provider = providerFor(body, settings.providerPrefs);
    if (provider) body.provider = provider;
    // COACH_PROMPT_CACHE=off is a setting, not a missing capability: strip the markers without recording a fallback.
    if (!settings.promptCache) body = stripCapability(body, "cache_control");
    return body;
  }

  async function attemptOnce(body: ChatRequest, emit: Emit, signal: AbortSignal, attemptSignal: AbortSignal): Promise<Attempt> {
    const acc = freshAccumulated();
    let res: Response;
    try {
      res = await doFetch(url, {
        method: "POST",
        headers: {
          authorization: `Bearer ${settings.apiKey}`,
          "content-type": "application/json",
          accept: body.stream ? "text/event-stream" : "application/json",
        },
        body: JSON.stringify(body),
        signal: attemptSignal,
      });
    } catch {
      if (signal.aborted) return { kind: "aborted", partial: acc };
      const timedOut = attemptSignal.aborted;
      return { kind: "error", error: classifyError({ status: timedOut ? 408 : 502, message: timedOut ? "request timed out" : "connection failed" }), emitted: false, retryAfter: null };
    }
    acc.headersAt = now();
    acc.generationId = res.headers.get("x-generation-id");
    if (!res.ok) {
      const error = await readErrorBody(res);
      return {
        kind: "error",
        error: classifyError({ status: res.status, error, message: error ? undefined : `HTTP ${res.status}` }),
        emitted: false,
        retryAfter: retryAfterMs(res.headers.get("retry-after"), now()),
      };
    }
    return body.stream ? readStream(res, acc, emit, signal, attemptSignal) : readJson(res, acc, emit, signal);
  }

  async function readJson(res: Response, acc: Accumulated, emit: Emit, signal: AbortSignal): Promise<Attempt> {
    let raw: unknown;
    try {
      raw = await res.json();
    } catch {
      if (signal.aborted) return { kind: "aborted", partial: acc };
      return { kind: "error", error: classifyError({ status: 502, message: "unreadable response body" }), emitted: false, retryAfter: null };
    }
    const parsed = ChatResponse.safeParse(raw);
    if (!parsed.success) return { kind: "error", error: classifyError({ status: 502, message: "malformed response" }), emitted: false, retryAfter: null };
    const body = parsed.data;
    if (body.error) return { kind: "error", error: classifyError({ status: 200, error: body.error }), emitted: false, retryAfter: null };
    const choice = body.choices?.[0];
    if (!choice) return { kind: "error", error: classifyError({ status: 502, message: "response without choices" }), emitted: false, retryAfter: null };
    acc.model = body.model ?? null;
    acc.generationId ??= body.id ?? null;
    acc.text = choice.message.content ?? "";
    acc.refusal = choice.message.refusal ?? "";
    acc.reasoningDetails = choice.message.reasoning_details ?? [];
    for (const [i, c] of (choice.message.tool_calls ?? []).entries()) acc.calls.set(i, { id: c.id, name: c.function.name, args: c.function.arguments });
    acc.finish = choice.finish_reason ?? null;
    acc.native = choice.native_finish_reason ?? null;
    acc.usage = body.usage ?? null;
    acc.firstTokenAt = now();
    if (acc.text) emit({ type: "text", delta: acc.text });
    return finishAttempt(acc, emit, null);
  }

  async function readStream(res: Response, acc: Accumulated, emit: Emit, signal: AbortSignal, attemptSignal: AbortSignal): Promise<Attempt> {
    if (!res.body) return { kind: "error", error: classifyError({ status: 502, message: "empty body" }), emitted: false, retryAfter: null };
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let data: string[] = [];
    let doneSeen = false;
    let midError: ClassifiedError | null = null;
    let emitted = false;

    const handle = (payload: string) => {
      if (payload === "[DONE]") {
        doneSeen = true;
        return;
      }
      let json: unknown;
      try {
        json = JSON.parse(payload);
      } catch {
        midError = classifyError({ status: 502, message: "malformed stream chunk" });
        return;
      }
      const parsed = ChatChunk.safeParse(json);
      if (!parsed.success) {
        midError = classifyError({ status: 502, message: "malformed stream chunk" });
        return;
      }
      const chunk = parsed.data;
      if (chunk.model) acc.model = chunk.model;
      if (chunk.id && !acc.generationId) acc.generationId = chunk.id;
      if (chunk.usage) acc.usage = chunk.usage;
      if (chunk.error) {
        midError = classifyError({ status: 200, error: chunk.error });
        return;
      }
      const choice = chunk.choices?.[0];
      if (!choice) return;
      const delta = choice.delta;
      if (delta?.content) {
        acc.text += delta.content;
        acc.firstTokenAt ??= now();
        emitted = true;
        emit({ type: "text", delta: delta.content });
      }
      if (delta?.refusal) acc.refusal += delta.refusal;
      if (delta?.reasoning_details?.length) acc.reasoningDetails.push(...delta.reasoning_details);
      for (const tc of delta?.tool_calls ?? []) {
        const entry = acc.calls.get(tc.index) ?? { id: "", name: "", args: "" };
        if (tc.id) entry.id = tc.id;
        if (tc.function?.name && !entry.name) entry.name = tc.function.name;
        if (tc.function?.arguments) entry.args += tc.function.arguments;
        acc.calls.set(tc.index, entry);
        acc.firstTokenAt ??= now();
        emitted = true;
      }
      // The usage chunk repeats finish_reason: the first one is the terminal reason.
      if (choice.finish_reason && acc.finish === null) acc.finish = choice.finish_reason;
      if (choice.native_finish_reason && acc.native === null) acc.native = choice.native_finish_reason;
    };

    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nl: number;
        while ((nl = buffer.indexOf("\n")) >= 0) {
          let line = buffer.slice(0, nl);
          buffer = buffer.slice(nl + 1);
          if (line.endsWith("\r")) line = line.slice(0, -1);
          if (line === "") {
            if (data.length > 0) handle(data.join("\n"));
            data = [];
          } else if (line.startsWith(":")) {
            // `: OPENROUTER PROCESSING` keep-alive: never JSON.
          } else if (line.startsWith("data:")) {
            data.push(line.slice(5).replace(/^ /, ""));
          }
          if (doneSeen || midError) break;
        }
        if (doneSeen || midError) break;
      }
      if (!doneSeen && !midError && data.length > 0) handle(data.join("\n"));
    } catch {
      if (signal.aborted) return { kind: "aborted", partial: acc };
      const timedOut = attemptSignal.aborted;
      midError = classifyError({ status: timedOut ? 408 : 502, message: timedOut ? "stream timed out" : "stream interrupted" });
    } finally {
      reader.cancel().catch(() => undefined);
    }
    if (signal.aborted) return { kind: "aborted", partial: acc };
    if (midError) return { kind: "error", error: midError, emitted, retryAfter: null, partial: acc };
    const empty = acc.text === "" && acc.calls.size === 0 && acc.refusal === "";
    if (empty && acc.finish === null) return { kind: "error", error: classifyError({ status: 502, message: "stream ended without content" }), emitted, retryAfter: null };
    if (!doneSeen && acc.finish === null) return { kind: "error", error: classifyError({ status: 502, message: "stream ended early" }), emitted, retryAfter: null, partial: acc };
    return finishAttempt(acc, emit, null);
  }

  function finishAttempt(acc: Accumulated, emit: Emit, override: { stop: "refusal"; category: string } | null): Attempt {
    const calls = toolCallsOf(acc);
    let stop = override?.stop ?? stopReasonOf(acc.finish, acc.refusal);
    if (stop === "end_turn" && calls.length > 0) stop = "tool_calls";
    const category = stop === "refusal" ? (override?.category ?? acc.native ?? "content_filter") : null;
    for (const [index, c] of calls.entries()) emit({ type: "tool_call", index, ...c });
    // Without OpenRouter's usage chunk the completion is estimated here and the prompt by run() (FIX-3 M1).
    const usage: LlmUsage = acc.usage ? { ...toTokenUsage(acc.usage), estimated: false } : { ...toTokenUsage(null), completionTokens: estimateTokens(acc.text.length), estimated: true };
    emit({ type: "usage", usage });
    emit({ type: "stop", reason: stop, nativeReason: acc.native, category });
    const model = acc.model ?? "";
    return {
      kind: "ok",
      firstTokenAt: acc.firstTokenAt,
      final: {
        model,
        text: acc.text,
        refusal: acc.refusal || null,
        toolCalls: calls,
        message: assistantMessage(acc, calls),
        stop,
        nativeFinishReason: acc.native,
        refusalCategory: category,
        usage,
        cost: costMicroUsd(usage, model, settings.prices),
        generationId: acc.generationId,
      },
    };
  }

  function run(req: LlmRequest, stream: boolean): LlmStream {
    return createLlmStream(async (emit, signal) => {
      const started = now();
      const { model, fallbacks } = primaryModel(req);
      const known = applyKnownCapabilities(buildBody(req, stream, model, fallbacks), model, caps);
      let body = known.request;
      const dropped: Capability[] = [...known.dropped];
      const sentChars = promptChars(req.messages);
      let attempts = 0;
      let retries = 0;
      const base = { provider: "openrouter" as const, requestedModel: model };

      const abortedFinal = (partial: Partial<Accumulated>): LlmFinal => {
        const text = partial.text ?? "";
        // Usage OpenRouter never sent: the prompt counts once the provider answered (headers), the completion from text.
        const usage: LlmUsage = partial.usage
          ? { ...toTokenUsage(partial.usage), estimated: false }
          : {
              ...toTokenUsage(null),
              promptTokens: partial.headersAt ? estimateTokens(sentChars) : 0,
              completionTokens: estimateTokens(text.length),
              estimated: true,
            };
        emit({ type: "usage", usage });
        emit({ type: "stop", reason: "aborted", nativeReason: null, category: null });
        const served = partial.model ?? model;
        return {
          ...base,
          model: served,
          text,
          refusal: null,
          toolCalls: [],
          message: { role: "assistant", content: text },
          stop: "aborted",
          nativeFinishReason: null,
          refusalCategory: null,
          usage,
          cost: costMicroUsd(usage, served, settings.prices),
          capabilityFallbacks: dropped,
          attempts,
          generationId: partial.generationId ?? null,
          firstTokenMs: partial.firstTokenAt ? partial.firstTokenAt - started : null,
          latencyMs: now() - started,
        };
      };

      for (;;) {
        if (signal.aborted) return abortedFinal({});
        attempts += 1;
        const attemptSignal = AbortSignal.any([signal, AbortSignal.timeout(settings.timeoutMs)]);
        const outcome = await attemptOnce(body, emit, signal, attemptSignal);
        if (outcome.kind === "aborted") return abortedFinal(outcome.partial);
        if (outcome.kind === "ok") {
          // FIX-3 (verify-3 M1): a completed stream without the usage chunk was billed for its prompt too, not 0.
          let final = outcome.final;
          if (final.usage.estimated && final.usage.promptTokens === 0) {
            const usage: LlmUsage = { ...final.usage, promptTokens: estimateTokens(sentChars) };
            final = { ...final, usage, cost: costMicroUsd(usage, final.model || model, settings.prices) };
          }
          return {
            ...base,
            ...final,
            model: final.model || model,
            capabilityFallbacks: dropped,
            attempts,
            firstTokenMs: outcome.firstTokenAt === null ? null : outcome.firstTokenAt - started,
            latencyMs: now() - started,
          };
        }
        const { error, emitted, retryAfter } = outcome;
        if (!emitted && error.kind === "capability") {
          const cap = capabilityToDrop(body, error.capability);
          if (cap) {
            caps.markOff(model, cap, error.message);
            body = stripCapability(body, cap);
            dropped.push(cap);
            continue;
          }
        }
        if (!emitted && error.moderated) {
          // A flagged input is the model declining, not an outage (plan §7.4 refusal path).
          const final = finishAttempt({ ...freshAccumulated(), model }, emit, { stop: "refusal", category: "moderation" });
          if (final.kind === "ok") return { ...base, ...final.final, capabilityFallbacks: dropped, attempts, firstTokenMs: null, latencyMs: now() - started };
        }
        const delay = emitted ? null : retryDelayMs(error, retries, retryAfter);
        if (delay !== null) {
          retries += 1;
          await sleep(delay, signal);
          continue;
        }
        // FIX-3 M1: a call that failed after output started was still billed: the estimate travels with the error.
        let spent: LlmError["spent"] = null;
        if (emitted) {
          const partial = outcome.partial ?? {};
          const usage: LlmUsage = partial.usage
            ? { ...toTokenUsage(partial.usage), estimated: false }
            : { ...toTokenUsage(null), promptTokens: estimateTokens(sentChars), completionTokens: estimateTokens((partial.text ?? "").length), estimated: true };
          const served = partial.model ?? model;
          spent = { usage, model: served, cost: costMicroUsd(usage, served, settings.prices) };
        }
        throw new LlmError(error, { beforeFirstByte: !emitted, retryAfterSec: retryAfter === null ? null : Math.ceil(retryAfter / 1000), attempts, spent });
      }
    }, req.signal);
  }

  return {
    name: "openrouter",
    stream: (req) => run(req, true),
    complete: (req) => run(req, false).final(),
  };
}

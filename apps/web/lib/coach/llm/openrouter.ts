// The OpenRouter provider (phase-07 plan §7.4, §7.10; orchestrator decision 2026-11-17, interface-check §0): a thin
// fetch client for OpenRouter's OpenAI-compatible chat completions API, streaming (SSE) for the coach and
// non-streaming for short wording. No SDK. What it does for the caller:
//
// - model: COACH_CHAT_MODEL / COACH_TEXT_MODEL, fallbacks as OpenRouter `models[]` (the served one is `final().model`);
// - retries 408 / 429 (Retry-After ≤ 2 s) / 5xx / a mid-stream provider error twice, only before the first byte;
// - capability fallback: a 400/404 saying tools, response_format, cache_control or reasoning is unsupported marks it
//   off for that model (process lifetime, `capabilityMap`) and retries once without it; later requests skip it at once;
// - reasoning effort (FIX-C D): every request sends `reasoning: {effort}` (COACH_EFFORT for chat, COACH_TEXT_EFFORT
//   for text); a rejected effort value steps to the next accepted one and is remembered per model (`EffortPlan`); an
//   answer cut at max_tokens with no content and no tool call is retried ONCE at a lower effort before anything is
//   emitted, then ends with `final().emptyReason`; `reasoning_details` go back in a tool loop only with
//   `reasoningContinuity` (the `coach-reasoning` flag); one `coach.llm_call` log line per call (models, effort, fallbacks);
// - abort: the caller's signal cancels the fetch and the reader (the upstream connection closes; OpenRouter stops the
//   generation where the provider supports cancellation); the stream ends with `stop{aborted}` and the usage so far
//   (estimated when OpenRouter's usage chunk never came), never with an error;
// - cost: `usage.cost` (credits = USD), else COACH_MODEL_PRICES, else UNKNOWN_MODEL_PRICE × tokens with source `unknown`.
//
// Wire shapes: `@repo/contracts/internal/openrouter` and ./README.md. Server-only: the key never reaches a bundle.
import "server-only";
import {
  addUsage,
  applyKnownCapabilities,
  CapabilityMap,
  capabilityToDrop,
  ChatChunk,
  ChatResponse,
  type ChatMessage,
  type ChatRequest,
  type ClassifiedError,
  classifyError,
  type Cost,
  costMicroUsd,
  EffortPlan,
  EMPTY_REASON_MAX_TOKENS,
  ErrorResponse,
  modelFields,
  noContentAtLimit,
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
import { type LogContext, logger } from "@/lib/logger";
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
  /** The per-call server log line (default `logger.info`; tests capture it). Never text, never the key. */
  log?: (message: string, context: LogContext) => void;
};

/** Usage and cost of attempts that were paid for but discarded (the empty answer before the lowered retry). */
type Carry = { usage: LlmUsage; cost: Cost };

const SOURCE_RANK: Record<Cost["source"], number> = { usage: 0, price: 1, unknown: 2 };

function addCarry(usage: LlmUsage, cost: Cost, carry: Carry | null): { usage: LlmUsage; cost: Cost } {
  if (!carry) return { usage, cost };
  return {
    usage: { ...addUsage(carry.usage, usage), estimated: carry.usage.estimated || usage.estimated },
    cost: { microUsd: carry.cost.microUsd + cost.microUsd, source: SOURCE_RANK[carry.cost.source] >= SOURCE_RANK[cost.source] ? carry.cost.source : cost.source },
  };
}

/** Without reasoning continuity: the assistant turns go back without their reasoning (fewer input tokens). */
function withoutReasoning(messages: ChatMessage[]): ChatMessage[] {
  return messages.map((m): ChatMessage => {
    if (m.role !== "assistant" || (m.reasoning_details === undefined && m.reasoning === undefined)) return m;
    const copy = { ...m };
    delete copy.reasoning_details;
    delete copy.reasoning;
    return copy;
  });
}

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
  | { kind: "done"; acc: Accumulated }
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
  const log = deps.log ?? ((message: string, context: LogContext) => logger.info(message, context));
  const url = `${settings.baseUrl}${OPENROUTER_CHAT_PATH}`;

  function primaryModel(req: LlmRequest): { model: string; fallbacks: string[] } {
    if (req.purpose === "chat") return { model: settings.chatModel, fallbacks: settings.chatFallbackModels };
    if (!settings.textModel) throw new LlmConfigError("COACH_TEXT_MODEL is not set");
    return { model: settings.textModel, fallbacks: settings.textFallbackModels };
  }

  function buildBody(req: LlmRequest, stream: boolean, model: string, fallbacks: string[]): ChatRequest {
    const continuity = req.reasoningContinuity ?? req.reasoning ?? false;
    let body: ChatRequest = {
      ...modelFields(model, fallbacks),
      messages: continuity ? req.messages : withoutReasoning(req.messages),
      stream,
      max_tokens: req.maxTokens ?? settings.maxTokens,
      // FIX-C D: always explicit (the EffortPlan may change or drop it per model).
      reasoning: { effort: req.purpose === "chat" ? settings.effort : (settings.textEffort ?? "low") },
    };
    if (req.tools && req.tools.length > 0) {
      body.tools = req.tools;
      body.tool_choice = req.toolChoice ?? "auto";
      body.parallel_tool_calls = req.parallelToolCalls ?? true;
    }
    if (req.responseFormat) {
      body.response_format = { type: "json_schema", json_schema: { name: req.responseFormat.name, strict: req.responseFormat.strict ?? true, schema: req.responseFormat.schema } };
    }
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
    // An empty answer at max_tokens emits nothing (the caller may retry it at a lower effort).
    if (acc.text) emit({ type: "text", delta: acc.text });
    return { kind: "done", acc };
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
    return { kind: "done", acc };
  }

  type Finished = Omit<LlmFinal, "provider" | "requestedModel" | "capabilityFallbacks" | "attempts" | "latencyMs" | "firstTokenMs">;

  /**
   * The stop events and the final fields of a finished attempt. `promptEstimate`: the prompt tokens when OpenRouter's
   * usage chunk never came (FIX-3 M1: a completed call was billed for its prompt too). `carry`: discarded paid attempts.
   */
  function finishAttempt(
    acc: Accumulated,
    emit: Emit,
    override: { stop: "refusal"; category: string } | null,
    opts: { requestedModel: string; promptEstimate: number; carry: Carry | null },
  ): Finished {
    const calls = toolCallsOf(acc);
    let stop = override?.stop ?? stopReasonOf(acc.finish, acc.refusal);
    if (stop === "end_turn" && calls.length > 0) stop = "tool_calls";
    const category = stop === "refusal" ? (override?.category ?? acc.native ?? "content_filter") : null;
    for (const [index, c] of calls.entries()) emit({ type: "tool_call", index, ...c });
    const model = acc.model || opts.requestedModel;
    // Without OpenRouter's usage chunk the completion is estimated from the text read and the prompt from what was sent.
    const own: LlmUsage = acc.usage
      ? { ...toTokenUsage(acc.usage), estimated: false }
      : { ...toTokenUsage(null), promptTokens: opts.promptEstimate, completionTokens: estimateTokens(acc.text.length), estimated: true };
    const { usage, cost } = addCarry(own, costMicroUsd(own, model, settings.prices), opts.carry);
    emit({ type: "usage", usage });
    emit({ type: "stop", reason: stop, nativeReason: acc.native, category });
    return {
      model,
      text: acc.text,
      refusal: acc.refusal || null,
      toolCalls: calls,
      message: assistantMessage(acc, calls),
      stop,
      nativeFinishReason: acc.native,
      refusalCategory: category,
      usage,
      cost,
      generationId: acc.generationId,
    };
  }

  function run(req: LlmRequest, stream: boolean): LlmStream {
    return createLlmStream(async (emit, signal) => {
      const started = now();
      const { model, fallbacks } = primaryModel(req);
      const built = buildBody(req, stream, model, fallbacks);
      const known = applyKnownCapabilities(built, model, caps);
      const plan = new EffortPlan(caps, [model, ...fallbacks], known.request.reasoning ? (built.reasoning?.effort ?? null) : null);
      let body = plan.apply(known.request);
      const dropped: Capability[] = [...known.dropped];
      const sentChars = promptChars(req.messages);
      let attempts = 0;
      let retries = 0;
      /** The first answer when it had no content at max_tokens (kept in case the lowered retry fails). */
      let emptyRetried = false;
    let emptyFirst: Accumulated | null = null;
      let carry: Carry | null = null;
      const base = { provider: "openrouter" as const, requestedModel: model };

      const effortFields = (emptyReason: LlmFinal["emptyReason"]) => ({
        capabilityFallbacks: plan.dropped && !dropped.includes("reasoning") ? [...dropped, "reasoning" as const] : dropped,
        requestedEffort: built.reasoning?.effort ?? null,
        effort: plan.current,
        effortFallbacks: plan.fallbacks,
        emptyRetry: plan.emptyRetried,
        emptyReason,
      });

      const report = (outcome: string, final: Pick<LlmFinal, "model" | "stop" | "usage"> | null, extra: LogContext = {}) =>
        log("coach.llm_call", {
          purpose: req.purpose,
          outcome,
          requested_model: model.slice(0, 100),
          served_model: (final?.model ?? "").slice(0, 100),
          effort_requested: built.reasoning?.effort ?? "none_sent",
          effort_sent: plan.current ?? "none_sent",
          effort_fallbacks: plan.fallbacks.map((f) => `${f.from}>${f.to ?? "dropped"}:${f.reason}`).join(",") || undefined,
          capability_fallbacks: [...new Set([...dropped, ...(plan.dropped ? ["reasoning"] : [])])].join(",") || undefined,
          empty_retry: plan.emptyRetried,
          stop: final?.stop,
          attempts,
          input_tokens: final?.usage.promptTokens,
          output_tokens: final?.usage.completionTokens,
          reasoning_tokens: final?.usage.reasoningTokens,
          latency_ms: now() - started,
          ...extra,
        });

      const abortedFinal = (partial: Partial<Accumulated>): LlmFinal => {
        const text = partial.text ?? "";
        // Usage OpenRouter never sent: the prompt counts once the provider answered (headers), the completion from text.
        const own: LlmUsage = partial.usage
          ? { ...toTokenUsage(partial.usage), estimated: false }
          : {
              ...toTokenUsage(null),
              promptTokens: partial.headersAt ? estimateTokens(sentChars) : 0,
              completionTokens: estimateTokens(text.length),
              estimated: true,
            };
        const served = partial.model ?? model;
        const { usage, cost } = addCarry(own, costMicroUsd(own, served, settings.prices), carry);
        emit({ type: "usage", usage });
        emit({ type: "stop", reason: "aborted", nativeReason: null, category: null });
        const final: LlmFinal = {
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
          cost,
          attempts,
          generationId: partial.generationId ?? null,
          firstTokenMs: partial.firstTokenAt ? partial.firstTokenAt - started : null,
          latencyMs: now() - started,
          ...effortFields(null),
        };
        report("aborted", final);
        return final;
      };

      /** A finished attempt → the call's final (emits usage and stop). */
      const completed = (acc: Accumulated, withCarry: Carry | null, emptyReason: LlmFinal["emptyReason"]): LlmFinal => {
        const finished = finishAttempt(acc, emit, null, { requestedModel: model, promptEstimate: estimateTokens(sentChars), carry: withCarry });
        const final: LlmFinal = {
          ...base,
          ...finished,
          attempts,
          firstTokenMs: acc.firstTokenAt === null ? null : acc.firstTokenAt - started,
          latencyMs: now() - started,
          ...effortFields(emptyReason),
        };
        report(emptyReason ?? "ok", final, emptyReason ? { empty_reason: emptyReason } : {});
        return final;
      };

      for (;;) {
        if (signal.aborted) return abortedFinal({});
        attempts += 1;
        const attemptSignal = AbortSignal.any([signal, AbortSignal.timeout(settings.timeoutMs)]);
        const outcome = await attemptOnce(body, emit, signal, attemptSignal);
        if (outcome.kind === "aborted") return abortedFinal(outcome.partial);
        if (outcome.kind === "done") {
          const acc = outcome.acc;
          plan.onSuccess(acc.model);
          const empty = noContentAtLimit({ text: acc.text, toolCalls: acc.calls.size, refusal: acc.refusal, finishReason: acc.finish });
          // FIX-C D / round 6: every max_tokens went to reasoning and nothing was emitted: ONE retry, at a lower effort
          // the model is known to accept, else (reasoning-mandatory models reject "none"/"minimal") with the token
          // budget doubled.
          if (empty && !emptyRetried) {
            emptyRetried = true;
            const lower = plan.lowerAfterEmpty();
            const own: LlmUsage = acc.usage
              ? { ...toTokenUsage(acc.usage), estimated: false }
              : { ...toTokenUsage(null), promptTokens: estimateTokens(sentChars), estimated: true };
            carry = addCarry(own, costMicroUsd(own, acc.model || model, settings.prices), carry);
            emptyFirst = acc;
            body = lower ? plan.apply(body) : { ...body, max_tokens: 2 * (body.max_tokens ?? 1500) };
            continue;
          }
          return completed(acc, carry, empty ? EMPTY_REASON_MAX_TOKENS : null);
        }
        const { error, emitted, retryAfter } = outcome;
        if (!emitted && plan.onError(error)) {
          // A rejected effort value: the next accepted one (remembered per model), or no `reasoning` after the last step.
          body = plan.apply(body);
          continue;
        }
        if (!emitted && error.kind === "capability") {
          const cap = capabilityToDrop(body, error.capability);
          if (cap) {
            caps.markOff(model, cap, error.message);
            body = stripCapability(body, cap);
            if (cap === "reasoning") plan.disable();
            dropped.push(cap);
            continue;
          }
        }
        if (!emitted && error.moderated) {
          // A flagged input is the model declining, not an outage (plan §7.4 refusal path).
          const finished = finishAttempt({ ...freshAccumulated(), model }, emit, { stop: "refusal", category: "moderation" }, { requestedModel: model, promptEstimate: 0, carry });
          const final: LlmFinal = { ...base, ...finished, attempts, firstTokenMs: null, latencyMs: now() - started, ...effortFields(null) };
          report("refusal", final);
          return final;
        }
        const delay = emitted ? null : retryDelayMs(error, retries, retryAfter);
        if (delay !== null) {
          retries += 1;
          await sleep(delay, signal);
          continue;
        }
        // The lowered retry failed before any output: the empty first answer stands (it was a valid, paid answer).
        if (emptyFirst && !emitted) return completed(emptyFirst, null, EMPTY_REASON_MAX_TOKENS);
        // FIX-3 M1: a call that failed after output started was still billed: the estimate travels with the error.
        let spent: LlmError["spent"] = null;
        if (emitted) {
          const partial = outcome.partial ?? {};
          const own: LlmUsage = partial.usage
            ? { ...toTokenUsage(partial.usage), estimated: false }
            : { ...toTokenUsage(null), promptTokens: estimateTokens(sentChars), completionTokens: estimateTokens((partial.text ?? "").length), estimated: true };
          const served = partial.model ?? model;
          spent = { ...addCarry(own, costMicroUsd(own, served, settings.prices), carry), model: served };
        } else if (carry) {
          spent = { ...carry, model };
        }
        report(`error_${error.kind}`, null, { status: error.status });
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

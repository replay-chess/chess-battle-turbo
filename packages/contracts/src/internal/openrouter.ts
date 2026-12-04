// OpenRouter's OpenAI-compatible chat completions API (phase-07 plan §7.4, §7.10, §7.11, §8.8 step 3, §8.9, §11.4;
// orchestrator decision 2026-11-17: OpenRouter replaces the plan's Anthropic layer, interface-check §0). The coach's web
// chat stream (`apps/web/lib/coach/llm/openrouter.ts`) and the worker's REVIEW_TEXT job (`apps/analysis-worker/src/llm`)
// share what is here: the zod wire schemas, the cost rule, the error classifier, capability detection and stripping,
// the env parsers and the JSON fallback used when a model has no structured output. Pure: no fetch, no env reads.
//
// Shapes (verified against openrouter.ai/docs, 2026-11-18; apps/web/lib/coach/llm/README.md quotes them):
//   POST {base}/chat/completions   base = https://openrouter.ai/api/v1
//   stream:true → SSE: `: OPENROUTER PROCESSING` comment lines (keep-alives), `data: {chunk}` events, `data: [DONE]`.
//   The last chunk before [DONE] carries `usage` (always sent; `usage:{include:true}` is deprecated and not sent) and
//   repeats `finish_reason` on an empty delta. A mid-stream failure (after 200 was committed) is a chunk with a
//   top-level `error {code, message, metadata?}` and a choice with `finish_reason:"error"`; it may be the only chunk.
//   Errors before the response is committed are JSON `{error:{code, message, metadata?}}` with the HTTP status.
//   A non-streaming request that fails after the provider accepted it answers 200 with `error` and no `choices`.
//
// Model ids are never written in code or tests (orchestrator): they come from COACH_CHAT_MODEL / COACH_TEXT_MODEL.
import { z } from "zod";

export const OPENROUTER_DEFAULT_BASE_URL = "https://openrouter.ai/api/v1";
export const OPENROUTER_CHAT_PATH = "/chat/completions";
/** The keep-alive comment OpenRouter sends while a provider is working (an SSE comment: never JSON-parsed). */
export const OPENROUTER_PROCESSING_COMMENT = "OPENROUTER PROCESSING";
/** Retries of a failed request before the first content byte (plan §7.4 "the SDK retries twice"). */
export const OPENROUTER_MAX_RETRIES = 2;
/** A 429 whose `Retry-After` is longer than this is not retried: the caller's 20 s first-sentence deadline wins. */
export const OPENROUTER_MAX_RETRY_AFTER_MS = 2_000;
/** Backoff before retry n (0-based) when the response gives no `Retry-After`. */
export const OPENROUTER_BACKOFF_MS = [300, 900] as const;

// ── Request ─────────────────────────────────────────────────────────────────────────────────────────────────────

/** `ttl` is honoured by the providers with explicit caching (5 min default; "1h" costs 2× to write, plan D21). */
export const CacheControl = z.strictObject({ type: z.literal("ephemeral"), ttl: z.enum(["5m", "1h"]).optional() });
export type CacheControl = z.infer<typeof CacheControl>;

export const TextPart = z.strictObject({ type: z.literal("text"), text: z.string(), cache_control: CacheControl.optional() });
export type TextPart = z.infer<typeof TextPart>;

const Content = z.union([z.string(), z.array(TextPart).min(1)]);

export const ToolCall = z.object({
  id: z.string().min(1),
  type: z.literal("function"),
  function: z.object({ name: z.string().min(1), arguments: z.string() }),
});
export type ToolCall = z.infer<typeof ToolCall>;

export const SystemMessage = z.strictObject({ role: z.literal("system"), content: Content });
export const UserMessage = z.strictObject({ role: z.literal("user"), content: Content });
/**
 * The assistant turn as the model sent it. Inside one tool loop it goes back UNCHANGED (plan D14, F-LLM-5), including
 * `reasoning_details` when the model reasons (OpenRouter asks for them back on the next request).
 */
export const AssistantMessage = z.object({
  role: z.literal("assistant"),
  content: z.string().nullable(),
  tool_calls: z.array(ToolCall).optional(),
  refusal: z.string().nullable().optional(),
  reasoning: z.string().nullable().optional(),
  reasoning_details: z.array(z.unknown()).optional(),
});
export type AssistantMessage = z.infer<typeof AssistantMessage>;
export const ToolMessage = z.strictObject({ role: z.literal("tool"), tool_call_id: z.string().min(1), content: z.string() });

export const ChatMessage = z.union([SystemMessage, UserMessage, AssistantMessage, ToolMessage]);
export type ChatMessage = z.infer<typeof ChatMessage>;
export type SystemMessage = z.infer<typeof SystemMessage>;
export type UserMessage = z.infer<typeof UserMessage>;
export type ToolMessage = z.infer<typeof ToolMessage>;

export const ToolDef = z.strictObject({
  type: z.literal("function"),
  function: z.strictObject({
    name: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
    description: z.string().optional(),
    parameters: z.record(z.string(), z.unknown()),
    strict: z.boolean().optional(),
  }),
});
export type ToolDef = z.infer<typeof ToolDef>;

export const ResponseFormat = z.union([
  z.strictObject({
    type: z.literal("json_schema"),
    json_schema: z.strictObject({ name: z.string().min(1).max(64), strict: z.boolean().optional(), schema: z.record(z.string(), z.unknown()) }),
  }),
  z.strictObject({ type: z.literal("json_object") }),
]);
export type ResponseFormat = z.infer<typeof ResponseFormat>;

/** OpenRouter's `provider` routing preferences (docs: provider routing). Strict, so a typo in the env JSON fails boot. */
export const ProviderPrefs = z.strictObject({
  order: z.array(z.string().min(1)).optional(),
  allow_fallbacks: z.boolean().optional(),
  require_parameters: z.boolean().optional(),
  data_collection: z.enum(["allow", "deny"]).optional(),
  zdr: z.boolean().optional(),
  only: z.array(z.string().min(1)).optional(),
  ignore: z.array(z.string().min(1)).optional(),
  quantizations: z.array(z.string().min(1)).optional(),
  sort: z.union([z.string(), z.record(z.string(), z.unknown())]).optional(),
  max_price: z.record(z.string(), z.number().nonnegative()).optional(),
});
export type ProviderPrefs = z.infer<typeof ProviderPrefs>;

export const REASONING_EFFORTS = ["max", "xhigh", "high", "medium", "low", "minimal", "none"] as const;
export const ReasoningEffort = z.enum(REASONING_EFFORTS);
export type ReasoningEffort = z.infer<typeof ReasoningEffort>;
/** FIX-C D: the efforts from the least reasoning to the most (the order the capability fallback walks). */
export const EFFORTS_ASCENDING: readonly ReasoningEffort[] = ["none", "minimal", "low", "medium", "high", "xhigh", "max"];
export function effortRank(effort: ReasoningEffort): number {
  return EFFORTS_ASCENDING.indexOf(effort);
}
export const Reasoning = z.strictObject({
  effort: ReasoningEffort.optional(),
  max_tokens: z.int().positive().optional(),
  exclude: z.boolean().optional(),
  enabled: z.boolean().optional(),
});

export const ChatRequest = z
  .strictObject({
    model: z.string().min(1).optional(),
    /** Fallback models, tried in order; the response's `model` names the one that answered (and was billed). */
    models: z.array(z.string().min(1)).min(1).optional(),
    messages: z.array(ChatMessage).min(1),
    stream: z.boolean().optional(),
    max_tokens: z.int().positive().optional(),
    tools: z.array(ToolDef).min(1).optional(),
    tool_choice: z
      .union([z.enum(["auto", "none", "required"]), z.strictObject({ type: z.literal("function"), function: z.strictObject({ name: z.string() }) })])
      .optional(),
    parallel_tool_calls: z.boolean().optional(),
    response_format: ResponseFormat.optional(),
    provider: ProviderPrefs.optional(),
    reasoning: Reasoning.optional(),
    cache_control: CacheControl.optional(),
    user: z.string().max(128).optional(),
  })
  .refine((r) => r.model !== undefined || r.models !== undefined, { message: "model or models is required" });
export type ChatRequest = z.infer<typeof ChatRequest>;

// ── Response, chunk, usage, error (loose: OpenRouter adds fields; we read only what we name) ──────────────────────

const Count = z.number().int().nonnegative();
export const Usage = z.looseObject({
  prompt_tokens: Count,
  completion_tokens: Count,
  total_tokens: Count.optional(),
  /** Credits charged for this request; 1 credit = 1 USD. Absent (or null) on some routes: then the price fallback. */
  cost: z.number().nonnegative().nullable().optional(),
  is_byok: z.boolean().optional(),
  prompt_tokens_details: z
    .looseObject({ cached_tokens: Count.nullable().optional(), cache_write_tokens: Count.nullable().optional(), audio_tokens: Count.nullable().optional() })
    .nullable()
    .optional(),
  completion_tokens_details: z.looseObject({ reasoning_tokens: Count.nullable().optional() }).nullable().optional(),
  cost_details: z.looseObject({ upstream_inference_cost: z.number().nullable().optional() }).nullable().optional(),
});
export type Usage = z.infer<typeof Usage>;

export const ErrorBody = z.looseObject({
  code: z.union([z.number(), z.string()]),
  message: z.string(),
  metadata: z.record(z.string(), z.unknown()).nullable().optional(),
});
export type ErrorBody = z.infer<typeof ErrorBody>;
export const ErrorResponse = z.looseObject({ error: ErrorBody });

const ToolCallDelta = z.looseObject({
  index: z.number().int().nonnegative(),
  id: z.string().optional(),
  type: z.literal("function").optional(),
  function: z.looseObject({ name: z.string().optional(), arguments: z.string().optional() }).optional(),
});

export const ChunkChoice = z.looseObject({
  index: z.number().int().nonnegative().optional(),
  delta: z
    .looseObject({
      role: z.string().optional(),
      content: z.string().nullable().optional(),
      refusal: z.string().nullable().optional(),
      reasoning: z.string().nullable().optional(),
      reasoning_details: z.array(z.unknown()).optional(),
      tool_calls: z.array(ToolCallDelta).nullable().optional(),
    })
    .optional(),
  finish_reason: z.string().nullable().optional(),
  native_finish_reason: z.string().nullable().optional(),
});

export const ChatChunk = z.looseObject({
  id: z.string().optional(),
  object: z.string().optional(),
  created: z.number().optional(),
  model: z.string().optional(),
  provider: z.string().optional(),
  choices: z.array(ChunkChoice).optional(),
  usage: Usage.nullable().optional(),
  error: ErrorBody.optional(),
});
export type ChatChunk = z.infer<typeof ChatChunk>;

export const ResponseChoice = z.looseObject({
  index: z.number().int().nonnegative().optional(),
  message: z.looseObject({
    role: z.literal("assistant"),
    content: z.string().nullable().optional(),
    refusal: z.string().nullable().optional(),
    reasoning: z.string().nullable().optional(),
    reasoning_details: z.array(z.unknown()).optional(),
    tool_calls: z.array(ToolCall).nullable().optional(),
  }),
  finish_reason: z.string().nullable().optional(),
  native_finish_reason: z.string().nullable().optional(),
});

export const ChatResponse = z.looseObject({
  id: z.string().optional(),
  object: z.string().optional(),
  created: z.number().optional(),
  model: z.string().optional(),
  provider: z.string().optional(),
  choices: z.array(ResponseChoice).optional(),
  usage: Usage.nullable().optional(),
  error: ErrorBody.optional(),
});
export type ChatResponse = z.infer<typeof ChatResponse>;

/** One entry of `GET /models` (`data[]`): `supported_parameters` says what the model's endpoints accept. */
export const ModelInfo = z.looseObject({ id: z.string(), supported_parameters: z.array(z.string()).optional() });

// ── Finish reasons ──────────────────────────────────────────────────────────────────────────────────────────────

/** Our stop reasons (plan §7.4): `stop`→end_turn, `tool_calls`, `length`→max_tokens, `content_filter`→refusal. */
export type StopReason = "end_turn" | "tool_calls" | "max_tokens" | "refusal" | "error" | "aborted";

export function stopReasonOf(finishReason: string | null | undefined, refusal: string | null | undefined): StopReason {
  if (refusal && refusal.trim() !== "") return "refusal";
  switch (finishReason) {
    case "tool_calls":
    case "function_call":
      return "tool_calls";
    case "length":
      return "max_tokens";
    case "content_filter":
      return "refusal";
    case "error":
      return "error";
    default:
      return "end_turn";
  }
}

// ── Cost (plan §8.9; interface-check §0: OpenRouter's usage.cost first, the env price table second) ─────────────────

/** USD per million tokens. `cacheRead` / `cacheWrite` default to `prompt` when a model has no cache prices. */
export const ModelPrice = z.strictObject({
  prompt: z.number().nonnegative(),
  completion: z.number().nonnegative(),
  cacheRead: z.number().nonnegative().optional(),
  cacheWrite: z.number().nonnegative().optional(),
});
export type ModelPrice = z.infer<typeof ModelPrice>;
/** `COACH_MODEL_PRICES`: `{"<model id>": {prompt, completion, cacheRead?, cacheWrite?}}`, USD per MTok. */
export const PriceTable = z.record(z.string().min(1), ModelPrice);
export type PriceTable = z.infer<typeof PriceTable>;

export type TokenUsage = {
  promptTokens: number;
  completionTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
  /** OpenRouter's `usage.cost` in USD (credits), or null when the response carried none (or the stream was cut). */
  costUsd: number | null;
};

export type CostSource = "usage" | "price" | "unknown";
export type Cost = { microUsd: number; source: CostSource };

export const ZERO_USAGE: TokenUsage = Object.freeze({
  promptTokens: 0,
  completionTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  reasoningTokens: 0,
  costUsd: null,
});

/** The wire usage in our names. `prompt_tokens` includes cached reads and writes (OpenAI semantics). */
export function toTokenUsage(usage: Usage | null | undefined): TokenUsage {
  if (!usage) return { ...ZERO_USAGE };
  return {
    promptTokens: usage.prompt_tokens,
    completionTokens: usage.completion_tokens,
    cacheReadTokens: usage.prompt_tokens_details?.cached_tokens ?? 0,
    cacheWriteTokens: usage.prompt_tokens_details?.cache_write_tokens ?? 0,
    reasoningTokens: usage.completion_tokens_details?.reasoning_tokens ?? 0,
    costUsd: typeof usage.cost === "number" && Number.isFinite(usage.cost) ? usage.cost : null,
  };
}

/** Sums usages of several requests (tool rounds, a regenerate); the cost is null as soon as one part has none. */
export function addUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    promptTokens: a.promptTokens + b.promptTokens,
    completionTokens: a.completionTokens + b.completionTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
    cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
    reasoningTokens: a.reasoningTokens + b.reasoningTokens,
    costUsd: a.costUsd === null || b.costUsd === null ? null : a.costUsd + b.costUsd,
  };
}

/** USD → µUSD, rounded up, without float noise (0.000123 × 1e6 is 122.99999999999999 in binary floating point). */
export function usdToMicroUsd(usd: number): number {
  if (!Number.isFinite(usd) || usd <= 0) return 0;
  return Math.ceil(Number((usd * 1e6).toFixed(6)));
}

/** The `COACH_MODEL_PRICES` key that prices every model the table does not name. */
export const DEFAULT_PRICE_KEY = "*";

/**
 * The price (USD per MTok) of a call that neither OpenRouter's `usage.cost` nor `COACH_MODEL_PRICES` prices: a stopped
 * stream (OpenRouter sends no usage after a cancel, the tokens are estimated) on a model with no table entry. It is
 * deliberately high (above the list price of the costly frontier models) so an unpriced call over-counts against the
 * member cost cap and the daily breaker instead of reading as free; the real price belongs in COACH_MODEL_PRICES.
 */
export const UNKNOWN_MODEL_PRICE: ModelPrice = { prompt: 15, completion: 75 };

/**
 * The price entry for a model: the exact id, else the id without a `:variant` suffix (`:floor`, `:nitro`, …), else
 * the table's `"*"` entry.
 */
export function priceFor(model: string, prices: PriceTable | null | undefined): ModelPrice | null {
  if (!prices) return null;
  return prices[model] ?? prices[model.replace(/:[^/:]+$/, "")] ?? prices[DEFAULT_PRICE_KEY] ?? null;
}

/**
 * µUSD of one request (or a sum of requests of one served model), rounded up. OpenRouter's `usage.cost` wins; else
 * `prices[model]` × tokens (uncached prompt, cached reads, cache writes, completion — reasoning tokens are part of
 * `completion_tokens`); else the conservative UNKNOWN_MODEL_PRICE × tokens with source `unknown` (the caller logs
 * `coach.cost_unknown`, never blocks): an unpriced call is never free in the cost cap or the breaker.
 */
export function costMicroUsd(usage: TokenUsage, model: string, prices: PriceTable | null | undefined): Cost {
  if (usage.costUsd !== null) return { microUsd: usdToMicroUsd(usage.costUsd), source: "usage" };
  const priced = priceFor(model, prices);
  const price = priced ?? UNKNOWN_MODEL_PRICE;
  const source: CostSource = priced ? "price" : "unknown";
  const uncached = Math.max(0, usage.promptTokens - usage.cacheReadTokens - usage.cacheWriteTokens);
  // tokens × USD/MTok = µUSD, so no scaling is needed.
  const micro =
    uncached * price.prompt +
    usage.cacheReadTokens * (price.cacheRead ?? price.prompt) +
    usage.cacheWriteTokens * (price.cacheWrite ?? price.prompt) +
    usage.completionTokens * price.completion;
  return { microUsd: micro <= 0 ? 0 : Math.ceil(Number(micro.toFixed(6))), source };
}

// ── Errors ──────────────────────────────────────────────────────────────────────────────────────────────────────

export const ERROR_KINDS = ["upstream", "rate_limited", "credits", "auth", "capability", "bad_request"] as const;
export type ErrorKind = (typeof ERROR_KINDS)[number];

/** Optional request features a chosen model may lack; the client retries once without the one that failed. */
export const CAPABILITIES = ["tools", "structured_output", "cache_control", "reasoning"] as const;
export type Capability = (typeof CAPABILITIES)[number];

export type ClassifiedError = {
  kind: ErrorKind;
  /** Retry (≤ 2, before the first byte) may help: 408, 429, 5xx, a mid-stream provider error. */
  retryable: boolean;
  /** For `capability`: the feature to drop, or null when OpenRouter did not say which (then drop the least needed). */
  capability: Capability | null;
  /** A 403 from a moderation check: the caller treats it as a refusal, not an outage. */
  moderated: boolean;
  status: number;
  message: string;
  /**
   * FIX-C D: a `capability` error about the reasoning EFFORT value (the model rejects this value, e.g. "none"), not
   * about reasoning itself: the client retries with the next accepted value instead of dropping `reasoning`.
   */
  effort?: boolean;
  /** FIX-C D: `error.metadata` as text (≤ 500 chars), to find which model of a `models[]` list an error names. */
  detail?: string;
};

const NOT_SUPPORTED = /(not supported|unsupported|does not support|doesn'?t support|no endpoints found that (support|can handle)|not available for this model|is not enabled for)/i;
const CAPABILITY_WORDS: ReadonlyArray<[Capability, RegExp]> = [
  ["tools", /\b(tool use|tool_choice|tool calling|tools|function calling|functions)\b/i],
  ["structured_output", /\b(response_format|structured outputs?|json_schema|json schema|json mode)\b/i],
  ["cache_control", /\b(cache_control|prompt caching|caching)\b/i],
  ["reasoning", /\b(reasoning|thinking)\b/i],
];

/** Which capability an error message says is missing (null = a capability error that names none). */
export function capabilityInMessage(message: string): Capability | null | undefined {
  if (!NOT_SUPPORTED.test(message)) return undefined;
  for (const [cap, re] of CAPABILITY_WORDS) if (re.test(message)) return cap;
  // "No endpoints found that can handle the requested parameters." names no parameter.
  return /requested parameters|parameters/i.test(message) ? null : undefined;
}

const EFFORT_WORD = /(?<![a-z])effort(?![a-z])/i; // also `reasoning_effort`, `reasoning.effort`
const EFFORT_VALUE = /\b(none|minimal|low|medium|high|xhigh|max)\b/i;

function safeJson(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    return "";
  }
}

function numericCode(code: number | string | undefined, status: number): number {
  const n = typeof code === "number" ? code : Number(code);
  return Number.isInteger(n) && n >= 100 && n <= 599 ? n : status;
}

/**
 * Maps an OpenRouter failure to what the coach does about it (interface-check §0): 429 → rate_limited; 402 → credits
 * (`fallback{paused}` + Sentry `coach.openrouter_credits`); 401/403 → auth (a key problem; a moderation 403 is flagged);
 * 400/404/422 naming an unsupported tool / response_format / cache / reasoning parameter → capability; 408, 5xx and
 * mid-stream provider errors → upstream (retryable); any other 4xx → bad_request (our request or config is wrong).
 * `status` is the HTTP status (200 for a mid-stream or in-body error: then `error.code` decides).
 */
export function classifyError(input: { status: number; error?: ErrorBody | null; message?: string }): ClassifiedError {
  const message = (input.error?.message ?? input.message ?? "").slice(0, 500);
  const status = input.status === 200 ? numericCode(input.error?.code, 502) : input.status;
  const meta = input.error?.metadata ?? null;
  const detail = meta ? safeJson(meta).slice(0, 500) : undefined;
  const base = { capability: null, moderated: false, status, message, ...(detail ? { detail } : {}) };
  if (status === 429) return { ...base, kind: "rate_limited", retryable: true };
  if (status === 402) return { ...base, kind: "credits", retryable: false };
  if (status === 401) return { ...base, kind: "auth", retryable: false };
  if (status === 403) {
    const moderated = Array.isArray(meta?.reasons) || meta?.flagged_input !== undefined;
    return { ...base, kind: "auth", retryable: false, moderated };
  }
  if (status === 400 || status === 404 || status === 422) {
    // FIX-C D: an error about the effort VALUE ("reasoning.effort 'none' is not supported") steps the effort; one
    // that says reasoning itself is unsupported (no effort value named) drops `reasoning` as before.
    const text = `${message} ${detail ?? ""}`;
    if (EFFORT_WORD.test(text) && (EFFORT_VALUE.test(text) || !NOT_SUPPORTED.test(text))) {
      return { ...base, kind: "capability", retryable: false, capability: "reasoning", effort: true };
    }
    const cap = capabilityInMessage(message);
    if (cap !== undefined) return { ...base, kind: "capability", retryable: false, capability: cap };
    return { ...base, kind: "bad_request", retryable: false };
  }
  if (status === 408 || status >= 500) return { ...base, kind: "upstream", retryable: true };
  return { ...base, kind: "bad_request", retryable: false };
}

/** `Retry-After` (seconds or an HTTP date) in ms, or null. */
export function retryAfterMs(header: string | null | undefined, nowMs: number): number | null {
  if (!header) return null;
  const secs = Number(header);
  if (Number.isFinite(secs) && secs >= 0) return Math.round(secs * 1000);
  const at = Date.parse(header);
  return Number.isFinite(at) ? Math.max(0, at - nowMs) : null;
}

/** How long to wait before retry `attempt` (0-based), or null when the error must not be retried. */
export function retryDelayMs(err: ClassifiedError, attempt: number, retryAfter: number | null): number | null {
  if (!err.retryable || attempt >= OPENROUTER_MAX_RETRIES) return null;
  if (retryAfter !== null) return retryAfter > OPENROUTER_MAX_RETRY_AFTER_MS ? null : retryAfter;
  return OPENROUTER_BACKOFF_MS[attempt] ?? OPENROUTER_BACKOFF_MS[1];
}

// ── Capabilities ────────────────────────────────────────────────────────────────────────────────────────────────

/** The capabilities a request uses (only those can be dropped). */
export function capabilitiesUsed(req: ChatRequest): Capability[] {
  const used: Capability[] = [];
  if (req.tools && req.tools.length > 0) used.push("tools");
  if (req.response_format) used.push("structured_output");
  if (req.cache_control || req.messages.some((m) => (m.role === "system" || m.role === "user") && Array.isArray(m.content) && m.content.some((p) => p.cache_control)))
    used.push("cache_control");
  if (req.reasoning) used.push("reasoning");
  return used;
}

/**
 * When an error names no capability ("No endpoints found that can handle the requested parameters", which
 * `provider.require_parameters` produces), drop the least needed routing parameter first: structured output (the JSON
 * comes back as text, `extractJson`), then reasoning, then tools. FIX-C D: reasoning is no longer first: without an
 * explicit effort a model that reasons by default can spend all of max_tokens on reasoning and answer nothing.
 * `cache_control` is content, not a routing parameter, so only an error naming it drops it.
 */
const DROP_ORDER: readonly Capability[] = ["structured_output", "reasoning", "tools"];
export function capabilityToDrop(req: ChatRequest, named: Capability | null): Capability | null {
  const used = capabilitiesUsed(req);
  if (named) return used.includes(named) ? named : null;
  return DROP_ORDER.find((c) => used.includes(c)) ?? null;
}

const SUPPORTED_PARAMETER: Record<Capability, readonly string[]> = {
  tools: ["tools"],
  structured_output: ["response_format", "structured_outputs"],
  cache_control: [],
  reasoning: ["reasoning", "include_reasoning"],
};
/**
 * From a `GET /models` entry: the capabilities its endpoints advertise (`supported_parameters`). `cache_control` is
 * not advertised there, so it is never reported missing from metadata (only from an error).
 */
export function capabilitiesFromSupportedParameters(params: readonly string[]): Record<Capability, boolean> {
  const has = new Set(params);
  const out = {} as Record<Capability, boolean>;
  for (const cap of CAPABILITIES) {
    const names = SUPPORTED_PARAMETER[cap];
    out[cap] = names.length === 0 || names.some((n) => has.has(n));
  }
  return out;
}

function stripPartCache(content: string | TextPart[]): string | TextPart[] {
  if (typeof content === "string") return content;
  return content.map((p) => (p.cache_control ? { type: p.type, text: p.text } : p));
}

/**
 * A copy of `req` without one capability. Without tools the history's tool turns are folded into plain text (the
 * provider would reject `role:"tool"` messages on a model with no tool support); without structured output a system
 * message asks for the JSON in plain text (`jsonOnlyInstruction`), which the caller parses with `extractJson`.
 */
export function stripCapability(req: ChatRequest, cap: Capability): ChatRequest {
  const out: ChatRequest = { ...req, messages: [...req.messages] };
  switch (cap) {
    case "tools": {
      delete out.tools;
      delete out.tool_choice;
      delete out.parallel_tool_calls;
      out.messages = out.messages.map((m): ChatMessage => {
        if (m.role === "tool") return { role: "user", content: `[tool result ${m.tool_call_id}] ${m.content}` };
        if (m.role === "assistant" && m.tool_calls?.length) {
          const calls = m.tool_calls.map((c) => `[called ${c.function.name} ${c.function.arguments}]`).join(" ");
          return { role: "assistant", content: [m.content ?? "", calls].filter(Boolean).join(" ") };
        }
        return m;
      });
      return out;
    }
    case "structured_output": {
      const format = out.response_format;
      delete out.response_format;
      if (format?.type === "json_schema") out.messages.push({ role: "system", content: jsonOnlyInstruction(format.json_schema.schema) });
      else if (format) out.messages.push({ role: "system", content: jsonOnlyInstruction(null) });
      return out;
    }
    case "cache_control": {
      delete out.cache_control;
      out.messages = out.messages.map((m): ChatMessage => (m.role === "system" || m.role === "user" ? { ...m, content: stripPartCache(m.content) } : m));
      return out;
    }
    case "reasoning": {
      delete out.reasoning;
      return out;
    }
  }
}

// ── JSON without structured output ──────────────────────────────────────────────────────────────────────────────

export function jsonOnlyInstruction(schema: Record<string, unknown> | null): string {
  const tail = schema ? ` It must match this JSON Schema exactly:\n${JSON.stringify(schema)}` : "";
  return `Reply with one JSON object only: no prose, no markdown and no code fences.${tail}`;
}

/** The JSON value in a model's text: the whole text, a ```json fence, or the outermost `{…}`; null when none parses. */
export function extractJson(text: string | null | undefined): unknown {
  if (!text) return null;
  const candidates: string[] = [text.trim()];
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  if (fence?.[1]) candidates.push(fence[1].trim());
  const first = text.indexOf("{");
  const last = text.lastIndexOf("}");
  if (first >= 0 && last > first) candidates.push(text.slice(first, last + 1));
  for (const c of candidates) {
    try {
      return JSON.parse(c) as unknown;
    } catch {
      // try the next candidate
    }
  }
  return null;
}

// ── Env parsing (shared by the web and the worker so both read the same names the same way) ─────────────────────

/** `COACH_*_FALLBACK_MODELS`: a comma list of model ids (empty or unset → none). */
export function parseModelList(raw: string | undefined): string[] {
  if (!raw) return [];
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

export class OpenRouterConfigError extends Error {
  override name = "OpenRouterConfigError";
}

function parseJsonEnv<T>(name: string, raw: string | undefined, schema: z.ZodType<T>): T | null {
  if (!raw || raw.trim() === "") return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    throw new OpenRouterConfigError(`${name} is not valid JSON`);
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new OpenRouterConfigError(`${name} is invalid: ${parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"} ${i.message}`).join("; ")}`);
  return parsed.data;
}

/** `COACH_OPENROUTER_PROVIDER_PREFS`: OpenRouter's `provider` object as JSON. */
export const parseProviderPrefs = (raw: string | undefined): ProviderPrefs | null => parseJsonEnv("COACH_OPENROUTER_PROVIDER_PREFS", raw, ProviderPrefs);
/** `COACH_MODEL_PRICES`: the per-model price fallback (USD per MTok). */
export const parsePriceTable = (raw: string | undefined): PriceTable | null => parseJsonEnv("COACH_MODEL_PRICES", raw, PriceTable);

/** `on` / `off` switches (`1`/`0`, `true`/`false` too); unset → the default. */
export function parseSwitch(name: string, raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw.trim() === "") return fallback;
  const v = raw.trim().toLowerCase();
  if (v === "on" || v === "1" || v === "true") return true;
  if (v === "off" || v === "0" || v === "false") return false;
  throw new OpenRouterConfigError(`${name} must be on or off`);
}

export function parsePositiveInt(name: string, raw: string | undefined, fallback: number, max: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0 || n > max) throw new OpenRouterConfigError(`${name} must be an integer in 1..${max}`);
  return n;
}

/** `COACH_EFFORT` (web chat) / `COACH_TEXT_EFFORT` (worker review text, web hint wording): unset → `fallback`. */
export function parseEffort(raw: string | undefined, fallback: ReasoningEffort, name = "COACH_EFFORT"): ReasoningEffort {
  if (raw === undefined || raw.trim() === "") return fallback;
  const parsed = ReasoningEffort.safeParse(raw.trim());
  if (!parsed.success) throw new OpenRouterConfigError(`${name} must be one of ${REASONING_EFFORTS.join(", ")}`);
  return parsed.data;
}

/** `https://…` (or `http://` on loopback, for the local fake server), without a trailing slash. */
export function normaliseBaseUrl(raw: string): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new OpenRouterConfigError("OPENROUTER_BASE_URL is not a URL");
  }
  const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) throw new OpenRouterConfigError("OPENROUTER_BASE_URL must be https (http only on loopback)");
  return url.href.replace(/\/+$/, "");
}

/**
 * The `models` / `model` pair for a request: the primary model first, then the fallbacks (deduplicated). OpenRouter
 * tries them in order and bills the one that answered (`response.model`).
 */
export function modelFields(primary: string, fallbacks: readonly string[]): Pick<ChatRequest, "model" | "models"> {
  const rest = fallbacks.filter((m) => m !== primary);
  return rest.length === 0 ? { model: primary } : { model: primary, models: [primary, ...new Set(rest)] };
}

/**
 * Provider prefs for one request. `data_collection: "deny"` unless the env set it (FIX-2, verify-2 SEC F1: the request
 * carries the member's question, earlier Q&A and game facts, so OpenRouter routes it only to endpoints that do not
 * retain or train on prompts; `COACH_OPENROUTER_PROVIDER_PREFS` may tighten it further, e.g. `{"zdr":true}`, or set
 * "allow" on purpose). With tools or a response_format, `require_parameters: true` (unless the env set it) so
 * OpenRouter never routes to an endpoint that would silently ignore them; when none qualifies the request fails with a
 * capability error and the client retries without that capability.
 */
export const DEFAULT_DATA_COLLECTION = "deny" as const;
export function providerFor(req: Pick<ChatRequest, "tools" | "response_format">, prefs: ProviderPrefs | null): ProviderPrefs {
  const needs = Boolean(req.tools?.length || req.response_format);
  const out: ProviderPrefs = { ...(prefs ?? {}) };
  if (out.data_collection === undefined) out.data_collection = DEFAULT_DATA_COLLECTION;
  if (needs && out.require_parameters === undefined) out.require_parameters = true;
  return out;
}

// ── Process-level capability map ────────────────────────────────────────────────────────────────────────────────

/**
 * What each model is known to lack, for the process lifetime (interface-check §0). One instance per process (the web
 * keeps its own, the worker its own); keyed by the requested primary model id.
 */
export class CapabilityMap {
  private readonly off = new Map<string, Map<Capability, string>>();
  /** FIX-C D: effort values a model rejected (HTTP 400), with the reason, and values it answered with. */
  private readonly effortsRejected = new Map<string, Map<ReasoningEffort, string>>();
  private readonly effortsAccepted = new Map<string, Set<ReasoningEffort>>();

  markEffortRejected(model: string, effort: ReasoningEffort, reason: string): void {
    let m = this.effortsRejected.get(model);
    if (!m) {
      m = new Map();
      this.effortsRejected.set(model, m);
    }
    m.set(effort, reason.slice(0, 200));
    this.effortsAccepted.get(model)?.delete(effort);
  }

  markEffortAccepted(model: string, effort: ReasoningEffort): void {
    if (this.effortsRejected.get(model)?.has(effort)) return;
    let s = this.effortsAccepted.get(model);
    if (!s) {
      s = new Set();
      this.effortsAccepted.set(model, s);
    }
    s.add(effort);
  }

  /** True when any of `models` is known to reject `effort`. */
  isEffortRejected(models: readonly string[], effort: ReasoningEffort): boolean {
    return models.some((m) => this.effortsRejected.get(m)?.has(effort) ?? false);
  }

  /** True when one of `models` has answered a request with `effort`. */
  isEffortAccepted(models: readonly string[], effort: ReasoningEffort): boolean {
    return models.some((m) => this.effortsAccepted.get(m)?.has(effort) ?? false);
  }

  /**
   * The effort to send for `wanted` to a request naming `models` (the primary and its fallbacks): `wanted` unless one
   * of them rejected it, else the nearest higher value none rejected, else the nearest lower one; null when every
   * value is rejected (send no `reasoning`). `below` keeps the answer strictly under that value (the lowered retry);
   * `exclude` treats more values as rejected for this call only.
   */
  effortFor(models: readonly string[], wanted: ReasoningEffort, opts: { below?: ReasoningEffort; exclude?: ReadonlySet<ReasoningEffort> } = {}): ReasoningEffort | null {
    const limit = opts.below === undefined ? EFFORTS_ASCENDING.length : effortRank(opts.below);
    const ok = (e: ReasoningEffort) => effortRank(e) < limit && !this.isEffortRejected(models, e) && !(opts.exclude?.has(e) ?? false);
    const start = effortRank(wanted);
    for (let i = start; i < EFFORTS_ASCENDING.length; i += 1) if (ok(EFFORTS_ASCENDING[i]!)) return EFFORTS_ASCENDING[i]!;
    for (let i = start - 1; i >= 0; i -= 1) if (ok(EFFORTS_ASCENDING[i]!)) return EFFORTS_ASCENDING[i]!;
    return null;
  }

  /** What is known about efforts, per model (logs and tests). */
  effortSnapshot(): Record<string, { rejected: ReasoningEffort[]; accepted: ReasoningEffort[] }> {
    const out: Record<string, { rejected: ReasoningEffort[]; accepted: ReasoningEffort[] }> = {};
    for (const model of new Set([...this.effortsRejected.keys(), ...this.effortsAccepted.keys()])) {
      out[model] = { rejected: [...(this.effortsRejected.get(model)?.keys() ?? [])], accepted: [...(this.effortsAccepted.get(model) ?? [])] };
    }
    return out;
  }

  isOff(model: string, cap: Capability): boolean {
    return this.off.get(model)?.has(cap) ?? false;
  }

  markOff(model: string, cap: Capability, reason: string): void {
    let caps = this.off.get(model);
    if (!caps) {
      caps = new Map();
      this.off.set(model, caps);
    }
    caps.set(cap, reason.slice(0, 200));
  }

  /** Marks off every capability the model's `supported_parameters` do not list. */
  learnFromMetadata(model: string, params: readonly string[]): void {
    const caps = capabilitiesFromSupportedParameters(params);
    for (const cap of CAPABILITIES) if (!caps[cap]) this.markOff(model, cap, "not in supported_parameters");
  }

  offFor(model: string): Capability[] {
    return [...(this.off.get(model)?.keys() ?? [])];
  }

  snapshot(): Record<string, Partial<Record<Capability, string>>> {
    const out: Record<string, Partial<Record<Capability, string>>> = {};
    for (const [model, caps] of this.off) out[model] = Object.fromEntries(caps);
    return out;
  }

  clear(): void {
    this.off.clear();
    this.effortsRejected.clear();
    this.effortsAccepted.clear();
  }
}

/** Applies what `map` knows about `model` before the first attempt. Returns the request and what was dropped. */
export function applyKnownCapabilities(req: ChatRequest, model: string, map: CapabilityMap): { request: ChatRequest; dropped: Capability[] } {
  let request = req;
  const dropped: Capability[] = [];
  for (const cap of capabilitiesUsed(req)) {
    if (map.isOff(model, cap)) {
      request = stripCapability(request, cap);
      dropped.push(cap);
    }
  }
  return { request, dropped };
}

// ── Reasoning effort (FIX-C D) ──────────────────────────────────────────────────────────────────────────────────
//
// Every chat and review-text request carries `reasoning: {effort}` (COACH_EFFORT / COACH_TEXT_EFFORT): without it,
// models that reason by default can spend the whole `max_tokens` on reasoning and return no content. Per call:
//   - a 400 naming the effort value (or a bare 400 on a value this model never answered with: one guess) → retry with
//     the next value up (none < minimal < low < medium < high < xhigh < max); after EFFORT_MAX_STEPS steps the
//     parameter is dropped. A rejection is remembered for the process (`CapabilityMap`) against the model the error
//     names, else the requested model; a guess is remembered only once the stepped retry succeeds;
//   - a 400 saying reasoning itself is unsupported → `reasoning` dropped (the capability path, `capabilityFallbacks`);
//   - an answer cut at `max_tokens` with no content and no tool call → ONE retry at the lowest value under the one used
//     that the model is not known to reject; a second such answer (or no lower value) ends with `emptyReason`.

/** Why an answer has no content although the call succeeded: every `max_tokens` went to reasoning. */
export const EMPTY_REASON_MAX_TOKENS = "max_tokens_no_content" as const;
export type EmptyReason = typeof EMPTY_REASON_MAX_TOKENS;

export type EffortFallbackReason = "remembered" | "rejected" | "max_tokens_no_content";
/** One effort change of a call: `to: null` = sent without `reasoning`. */
export type EffortFallback = { from: ReasoningEffort; to: ReasoningEffort | null; reason: EffortFallbackReason };

/** Effort steps per call after rejections (then the parameter is dropped). */
export const EFFORT_MAX_STEPS = 2;

/** An answer stopped by `max_tokens` with no content and no tool call (the whole budget went to reasoning). */
export function noContentAtLimit(a: { text: string; toolCalls: number; refusal: string | null | undefined; finishReason: string | null | undefined }): boolean {
  return stopReasonOf(a.finishReason, a.refusal) === "max_tokens" && a.text.trim() === "" && a.toolCalls === 0;
}

/** The model of `models` an error's message or metadata names (the longest match), or null. */
export function modelNamedIn(err: Pick<ClassifiedError, "message" | "detail">, models: readonly string[]): string | null {
  const text = `${err.message} ${err.detail ?? ""}`;
  return [...models].sort((a, b) => b.length - a.length).find((m) => text.includes(m)) ?? null;
}

/** The effort of one call (its attempts and retries). Shared by the web chat client and the worker's text client. */
export class EffortPlan {
  /** The effort the next attempt sends; null = no `reasoning` parameter. */
  current: ReasoningEffort | null;
  /** COACH_EFFORT / COACH_TEXT_EFFORT; null when the model is known to lack reasoning. */
  readonly requested: ReasoningEffort | null;
  readonly fallbacks: EffortFallback[] = [];
  /** The lowered retry after an answer with no content at `max_tokens` was made. */
  emptyRetried = false;
  private steps = 0;
  private guess: { effort: ReasoningEffort; model: string; reason: string } | null = null;
  private below: ReasoningEffort | undefined;
  private readonly tried = new Set<ReasoningEffort>();

  constructor(
    private readonly map: CapabilityMap,
    private readonly models: readonly string[],
    wanted: ReasoningEffort | null,
  ) {
    this.requested = wanted;
    this.current = wanted === null ? null : map.effortFor(models, wanted);
    if (wanted !== null && this.current !== wanted) this.fallbacks.push({ from: wanted, to: this.current, reason: "remembered" });
  }

  /** True when an effort was asked for and the request now goes without `reasoning`. */
  get dropped(): boolean {
    return this.requested !== null && this.current === null;
  }

  /** `req` with `reasoning: {effort: current}`, or without `reasoning` when current is null. */
  apply(req: ChatRequest): ChatRequest {
    const out: ChatRequest = { ...req };
    if (this.current === null) delete out.reasoning;
    else out.reasoning = { effort: this.current };
    return out;
  }

  /** The capability path dropped `reasoning` (the model lacks it). */
  disable(): void {
    this.current = null;
  }

  /** After a failed attempt: true when the effort changed and the request goes again (with `apply`). */
  onError(err: ClassifiedError): boolean {
    const used = this.current;
    if (used === null) return false;
    const rejected = err.kind === "capability" && err.capability === "reasoning" && err.effort === true;
    const bare400 = !rejected && err.kind === "bad_request" && err.status === 400 && this.guess === null && !this.map.isEffortAccepted(this.models, used);
    if (!rejected && !bare400) return false;
    const model = modelNamedIn(err, this.models) ?? this.models[0]!;
    if (rejected) this.map.markEffortRejected(model, used, err.message);
    else this.guess = { effort: used, model, reason: err.message };
    this.tried.add(used);
    if (this.steps >= EFFORT_MAX_STEPS) {
      // The lowered retry never goes without `reasoning`: a model that reasons by default would reason again.
      if (this.below !== undefined) return false;
      this.current = null;
      this.fallbacks.push({ from: used, to: null, reason: "rejected" });
      return true;
    }
    this.steps += 1;
    const next = this.map.effortFor(this.models, used, { below: this.below, exclude: this.tried });
    if (next === null && this.below !== undefined) return false;
    this.current = next;
    this.fallbacks.push({ from: used, to: next, reason: "rejected" });
    return true;
  }

  /** After an answer: remembers the accepted value (and confirms a guessed rejection). */
  onSuccess(servedModel: string | null | undefined): void {
    if (this.guess) {
      this.map.markEffortRejected(this.guess.model, this.guess.effort, this.guess.reason);
      this.guess = null;
    }
    if (this.current !== null) this.map.markEffortAccepted(servedModel || this.models[0]!, this.current);
  }

  /** An answer with no content at `max_tokens`: true when ONE retry at a lower, known-accepted effort should follow. */
  lowerAfterEmpty(): boolean {
    if (this.emptyRetried) return false;
    this.emptyRetried = true;
    const used = this.current;
    if (used === null) return false;
    // FIX-C round 6: only a lower value the model is KNOWN to accept. Reasoning-mandatory models (GLM 5.3) reject
    // "none" and "minimal" with HTTP 400, so the old step down could never succeed; the callers then retry with a
    // larger token budget instead.
    const next = EFFORTS_ASCENDING.slice(0, effortRank(used)).find((e) => this.map.isEffortAccepted(this.models, e)) ?? null;
    if (next === null) return false;
    this.below = used;
    this.current = next;
    this.fallbacks.push({ from: used, to: next, reason: EMPTY_REASON_MAX_TOKENS });
    return true;
  }
}

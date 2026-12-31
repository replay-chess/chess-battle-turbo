// The coach's LLM interface (phase-07 plan §7.4, §12.2; OpenRouter per the orchestrator's decision, interface-check
// §0). Both providers implement `LlmProvider`: `openrouter.ts` (OpenRouter's chat completions over fetch) and
// `mock.ts` (scripted answers for tests, k6 and local runs). A stream is an async iterator of events plus `final()`:
//
//   for await (const ev of llm.stream(req)) { … }    text | tool_call | usage | stop
//   const done = await stream.final();                served model, the assistant turn to append unchanged, usage, cost
//
// Messages are OpenRouter's wire messages (OpenAI-compatible): the tool loop appends `final().message` unchanged and
// one `{role:"tool"}` message per call (plan D14, F-LLM-5). The plumbing both providers share (`createLlmStream`) is
// here too, so this module has no provider code and imports nothing server-only.
import type {
  AssistantMessage,
  Capability,
  ChatMessage,
  ClassifiedError,
  CostSource,
  EffortFallback,
  EmptyReason,
  ErrorKind,
  ReasoningEffort,
  StopReason,
  TextPart,
  ToolDef,
  TokenUsage,
} from "@repo/contracts/internal/openrouter";

export type { AssistantMessage, Capability, ChatMessage, EffortFallback, EmptyReason, ErrorKind, ReasoningEffort, StopReason, TextPart, ToolDef, TokenUsage };

export const LLM_PROVIDERS = ["openrouter", "mock"] as const;
export type LlmProviderName = (typeof LLM_PROVIDERS)[number];

/** `x-rc-fault` coach modes the mock plays (plan §11.4, §12.2). The OpenRouter provider ignores them. */
export const MOCK_FAULTS = [
  "normal",
  "unverified_once",
  "unverified_twice",
  "slow",
  "tool_round",
  "refusal",
  "llm_down",
  "timeout",
  "max_tokens",
  "injection_echo",
] as const;
export type MockFault = (typeof MOCK_FAULTS)[number];

export function isMockFault(value: unknown): value is MockFault {
  return typeof value === "string" && (MOCK_FAULTS as readonly string[]).includes(value);
}

/**
 * What the caller knows about the question, for the mock's script choice. The OpenRouter provider never sends these:
 * the model sees only `messages`.
 */
export type LlmHints = {
  chipKey?: string;
  question?: string;
  fault?: MockFault;
  /** 1 for the first draft, 2 for the regenerate (the mock also infers 2 from a trailing system message). */
  attempt?: number;
  /** The asked position, for the mock's `tool_round` calls. */
  fen?: string;
  /** The build canary (`RC-CANARY-<8 hex>`) for `injection_echo`; else read from the system message. */
  canary?: string;
  /** Facts the mock may template a verifiable answer from when no script matches. */
  grounded?: { askedMove?: string; label?: string; bestMove?: string };
  /** `unverified_twice`: the index of the failing sentence on the second draft (0 → fallback, ≥ 2 → truncated). */
  unverifiedAt?: number;
  /** With `responseFormat`: the JSON value the mock answers with (the caller's template, e.g. hint wording). */
  json?: unknown;
  /** Coach catalogue: the turn's claims, so the mock can answer in the contract's shape (ids it may cite). */
  claims?: readonly { id: string; kind: string; key: string; text: string }[];
};

/** `chat` = the coach (COACH_CHAT_MODEL), `text` = short wording such as the LLM hint (COACH_TEXT_MODEL). */
export type LlmPurpose = "chat" | "text";

export type LlmRequest = {
  purpose: LlmPurpose;
  messages: ChatMessage[];
  tools?: ToolDef[];
  /** Default `auto` when tools are given. */
  toolChoice?: "auto" | "none";
  /** Default true: the coach runs parallel calls concurrently and answers them in one turn (plan §8.6). */
  parallelToolCalls?: boolean;
  /** Structured output (zod → JSON schema by the caller). Without support, the JSON comes back as text. */
  responseFormat?: { name: string; schema: Record<string, unknown>; strict?: boolean };
  /** Default COACH_MAX_TOKENS. */
  maxTokens?: number;
  /**
   * FIX-C D: reasoning continuity in a tool loop (the caller sets it from the `coach-reasoning` flag). True: the
   * assistant turns' `reasoning_details` / `reasoning` go back unchanged (plan D14). False (default): they are stripped
   * from the request (fewer input tokens). The effort itself is ALWAYS sent: `reasoning: {effort}` with COACH_EFFORT
   * (purpose chat) or COACH_TEXT_EFFORT (purpose text), whatever this field says.
   */
  reasoningContinuity?: boolean;
  /** @deprecated FIX-C D: read as `reasoningContinuity` (it no longer switches the effort on or off). */
  reasoning?: boolean;
  /** Abort: the caller's stop (client gone, beacon, deadline). The stream ends with `stop{aborted}`, never throws. */
  signal?: AbortSignal;
  hints?: LlmHints;
};

export type LlmToolCall = {
  id: string;
  name: string;
  /** The raw JSON string the model produced (validate with zod before use: plan §7.4 rules). */
  arguments: string;
  /** `JSON.parse(arguments)`, or null when it does not parse. */
  input: unknown;
};

export type LlmUsage = TokenUsage & {
  /** True when the stream was cut before OpenRouter's usage chunk: tokens are estimated from the bytes sent and read. */
  estimated: boolean;
};

export type LlmEvent =
  | { type: "text"; delta: string }
  | ({ type: "tool_call"; index: number } & LlmToolCall)
  | { type: "usage"; usage: LlmUsage }
  | { type: "stop"; reason: StopReason; nativeReason: string | null; category: string | null };

export type LlmFinal = {
  provider: LlmProviderName;
  /** The model that answered (`response.model`; with fallbacks it may differ from the requested one). */
  model: string;
  requestedModel: string;
  text: string;
  refusal: string | null;
  toolCalls: LlmToolCall[];
  /** The assistant turn exactly as received: append it unchanged in a tool loop. */
  message: AssistantMessage;
  stop: StopReason;
  nativeFinishReason: string | null;
  /** For a refusal: the provider's native finish reason, else `content_filter` (or `moderation` for a flagged input). */
  refusalCategory: string | null;
  usage: LlmUsage;
  cost: { microUsd: number; source: CostSource };
  /** Capabilities this request went without (known off for the model, or dropped after a capability error). */
  capabilityFallbacks: Capability[];
  attempts: number;
  generationId: string | null;
  firstTokenMs: number | null;
  latencyMs: number;
  // FIX-C D (additive; the OpenRouter provider always sets them, the mock leaves them out):
  /** COACH_EFFORT / COACH_TEXT_EFFORT for this purpose (null when the model is known to lack reasoning). */
  requestedEffort?: ReasoningEffort | null;
  /** The effort the answering request sent (null = sent without `reasoning`). */
  effort?: ReasoningEffort | null;
  /** Each effort change of this call: remembered from an earlier rejection, a 400 rejection, the empty-answer retry. */
  effortFallbacks?: EffortFallback[];
  /** True when the call was retried once at a lower effort after an answer with no content at `max_tokens`. */
  emptyRetry?: boolean;
  /**
   * Set when the call ends with no content because every `max_tokens` went to reasoning (after the one lowered retry):
   * `stop` is then `max_tokens` with empty text. The pipeline maps it to `fallback{unverified}` and logs this reason.
   */
  emptyReason?: EmptyReason | null;
};

export type LlmStream = AsyncIterable<LlmEvent> & {
  /** Resolves when the stream has ended (draining it if nobody iterates); rejects with the stream's `LlmError`. */
  final(): Promise<LlmFinal>;
  /** Same as aborting the request's signal. */
  abort(reason?: string): void;
};

export type LlmProvider = {
  readonly name: LlmProviderName;
  stream(req: LlmRequest): LlmStream;
  /** A non-streaming call (hint wording); same events are not exposed, only the final result. */
  complete(req: LlmRequest): Promise<LlmFinal>;
};

/** A failure the caller maps to its fallback paths (plan §7.4; interface-check §0). Aborts are never errors. */
export class LlmError extends Error {
  override name = "LlmError";
  readonly kind: ErrorKind;
  readonly status: number;
  readonly retryable: boolean;
  readonly capability: Capability | null;
  /** True when nothing (no text, no tool call) had been emitted when it failed. */
  readonly beforeFirstByte: boolean;
  /** `Retry-After` of a 429, when given. */
  readonly retryAfterSec: number | null;
  readonly attempts: number;
  /**
   * FIX-3 (verify-3 M1): what a call that failed AFTER output started still cost (estimated: the prompt counted once
   * the provider answered, the completion from the text read), so the caller charges it. Null before the first byte.
   */
  readonly spent: { usage: LlmUsage; model: string; cost: LlmFinal["cost"] } | null;

  constructor(
    err: ClassifiedError,
    opts: { beforeFirstByte: boolean; retryAfterSec?: number | null; attempts: number; spent?: { usage: LlmUsage; model: string; cost: LlmFinal["cost"] } | null },
  ) {
    super(`openrouter ${err.kind} (${err.status}): ${err.message}`);
    this.kind = err.kind;
    this.status = err.status;
    this.retryable = err.retryable;
    this.capability = err.capability;
    this.beforeFirstByte = opts.beforeFirstByte;
    this.retryAfterSec = opts.retryAfterSec ?? null;
    this.attempts = opts.attempts;
    this.spent = opts.spent ?? null;
  }
}

export class LlmConfigError extends Error {
  override name = "LlmConfigError";
}

/** Resolved settings of the OpenRouter provider (built from env by `index.ts`). */
export type OpenRouterSettings = {
  apiKey: string;
  baseUrl: string;
  chatModel: string;
  /** Null when COACH_TEXT_MODEL is unset: a `text` request then fails with a config error. */
  textModel: string | null;
  chatFallbackModels: string[];
  textFallbackModels: string[];
  providerPrefs: import("@repo/contracts/internal/openrouter").ProviderPrefs | null;
  prices: import("@repo/contracts/internal/openrouter").PriceTable | null;
  promptCache: boolean;
  systemCacheTtl: "5m" | "1h";
  /** COACH_EFFORT (default low): `reasoning.effort` of every chat request (FIX-C D: always sent). */
  effort: ReasoningEffort;
  /** COACH_TEXT_EFFORT: `reasoning.effort` of every text request (the hint wording); unset → low (chat-only callers). */
  textEffort?: ReasoningEffort;
  maxTokens: number;
  /** Per attempt (connect to last byte); the coach's own deadlines (§7.4) are shorter and come in through `signal`. */
  timeoutMs: number;
};

/** A text part the providers that support caching keep warm (system, game facts). `ttl` defaults to 5 min (D21). */
export function cachedText(text: string, ttl?: "5m" | "1h"): TextPart {
  return { type: "text", text, cache_control: ttl === "1h" ? { type: "ephemeral", ttl: "1h" } : { type: "ephemeral" } };
}

// ── Stream plumbing ─────────────────────────────────────────────────────────────────────────────────────────────

export type Emit = (event: LlmEvent) => void;

/**
 * Turns a producer into an `LlmStream`. `run` starts on the first iteration (or `final()`), pushes events through
 * `emit` and resolves with the final result; it receives a signal that fires on the caller's abort, `abort()` or the
 * consumer leaving the loop early. Events are buffered, so a slow consumer never loses one.
 */
export function createLlmStream(run: (emit: Emit, signal: AbortSignal) => Promise<LlmFinal>, external?: AbortSignal): LlmStream {
  const controller = new AbortController();
  const onExternal = () => controller.abort(external?.reason ?? "aborted");
  if (external) {
    if (external.aborted) controller.abort(external.reason ?? "aborted");
    else external.addEventListener("abort", onExternal, { once: true });
  }
  const queue: LlmEvent[] = [];
  let waiter: (() => void) | null = null;
  let finished = false;
  let failure: unknown = null;
  let result: Promise<LlmFinal> | null = null;

  const wake = () => {
    const w = waiter;
    waiter = null;
    w?.();
  };
  const start = (): Promise<LlmFinal> => {
    if (!result) {
      result = run((event) => {
        queue.push(event);
        wake();
      }, controller.signal).then(
        (final) => {
          finished = true;
          external?.removeEventListener("abort", onExternal);
          wake();
          return final;
        },
        (error: unknown) => {
          finished = true;
          failure = error;
          external?.removeEventListener("abort", onExternal);
          wake();
          throw error;
        },
      );
      // The iterator reports the error; final() returns the same promise. No unhandled rejection either way.
      result.catch(() => undefined);
    }
    return result;
  };

  return {
    abort(reason?: string) {
      controller.abort(reason ?? "aborted");
    },
    final() {
      return start();
    },
    [Symbol.asyncIterator](): AsyncIterator<LlmEvent> {
      void start();
      return {
        async next(): Promise<IteratorResult<LlmEvent>> {
          for (;;) {
            const event = queue.shift();
            if (event) return { value: event, done: false };
            if (finished) {
              if (failure) throw failure;
              return { value: undefined, done: true };
            }
            await new Promise<void>((resolve) => {
              waiter = resolve;
            });
          }
        },
        async return(): Promise<IteratorResult<LlmEvent>> {
          if (!finished) controller.abort("consumer_left");
          return { value: undefined, done: true };
        },
      };
    },
  };
}

/** Rough token count (≈ 4 characters a token) for usage the provider never reported (an aborted stream). */
export function estimateTokens(chars: number): number {
  return chars <= 0 ? 0 : Math.ceil(chars / 4);
}

/** Total characters of the text a request sends (for estimates). */
export function promptChars(messages: readonly ChatMessage[]): number {
  let n = 0;
  for (const m of messages) {
    if (typeof m.content === "string") n += m.content.length;
    else if (Array.isArray(m.content)) for (const p of m.content) n += p.text.length;
    if (m.role === "assistant" && m.tool_calls) for (const c of m.tool_calls) n += c.function.arguments.length + c.function.name.length;
  }
  return n;
}

/** `JSON.parse` or null. */
export function parseArguments(raw: string): unknown {
  if (raw.trim() === "") return {};
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

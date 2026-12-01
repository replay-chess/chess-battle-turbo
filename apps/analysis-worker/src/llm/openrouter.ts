// The worker's OpenRouter client for REVIEW_TEXT (phase-07 plan §7.8, §8.8 step 3, §7.10; OpenRouter replaces the plan's
// Anthropic layer, interface-check §0). Non-streaming chat completions with structured output: the caller's zod schema
// becomes `response_format: {type:"json_schema"}`; a model without structured output (a capability error) is retried
// once with the schema as a JSON-only instruction and the JSON is read back from the text (`extractJson`). Either way
// the value is validated with the caller's zod schema, so a bad answer is an outcome (`invalid_json`, `schema_mismatch`,
// `refusal`, `max_tokens`) the job turns into its per-field template fallback, never a crash.
//
// Shared with the web client through `@repo/contracts/internal/openrouter`: the wire schemas, the error classifier, the
// retry policy (two retries before any answer for 408/429/5xx), capability stripping and the cost rule (usage.cost,
// else COACH_MODEL_PRICES, else UNKNOWN_MODEL_PRICE × tokens, source "unknown"). No SDK; no model id is written here (COACH_TEXT_MODEL names it).
import {
  applyKnownCapabilities,
  CapabilityMap,
  capabilityToDrop,
  type Capability,
  type ChatMessage,
  type ChatRequest,
  ChatResponse,
  type ClassifiedError,
  classifyError,
  type Cost,
  costMicroUsd,
  ErrorResponse,
  extractJson,
  modelFields,
  OPENROUTER_CHAT_PATH,
  type PriceTable,
  type ProviderPrefs,
  providerFor,
  retryAfterMs,
  retryDelayMs,
  stripCapability,
  toTokenUsage,
  type TokenUsage,
} from "@repo/contracts/internal/openrouter";
import { z } from "zod";

export type WorkerLlmProviderName = "openrouter" | "mock";

/** `REVIEW_TEXT` answers: plan §8.8 asks for `max_tokens 2000`. */
export const TEXT_MAX_TOKENS_DEFAULT = 2_000;
/** Per attempt (plan §7.10: 60 s for the worker). */
export const WORKER_LLM_TIMEOUT_MS = 60_000;

/** Worker mock fault modes (./mock.ts). */
export const WORKER_MOCK_FAULTS = ["normal", "invalid_json", "schema_mismatch", "refusal", "llm_down", "max_tokens", "no_structured"] as const;
export type WorkerMockFault = (typeof WORKER_MOCK_FAULTS)[number];

export type JsonRequest<T> = {
  /** The system prompt (sent as one cached text part when COACH_PROMPT_CACHE is on). */
  system: string;
  /** The facts (and, for a regenerate, the failures to fix) as user messages. */
  messages: ChatMessage[];
  schema: z.ZodType<T>;
  /** `response_format.json_schema.name` (letters, digits, `_`, `-`). */
  schemaName: string;
  maxTokens?: number;
  signal?: AbortSignal;
  /** Mock provider only: the JSON value it answers with, and a fault mode. Never sent to OpenRouter. */
  mock?: { answer?: unknown; fault?: WorkerMockFault };
};

export type JsonOutcome = "ok" | "refusal" | "invalid_json" | "schema_mismatch" | "max_tokens";

export type JsonResult<T> = {
  provider: WorkerLlmProviderName;
  outcome: JsonOutcome;
  value: T | null;
  /** The model's text (for logs of length only; never the facts). */
  raw: string;
  issues: string[];
  model: string;
  requestedModel: string;
  usage: TokenUsage;
  cost: Cost;
  capabilityFallbacks: Capability[];
  attempts: number;
  finishReason: string | null;
  nativeFinishReason: string | null;
  refusalCategory: string | null;
  generationId: string | null;
  latencyMs: number;
};

export type WorkerLlm = {
  readonly name: WorkerLlmProviderName;
  completeJson<T>(req: JsonRequest<T>): Promise<JsonResult<T>>;
};

/** A failure the job retries (30 s, 2 min) and then turns into `textStatus=FALLBACK` (plan §7.8). */
export class LlmError extends Error {
  override name = "LlmError";
  readonly kind: ClassifiedError["kind"];
  readonly status: number;
  readonly retryable: boolean;
  readonly retryAfterSec: number | null;
  readonly attempts: number;
  constructor(err: ClassifiedError, opts: { retryAfterSec?: number | null; attempts: number }) {
    super(`openrouter ${err.kind} (${err.status}): ${err.message}`);
    this.kind = err.kind;
    this.status = err.status;
    this.retryable = err.retryable;
    this.retryAfterSec = opts.retryAfterSec ?? null;
    this.attempts = opts.attempts;
  }
}

export type WorkerOpenRouterSettings = {
  apiKey: string;
  baseUrl: string;
  textModel: string;
  textFallbackModels: string[];
  providerPrefs: ProviderPrefs | null;
  prices: PriceTable | null;
  promptCache: boolean;
  timeoutMs: number;
};

/** This process's knowledge of what each model lacks (process lifetime). */
export const capabilityMap = new CapabilityMap();

/** JSON schema for `response_format`. Strict only when every object lists all its properties as required (OpenAI's rule). */
export function responseSchema(schema: z.ZodType): { schema: Record<string, unknown>; strict: boolean } {
  const json = z.toJSONSchema(schema, { target: "draft-7", io: "output", unrepresentable: "any" }) as Record<string, unknown>;
  delete json.$schema;
  let strict = true;
  const visit = (node: unknown) => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== "object") return;
    const obj = node as Record<string, unknown>;
    if (obj.type === "object" && obj.properties && typeof obj.properties === "object") {
      const keys = Object.keys(obj.properties);
      const required = Array.isArray(obj.required) ? obj.required : [];
      if (keys.some((k) => !required.includes(k))) strict = false;
      if (obj.additionalProperties === undefined) obj.additionalProperties = false;
    }
    Object.values(obj).forEach(visit);
  };
  visit(json);
  return { schema: json, strict };
}

/** Turns the model's text into the caller's value (or the reason it can't). */
export function interpret<T>(schema: z.ZodType<T>, text: string, finish: string | null, refusal: string | null): { outcome: JsonOutcome; value: T | null; issues: string[] } {
  if ((refusal && refusal.trim() !== "") || finish === "content_filter") return { outcome: "refusal", value: null, issues: [] };
  const json = extractJson(text);
  if (json === null) return { outcome: finish === "length" ? "max_tokens" : "invalid_json", value: null, issues: [] };
  const parsed = schema.safeParse(json);
  if (!parsed.success) return { outcome: "schema_mismatch", value: null, issues: parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).slice(0, 20) };
  return { outcome: "ok", value: parsed.data, issues: [] };
}

function abortableSleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });
}

export type WorkerOpenRouterDeps = {
  fetch?: typeof fetch;
  now?: () => number;
  sleep?: (ms: number, signal: AbortSignal | undefined) => Promise<void>;
  capabilities?: CapabilityMap;
};

export function createOpenRouterTextClient(settings: WorkerOpenRouterSettings, deps: WorkerOpenRouterDeps = {}): WorkerLlm {
  const doFetch = deps.fetch ?? fetch;
  const now = deps.now ?? (() => Date.now());
  const sleep = deps.sleep ?? abortableSleep;
  const caps = deps.capabilities ?? capabilityMap;
  const url = `${settings.baseUrl}${OPENROUTER_CHAT_PATH}`;

  async function completeJson<T>(req: JsonRequest<T>): Promise<JsonResult<T>> {
    const started = now();
    const model = settings.textModel;
    const format = responseSchema(req.schema);
    let body: ChatRequest = {
      ...modelFields(model, settings.textFallbackModels),
      messages: [{ role: "system", content: [{ type: "text", text: req.system, cache_control: { type: "ephemeral" } }] }, ...req.messages],
      stream: false,
      max_tokens: req.maxTokens ?? TEXT_MAX_TOKENS_DEFAULT,
      response_format: { type: "json_schema", json_schema: { name: req.schemaName, strict: format.strict, schema: format.schema } },
    };
    const provider = providerFor(body, settings.providerPrefs);
    if (provider) body.provider = provider;
    if (!settings.promptCache) body = stripCapability(body, "cache_control");
    const known = applyKnownCapabilities(body, model, caps);
    body = known.request;
    const dropped: Capability[] = [...known.dropped];
    let attempts = 0;
    let retries = 0;

    for (;;) {
      if (req.signal?.aborted) throw new LlmError(classifyError({ status: 408, message: "aborted" }), { attempts });
      attempts += 1;
      const signal = req.signal ? AbortSignal.any([req.signal, AbortSignal.timeout(settings.timeoutMs)]) : AbortSignal.timeout(settings.timeoutMs);
      let error: ClassifiedError;
      let retryAfter: number | null = null;
      try {
        const res = await doFetch(url, {
          method: "POST",
          headers: { authorization: `Bearer ${settings.apiKey}`, "content-type": "application/json", accept: "application/json" },
          body: JSON.stringify(body),
          signal,
        });
        const generationId = res.headers.get("x-generation-id");
        if (!res.ok) {
          let errBody = null;
          try {
            const parsed = ErrorResponse.safeParse(await res.json());
            errBody = parsed.success ? parsed.data.error : null;
          } catch {
            errBody = null;
          }
          error = classifyError({ status: res.status, error: errBody, message: errBody ? undefined : `HTTP ${res.status}` });
          retryAfter = retryAfterMs(res.headers.get("retry-after"), now());
        } else {
          const parsed = ChatResponse.safeParse(await res.json());
          if (!parsed.success) error = classifyError({ status: 502, message: "malformed response" });
          else if (parsed.data.error) error = classifyError({ status: 200, error: parsed.data.error });
          else if (!parsed.data.choices?.[0]) error = classifyError({ status: 502, message: "response without choices" });
          else {
            const data = parsed.data;
            const choice = data.choices![0]!;
            const text = choice.message.content ?? "";
            const refusal = choice.message.refusal ?? null;
            const usage = toTokenUsage(data.usage);
            const served = data.model ?? model;
            const result = interpret(req.schema, text, choice.finish_reason ?? null, refusal);
            return {
              provider: "openrouter",
              ...result,
              raw: text,
              model: served,
              requestedModel: model,
              usage,
              cost: costMicroUsd(usage, served, settings.prices),
              capabilityFallbacks: dropped,
              attempts,
              finishReason: choice.finish_reason ?? null,
              nativeFinishReason: choice.native_finish_reason ?? null,
              refusalCategory: result.outcome === "refusal" ? (choice.native_finish_reason ?? "content_filter") : null,
              generationId: generationId ?? data.id ?? null,
              latencyMs: now() - started,
            };
          }
        }
      } catch {
        if (req.signal?.aborted) throw new LlmError(classifyError({ status: 408, message: "aborted" }), { attempts });
        error = classifyError({ status: signal.aborted ? 408 : 502, message: signal.aborted ? "request timed out" : "connection failed" });
      }

      if (error.kind === "capability") {
        const cap = capabilityToDrop(body, error.capability);
        if (cap) {
          caps.markOff(model, cap, error.message);
          body = stripCapability(body, cap);
          dropped.push(cap);
          continue;
        }
      }
      if (error.moderated) {
        return {
          provider: "openrouter",
          outcome: "refusal",
          value: null,
          raw: "",
          issues: [],
          model,
          requestedModel: model,
          usage: toTokenUsage(null),
          cost: { microUsd: 0, source: "usage" },
          capabilityFallbacks: dropped,
          attempts,
          finishReason: null,
          nativeFinishReason: null,
          refusalCategory: "moderation",
          generationId: null,
          latencyMs: now() - started,
        };
      }
      const delay = retryDelayMs(error, retries, retryAfter);
      if (delay !== null) {
        retries += 1;
        await sleep(delay, req.signal);
        continue;
      }
      throw new LlmError(error, { retryAfterSec: retryAfter === null ? null : Math.ceil(retryAfter / 1000), attempts });
    }
  }

  return { name: "openrouter", completeJson };
}

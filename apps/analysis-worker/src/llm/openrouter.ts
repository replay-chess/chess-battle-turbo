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
//
// FIX-C D: every request sends `reasoning: {effort: COACH_TEXT_EFFORT}` (default low). A rejected effort value steps to
// the next accepted one and is remembered per model (`EffortPlan`, shared with the web); an answer cut at max_tokens
// with no content is retried ONCE at a lower effort, then comes back as outcome `max_tokens` with `emptyReason`.
import {
  addUsage,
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
  type EffortFallback,
  EffortPlan,
  EMPTY_REASON_MAX_TOKENS,
  type EmptyReason,
  ErrorResponse,
  extractJson,
  modelFields,
  noContentAtLimit,
  OPENROUTER_CHAT_PATH,
  type PriceTable,
  type ProviderPrefs,
  providerFor,
  type ReasoningEffort,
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
  // FIX-C D (additive; the OpenRouter client always sets them):
  /** COACH_TEXT_EFFORT (null when the model is known to lack reasoning). */
  requestedEffort?: ReasoningEffort | null;
  /** The effort the answering request sent (null = without `reasoning`). */
  effort?: ReasoningEffort | null;
  effortFallbacks?: EffortFallback[];
  /** True when the call was retried once at a lower effort after an answer with no content at `max_tokens`. */
  emptyRetry?: boolean;
  /** Set when the answer had no content because every `max_tokens` went to reasoning (outcome `max_tokens`). */
  emptyReason?: EmptyReason | null;
  /** FIX-C round 6: `reasoning.max_tokens` of the answering request (null = the effort form was sent). */
  reasoningBudget?: number | null;
  /** FIX-C round 6: the request's `max_tokens` (content budget + reasoning budget; doubled on the one budget retry). */
  maxTokensSent?: number | null;
  /** FIX-C round 6: the call was retried once with a doubled budget after an answer cut (or empty) at `max_tokens`. */
  budgetRetry?: boolean;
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
  /** COACH_TEXT_EFFORT (default low): `reasoning.effort` of every request (FIX-C D: always sent). */
  effort: ReasoningEffort;
  /**
   * FIX-C round 6 (COACH_TEXT_REASONING_TOKENS, default 2000; 0 = the effort form): `reasoning.max_tokens`, with the
   * request's `max_tokens` = the answer's own budget + this, so the reasoning can never eat the answer. Models that
   * must reason (GLM 5.3 rejects effort "none"/"minimal" and `enabled: false` with HTTP 400) still leave the JSON room.
   */
  reasoningTokens?: number;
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

const SOURCE_RANK: Record<Cost["source"], number> = { usage: 0, price: 1, unknown: 2 };
const worstSource = (a: Cost["source"], b: Cost["source"]): Cost["source"] => (SOURCE_RANK[a] >= SOURCE_RANK[b] ? a : b);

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
    const contentTokens = req.maxTokens ?? TEXT_MAX_TOKENS_DEFAULT;
    /** The reasoning budget form (round 6); false after the provider rejected `reasoning.max_tokens`. */
    let budgetMode = (settings.reasoningTokens ?? 0) > 0;
    const reasoningBudget = settings.reasoningTokens ?? 0;
    let budgetRetried = false;
    let body: ChatRequest = {
      ...modelFields(model, settings.textFallbackModels),
      messages: [{ role: "system", content: [{ type: "text", text: req.system, cache_control: { type: "ephemeral" } }] }, ...req.messages],
      stream: false,
      max_tokens: budgetMode ? contentTokens + reasoningBudget : contentTokens,
      response_format: { type: "json_schema", json_schema: { name: req.schemaName, strict: format.strict, schema: format.schema } },
      // FIX-C D: always explicit (the EffortPlan may change or drop it per model); round 6: a token budget when set.
      reasoning: budgetMode ? { max_tokens: reasoningBudget } : { effort: settings.effort },
    };
    const provider = providerFor(body, settings.providerPrefs);
    if (provider) body.provider = provider;
    if (!settings.promptCache) body = stripCapability(body, "cache_control");
    const known = applyKnownCapabilities(body, model, caps);
    const plan = new EffortPlan(caps, [model, ...settings.textFallbackModels.filter((m) => m !== model)], known.request.reasoning ? settings.effort : null);
    body = budgetMode ? known.request : plan.apply(known.request);
    const dropped: Capability[] = [...known.dropped];
    let attempts = 0;
    let retries = 0;
    /** The first answer when it had no content at max_tokens (it stands if the lowered retry fails). */
    let emptyFirst: JsonResult<T> | null = null;
    let carry: { usage: TokenUsage; cost: Cost } | null = null;

    const effortFields = () => ({
      capabilityFallbacks: plan.dropped && !dropped.includes("reasoning") ? [...dropped, "reasoning" as const] : [...dropped],
      requestedEffort: settings.effort,
      effort: plan.current,
      effortFallbacks: [...plan.fallbacks],
      emptyRetry: plan.emptyRetried,
      reasoningBudget: budgetMode && body.reasoning ? reasoningBudget : null,
      maxTokensSent: body.max_tokens ?? null,
      budgetRetry: budgetRetried,
    });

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
            const own = toTokenUsage(data.usage);
            const served = data.model ?? model;
            const ownCost = costMicroUsd(own, served, settings.prices);
            plan.onSuccess(data.model);
            const empty = noContentAtLimit({ text, toolCalls: choice.message.tool_calls?.length ?? 0, refusal, finishReason: choice.finish_reason });
            const usage: TokenUsage = carry ? addUsage(carry.usage, own) : own;
            const cost: Cost = carry ? { microUsd: carry.cost.microUsd + ownCost.microUsd, source: worstSource(carry.cost.source, ownCost.source) } : ownCost;
            const interpreted = interpret(req.schema, text, choice.finish_reason ?? null, refusal);
            const result: JsonResult<T> = {
              provider: "openrouter",
              ...interpreted,
              raw: text,
              model: served,
              requestedModel: model,
              usage,
              cost,
              attempts,
              finishReason: choice.finish_reason ?? null,
              nativeFinishReason: choice.native_finish_reason ?? null,
              refusalCategory: interpreted.outcome === "refusal" ? (choice.native_finish_reason ?? "content_filter") : null,
              generationId: generationId ?? data.id ?? null,
              latencyMs: now() - started,
              ...effortFields(),
              emptyReason: empty ? EMPTY_REASON_MAX_TOKENS : null,
            };
            // FIX-C round 6: an answer cut at max_tokens (empty, or JSON cut short): ONE retry with the whole budget
            // doubled (the reasoning cap unchanged), which leaves the answer room even when a provider does not
            // honour the cap. A lower effort is tried first only when the model is known to accept it (the old
            // ladder stepped to "none"/"minimal", which reasoning-mandatory models reject). The first answer is paid.
            const cut = empty || result.outcome === "max_tokens";
            if (cut && !budgetMode && empty && plan.lowerAfterEmpty()) {
              carry = { usage, cost };
              emptyFirst = result;
              body = plan.apply(body);
              continue;
            }
            if (cut && !budgetRetried) {
              budgetRetried = true;
              carry = { usage, cost };
              emptyFirst = result;
              body = { ...body, max_tokens: 2 * (body.max_tokens ?? contentTokens) };
              continue;
            }
            return result;
          }
        }
      } catch {
        if (req.signal?.aborted) throw new LlmError(classifyError({ status: 408, message: "aborted" }), { attempts });
        error = classifyError({ status: signal.aborted ? 408 : 502, message: signal.aborted ? "request timed out" : "connection failed" });
      }

      // Round 6: a provider that rejects `reasoning.max_tokens` gets the effort form (the budget stays in max_tokens).
      if (budgetMode && (error.kind === "capability" || error.kind === "bad_request") && error.status === 400 && /reasoning|max_tokens|thinking/i.test(`${error.message} ${error.detail ?? ""}`) && !/mandatory|cannot be disabled/i.test(error.message)) {
        budgetMode = false;
        body = plan.apply({ ...body, reasoning: { effort: settings.effort } });
        continue;
      }
      if (!budgetMode && plan.onError(error)) {
        // A rejected effort value: the next accepted one (remembered per model), or no `reasoning` after the last step.
        body = plan.apply(body);
        continue;
      }
      if (error.kind === "capability") {
        const cap = capabilityToDrop(body, error.capability);
        if (cap) {
          caps.markOff(model, cap, error.message);
          body = stripCapability(body, cap);
          if (cap === "reasoning") plan.disable();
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
          usage: carry?.usage ?? toTokenUsage(null),
          cost: carry?.cost ?? { microUsd: 0, source: "usage" },
          attempts,
          finishReason: null,
          nativeFinishReason: null,
          refusalCategory: "moderation",
          generationId: null,
          latencyMs: now() - started,
          ...effortFields(),
          emptyReason: null,
        };
      }
      const delay = retryDelayMs(error, retries, retryAfter);
      if (delay !== null) {
        retries += 1;
        await sleep(delay, req.signal);
        continue;
      }
      // The lowered retry failed: the empty first answer stands (paid; the job falls back to the templates).
      if (emptyFirst) return { ...emptyFirst, attempts, latencyMs: now() - started, ...effortFields() };
      throw new LlmError(error, { retryAfterSec: retryAfter === null ? null : Math.ceil(retryAfter / 1000), attempts });
    }
  }

  return { name: "openrouter", completeJson };
}

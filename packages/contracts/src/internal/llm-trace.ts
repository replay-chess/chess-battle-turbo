// LLM tracing, the part the web app and the analysis worker share (owner decision 2026-12-31, docs/decisions.md
// "Langfuse"): the settings read from env, the recorder one coach answer / hint / review-text job fills in, the mask,
// and the translation of a recorded trace into Langfuse observations. No SDK is imported here: each app's own module
// (apps/web/lib/coach/langfuse.server.ts, apps/analysis-worker/src/obs/langfuse.ts) loads the Langfuse SDK only when
// the keys are set, and replays a finished trace into it after the answer is done.
//
// Record first, send afterwards: while the answer runs, a trace is plain data in memory (arrays of observations with
// their start and end times), so tracing adds no network call, no SDK call and no await to the answer. Nothing here
// throws: every recorder method swallows its own errors.
//
// This is the ONE place prompt and answer text may go. Sentry and PostHog keep their no-text rule.
import type { ChatMessage, Cost, TokenUsage } from "./openrouter";

type Env = Readonly<Record<string, string | undefined>>;

/** Langfuse Cloud, US region. An EU project needs LANGFUSE_BASE_URL=https://cloud.langfuse.com. */
export const LANGFUSE_DEFAULT_BASE_URL = "https://us.cloud.langfuse.com";
/** The whole export of one trace (one HTTP request) may take this long after the answer; then it is abandoned. */
export const LANGFUSE_FLUSH_TIMEOUT_MS = 3_000;
/** A single string longer than this is cut (a prompt is far shorter; this bounds a runaway payload). */
export const TRACE_STRING_MAX = 200_000;

export type LlmTraceConfig = {
  publicKey: string;
  secretKey: string;
  baseUrl: string;
  /** 0..1: the share of traces recorded (LANGFUSE_SAMPLE_RATE; default 1). */
  sampleRate: number;
  /** `dev` / `production` (Langfuse: lowercase letters, digits, `-`, `_`; at most 40 characters). */
  environment: string;
  release: string | null;
};

const OFF = new Set(["off", "false", "0", "no"]);

/** Langfuse's rule for an environment name; anything else becomes `local`. */
export function traceEnvironment(raw: string | undefined): string {
  const v = (raw ?? "").trim().toLowerCase();
  return /^(?!langfuse)[a-z0-9_-]{1,40}$/.test(v) ? v : "local";
}

/**
 * The tracing settings, or null when tracing is off: LANGFUSE_TRACING=off (the kill switch), or LANGFUSE_PUBLIC_KEY /
 * LANGFUSE_SECRET_KEY not both set. LANGFUSE_BASE_URL defaults to the US cloud; a value that is not an http(s) URL
 * turns tracing off (never a guess at where prompts go). LANGFUSE_SAMPLE_RATE outside 0..1 counts as 1.
 */
export function llmTraceConfigFromEnv(env: Env, opts: { environment: string | undefined; release: string | null | undefined }): LlmTraceConfig | null {
  if (OFF.has((env.LANGFUSE_TRACING ?? "").trim().toLowerCase())) return null;
  const publicKey = env.LANGFUSE_PUBLIC_KEY?.trim();
  const secretKey = env.LANGFUSE_SECRET_KEY?.trim();
  if (!publicKey || !secretKey) return null;
  const baseUrl = (env.LANGFUSE_BASE_URL?.trim() || LANGFUSE_DEFAULT_BASE_URL).replace(/\/+$/, "");
  if (!/^https?:\/\/[^\s/]+/.test(baseUrl)) return null;
  const rate = Number(env.LANGFUSE_SAMPLE_RATE?.trim() || "1");
  return {
    publicKey,
    secretKey,
    baseUrl,
    sampleRate: Number.isFinite(rate) && rate >= 0 && rate <= 1 ? rate : 1,
    environment: traceEnvironment(opts.environment),
    release: opts.release?.trim() ? opts.release.trim().slice(0, 200) : null,
  };
}

// ── Masking ─────────────────────────────────────────────────────────────────────────────────────────────────────
const MASKS: readonly [RegExp, string][] = [
  // API keys and tokens by their well-known prefixes (OpenRouter, Langfuse, Clerk/Stripe-style, GitHub, Slack, AWS).
  [/\b(?:sk|pk|rk)-(?:or-v1-|lf-|ant-|proj-)?[A-Za-z0-9_-]{16,}\b/g, "[secret]"],
  [/\b(?:sk|pk|rk|whsec)_(?:live|test)?_?[A-Za-z0-9]{16,}\b/g, "[secret]"],
  [/\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]{20,}\b/g, "[secret]"],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g, "[secret]"],
  [/\bAKIA[0-9A-Z]{16}\b/g, "[secret]"],
  // A JSON Web Token (three base64url parts).
  [/\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "[secret]"],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{16,}/g, "$1 [secret]"],
  // `password=…`, `api_key: …`, `secret=…`, `token=…`
  [/\b(pass(?:word)?|pwd|secret|api[_-]?key|token)(\s*[=:]\s*)[^\s"',;&]{6,}/gi, "$1$2[secret]"],
  [/[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]{1,63}(?:\.[A-Za-z0-9-]{1,63})+/g, "[email]"],
];

/** Obvious secrets and e-mail addresses in a text, replaced by `[secret]` / `[email]` (the length is not cut). */
export function maskSecrets(text: string): string {
  let out = text;
  for (const [re, to] of MASKS) out = out.replace(re, to);
  return out;
}

/** `maskSecrets` on a text cut to TRACE_STRING_MAX characters. */
export function maskText(text: string): string {
  return maskSecrets(text.length > TRACE_STRING_MAX ? `${text.slice(0, TRACE_STRING_MAX)}… [cut ${text.length - TRACE_STRING_MAX} characters]` : text);
}

/** `maskText` over every string of a JSON-like value (keys are kept). Never throws; depth is bounded. */
export function maskValue(value: unknown, depth = 0): unknown {
  try {
    if (typeof value === "string") return maskText(value);
    if (value === null || typeof value !== "object") return typeof value === "bigint" ? value.toString() : value;
    if (depth > 12) return "[nested]";
    if (Array.isArray(value)) return value.map((v) => maskValue(v, depth + 1));
    if (value instanceof Date) return value.toISOString();
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) out[k] = maskValue(v, depth + 1);
    return out;
  } catch {
    return "[unreadable]";
  }
}

// ── The recorded trace ──────────────────────────────────────────────────────────────────────────────────────────
export type TraceLevel = "DEFAULT" | "WARNING" | "ERROR";
export type TraceMetadata = Record<string, unknown>;

type ObservationBase = {
  name: string;
  /** Epoch milliseconds. */
  startMs: number;
  endMs: number;
  input?: unknown;
  output?: unknown;
  metadata?: TraceMetadata;
  level?: TraceLevel;
  statusMessage?: string;
};

export type GenerationRecord = ObservationBase & {
  kind: "generation";
  /** The model that answered (with fallbacks it may differ from the requested one). */
  model: string;
  modelParameters?: Record<string, string | number>;
  usage?: Record<string, number>;
  /** USD, when the provider or the app's price table priced the call. */
  costUsd?: number | null;
  /** Epoch milliseconds of the first token, when the provider measured it. */
  firstTokenAtMs?: number | null;
};
export type ToolRecord = ObservationBase & { kind: "tool" };
export type SpanRecord = ObservationBase & { kind: "span" };
export type ObservationRecord = GenerationRecord | ToolRecord | SpanRecord;

export type TraceStart = {
  /** `coach-chat`, `coach-hint`, `review-text`. */
  name: string;
  tags: string[];
  /** The coach thread's public ref (a review-text job: `review-<gameRef>`). */
  sessionId?: string | null;
  /** The member's opaque `User.referenceId`: never an e-mail address, a name or a Clerk id. */
  userId?: string | null;
  input?: unknown;
  metadata?: TraceMetadata;
  /** `agent` for the chat pipeline (model + tools), else a plain span. */
  rootType?: "agent" | "span";
  /** A trace that ends up with one model call and nothing else is sent as that one observation (fewer units). */
  flatten?: boolean;
  startMs?: number;
};

export type RecordedTrace = Required<Pick<TraceStart, "name" | "tags">> & {
  sessionId: string | null;
  userId: string | null;
  input: unknown;
  output: unknown;
  metadata: TraceMetadata;
  rootType: "agent" | "span";
  flatten: boolean;
  startMs: number;
  endMs: number;
  level: TraceLevel;
  statusMessage: string | null;
  observations: ObservationRecord[];
};

/** At most this many observations a trace (a runaway loop never becomes a runaway bill). */
export const TRACE_OBSERVATIONS_MAX = 40;

/**
 * One trace being recorded. Every method is safe to call at any time and never throws; after `finish()` (or
 * `discard()`) further calls do nothing.
 */
export class LlmTraceRecorder {
  private readonly trace: RecordedTrace;
  private closed = false;

  constructor(
    start: TraceStart,
    private readonly now: () => number = Date.now,
  ) {
    const startMs = start.startMs ?? now();
    this.trace = {
      name: start.name,
      tags: [...start.tags],
      sessionId: start.sessionId ?? null,
      userId: start.userId ?? null,
      input: start.input,
      output: undefined,
      metadata: { ...(start.metadata ?? {}) },
      rootType: start.rootType ?? "span",
      flatten: start.flatten === true,
      startMs,
      endMs: startMs,
      level: "DEFAULT",
      statusMessage: null,
      observations: [],
    };
  }

  /** The wall clock the trace's times are on (epoch ms). */
  nowMs(): number {
    return this.now();
  }

  private add(o: ObservationRecord): void {
    try {
      if (this.closed || this.trace.observations.length >= TRACE_OBSERVATIONS_MAX) return;
      this.trace.observations.push({ ...o, endMs: Math.max(o.endMs, o.startMs) });
    } catch {
      // Tracing never breaks the answer.
    }
  }

  generation(g: Omit<GenerationRecord, "kind">): void {
    this.add({ ...g, kind: "generation" });
  }

  tool(t: Omit<ToolRecord, "kind">): void {
    this.add({ ...t, kind: "tool" });
  }

  span(s: Omit<SpanRecord, "kind">): void {
    this.add({ ...s, kind: "span" });
  }

  /** Adds trace metadata (short values: outcome enums, counts, ids). */
  meta(metadata: TraceMetadata): void {
    if (this.closed) return;
    Object.assign(this.trace.metadata, metadata);
  }

  /** The model was the scripted mock, or the answer is not worth a trace: nothing is sent. */
  discard(): void {
    this.closed = true;
  }

  get observationCount(): number {
    return this.trace.observations.length;
  }

  /** Closes the trace; null when it was discarded or already finished. */
  finish(end: { output?: unknown; metadata?: TraceMetadata; level?: TraceLevel; statusMessage?: string | null } = {}): RecordedTrace | null {
    if (this.closed) return null;
    this.closed = true;
    try {
      const t = this.trace;
      t.output = end.output;
      if (end.metadata) Object.assign(t.metadata, end.metadata);
      t.level = end.level ?? "DEFAULT";
      t.statusMessage = end.statusMessage ?? null;
      t.endMs = Math.max(this.now(), t.startMs, ...t.observations.map((o) => o.endMs));
      return t;
    } catch {
      return null;
    }
  }
}

// ── A model call as a generation ────────────────────────────────────────────────────────────────────────────────
/**
 * Token usage in Langfuse's names. OpenRouter counts cached tokens inside `prompt_tokens` and reasoning inside
 * `completion_tokens` (OpenAI semantics); here they are separate parts whose sum is `total`.
 */
export function traceUsage(u: TokenUsage): Record<string, number> {
  const out: Record<string, number> = {
    input: Math.max(0, u.promptTokens - u.cacheReadTokens - u.cacheWriteTokens),
    output: Math.max(0, u.completionTokens - u.reasoningTokens),
    total: u.promptTokens + u.completionTokens,
  };
  if (u.cacheReadTokens > 0) out.input_cached_tokens = u.cacheReadTokens;
  if (u.cacheWriteTokens > 0) out.input_cache_creation_tokens = u.cacheWriteTokens;
  if (u.reasoningTokens > 0) out.output_reasoning_tokens = u.reasoningTokens;
  return out;
}

/** The call's cost in USD as its provider priced it (OpenRouter's `usage.cost`, else the app's price table). */
export function traceCostUsd(cost: Cost | null | undefined): number | null {
  if (!cost || cost.source === "unknown") return null;
  return cost.microUsd / 1_000_000;
}

export type ModelCallRecord = {
  name: string;
  startMs: number;
  endMs: number;
  messages: readonly ChatMessage[] | readonly { role: string; content: unknown }[];
  /** The model that answered, else the one asked for. */
  model: string;
  requestedModel?: string | null;
  output: unknown;
  usage?: TokenUsage | null;
  cost?: Cost | null;
  /** Milliseconds from the call's start to its first token. */
  firstTokenMs?: number | null;
  modelParameters?: Record<string, string | number | null | undefined>;
  metadata?: TraceMetadata;
  /** Set for a call that failed: the error's kind (`upstream`, `timeout`, …), never a stack. */
  error?: string | null;
  warning?: string | null;
};

/** A model call in the recorder's shape. */
export function generationOf(c: ModelCallRecord): Omit<GenerationRecord, "kind"> {
  const params: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(c.modelParameters ?? {})) if (v !== null && v !== undefined) params[k] = v;
  return {
    name: c.name,
    startMs: c.startMs,
    endMs: c.endMs,
    input: c.messages,
    output: c.output,
    model: c.model,
    ...(Object.keys(params).length > 0 ? { modelParameters: params } : {}),
    ...(c.usage ? { usage: traceUsage(c.usage) } : {}),
    costUsd: traceCostUsd(c.cost),
    firstTokenAtMs: typeof c.firstTokenMs === "number" && c.firstTokenMs >= 0 ? c.startMs + c.firstTokenMs : null,
    metadata: { ...(c.requestedModel && c.requestedModel !== c.model ? { requested_model: c.requestedModel } : {}), ...(c.cost ? { cost_source: c.cost.source } : {}), ...(c.metadata ?? {}) },
    ...(c.error ? { level: "ERROR" as const, statusMessage: c.error.slice(0, 300) } : c.warning ? { level: "WARNING" as const, statusMessage: c.warning.slice(0, 300) } : {}),
  };
}

// ── Recorded trace → Langfuse observations ──────────────────────────────────────────────────────────────────────
export type LangfuseObservationType = "span" | "agent" | "generation" | "tool";

/** The attributes of `@langfuse/tracing`'s `startObservation` (generation fields only on a generation). */
export type PreparedAttributes = {
  input?: unknown;
  output?: unknown;
  metadata?: Record<string, unknown>;
  level?: TraceLevel;
  statusMessage?: string;
  model?: string;
  modelParameters?: Record<string, string | number>;
  usageDetails?: Record<string, number>;
  costDetails?: Record<string, number>;
  completionStartTime?: Date;
};

export type PreparedObservation = {
  /** Index of the parent in the list; null for the root (always the first entry). */
  parent: number | null;
  name: string;
  asType: LangfuseObservationType;
  startTime: Date;
  endTime: Date;
  attributes: PreparedAttributes;
};

export type PreparedTrace = {
  /**
   * OpenTelemetry attributes every span of the trace carries (what Langfuse reads the trace's name, session, user,
   * tags and metadata from). Set on the spans directly, so they do not depend on an active OpenTelemetry context.
   */
  traceAttributes: Record<string, string | string[]>;
  observations: PreparedObservation[];
};

function clean<T extends Record<string, unknown>>(o: T): T {
  for (const k of Object.keys(o)) if (o[k] === undefined || o[k] === null) delete o[k];
  return o;
}

function attributesOf(o: ObservationRecord): PreparedAttributes {
  const base: PreparedAttributes = {
    input: maskValue(o.input),
    output: maskValue(o.output),
    metadata: o.metadata && Object.keys(o.metadata).length > 0 ? (maskValue(o.metadata) as Record<string, unknown>) : undefined,
    level: o.level && o.level !== "DEFAULT" ? o.level : undefined,
    statusMessage: o.statusMessage ? maskText(o.statusMessage) : undefined,
  };
  if (o.kind === "generation") {
    base.model = o.model;
    base.modelParameters = o.modelParameters;
    base.usageDetails = o.usage;
    base.costDetails = typeof o.costUsd === "number" ? { total: o.costUsd } : undefined;
    base.completionStartTime = typeof o.firstTokenAtMs === "number" ? new Date(o.firstTokenAtMs) : undefined;
  }
  return clean(base);
}

/**
 * What to hand the Langfuse SDK for a finished trace: the root first, then its children in start order. Text is
 * masked here (`maskValue`), so the sink a test installs sees exactly what would leave the process.
 */
export function prepareTrace(t: RecordedTrace): PreparedTrace {
  const traceAttributes: Record<string, string | string[]> = { "langfuse.trace.name": t.name.slice(0, 200) };
  if (t.sessionId) traceAttributes["session.id"] = t.sessionId.slice(0, 200);
  if (t.userId) traceAttributes["user.id"] = t.userId.slice(0, 200);
  if (t.tags.length > 0) traceAttributes["langfuse.trace.tags"] = t.tags.map((x) => x.slice(0, 200));
  const metadata = maskValue(t.metadata) as Record<string, unknown>;
  for (const [k, v] of Object.entries(metadata)) {
    if (v === null || v === undefined) continue;
    const text = typeof v === "string" ? v : JSON.stringify(v);
    if (text.length <= 200) traceAttributes[`langfuse.trace.metadata.${k}`] = text;
  }
  const children = [...t.observations].sort((a, b) => a.startMs - b.startMs);
  const only = children.length === 1 ? children[0] : undefined;
  if (t.flatten && only && only.kind === "generation") {
    const attributes = attributesOf(only);
    attributes.metadata = clean({ ...metadata, ...(attributes.metadata ?? {}), ...(t.output !== undefined ? { result: maskValue(t.output) } : {}) });
    if (!attributes.level && t.level !== "DEFAULT") attributes.level = t.level;
    if (!attributes.statusMessage && t.statusMessage) attributes.statusMessage = maskText(t.statusMessage);
    return { traceAttributes, observations: [{ parent: null, name: only.name, asType: "generation", startTime: new Date(only.startMs), endTime: new Date(only.endMs), attributes }] };
  }
  const root: PreparedObservation = {
    parent: null,
    name: t.name,
    asType: t.rootType,
    startTime: new Date(t.startMs),
    endTime: new Date(t.endMs),
    attributes: clean({
      input: maskValue(t.input),
      output: maskValue(t.output),
      metadata: Object.keys(metadata).length > 0 ? metadata : undefined,
      level: t.level !== "DEFAULT" ? t.level : undefined,
      statusMessage: t.statusMessage ? maskText(t.statusMessage) : undefined,
    }),
  };
  return {
    traceAttributes,
    observations: [
      root,
      ...children.map(
        (o): PreparedObservation => ({ parent: 0, name: o.name, asType: o.kind, startTime: new Date(o.startMs), endTime: new Date(o.endMs), attributes: attributesOf(o) }),
      ),
    ],
  };
}

/** Billable Langfuse units of a prepared trace: the trace itself plus one per observation. */
export function traceUnits(p: PreparedTrace): number {
  return 1 + p.observations.length;
}

/** A sink for prepared traces (the app's Langfuse exporter, or a test's recorder). It must not throw. */
export type TraceSink = (trace: PreparedTrace) => void | Promise<void>;

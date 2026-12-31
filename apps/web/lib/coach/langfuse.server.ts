// Langfuse tracing of the coach (owner decision 2026-12-31, docs/decisions.md "Langfuse"): one trace per coach answer
// and per LLM hint, with a generation for every model call (the messages sent, the answer, the served model, tokens,
// cost, time to first token), a tool observation for every engine search, and the verification / fallback outcome.
// This is the ONE place prompt and answer text may go; Sentry and PostHog (telemetry.server.ts) keep their no-text rule.
//
// OFF unless LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY are both set (LANGFUSE_BASE_URL defaults to the US cloud;
// LANGFUSE_SAMPLE_RATE 0..1; LANGFUSE_TRACING=off is the kill switch), and off for the mock provider. While off, no
// SDK is imported, nothing is recorded and nothing is sent.
//
// How it stays out of the answer's way:
//   - Record, then send. During the answer a trace is plain data in memory (@repo/contracts/internal/llm-trace); the
//     Langfuse SDK is loaded and called only from `sendCoachTrace`, which the routes run in `after()`.
//   - Fail open. Every function here swallows its own errors; the export is one HTTP request with a 3 s limit.
//   - Sentry is untouched. @sentry/nextjs owns the global OpenTelemetry tracer provider, context manager and
//     propagator. Langfuse gets its own, never-registered `BasicTracerProvider` (`setLangfuseTracerProvider`: the
//     "isolated TracerProvider" set-up Langfuse documents for an existing Sentry set-up). Spans are created in
//     ROOT_CONTEXT with explicit parents, so a Sentry span is never their parent and Sentry's sampling decision never
//     drops them; the trace's session, user, tags and metadata are set on the spans themselves.
//
// Server-only by its name and its callers (ask.server.ts, hint.server.ts); like telemetry.server.ts it has no
// `server-only` import, so the unit tests load it without a stub. The SDK packages are dynamic imports.
import {
  generationOf,
  LANGFUSE_FLUSH_TIMEOUT_MS,
  llmTraceConfigFromEnv,
  LlmTraceRecorder,
  maskSecrets,
  maskValue,
  prepareTrace,
  type LlmTraceConfig,
  type PreparedTrace,
  type TraceLevel,
  type TraceMetadata,
  type TraceSink,
  type TraceStart,
} from "@repo/contracts/internal/llm-trace";
import { loadedSentry } from "@/lib/sentry/lazy";
import type { EngineClient, EngineResult } from "./engine-client";
import { LlmError, type LlmFinal, type LlmProvider, type LlmRequest, type LlmStream } from "./llm/types";

export type CoachTrace = LlmTraceRecorder;
export type { PreparedTrace };

type Env = Readonly<Record<string, string | undefined>>;

/** The settings from env, or null when tracing is off (no keys, the kill switch, or the mock provider). */
export function coachTraceConfig(env: Env = process.env): LlmTraceConfig | null {
  // Next inlines only the literal `process.env.NEXT_PUBLIC_…` form; read through `env` it is undefined at runtime.
  const buildId = env.NEXT_PUBLIC_BUILD_ID || (env === process.env ? process.env.NEXT_PUBLIC_BUILD_ID : undefined);
  const config = llmTraceConfigFromEnv(env, {
    environment: env.APP_ENV || env.NEXT_PUBLIC_APP_ENV,
    release: buildId ? `web@${buildId}` : null,
  });
  if (!config) return null;
  // The provider as lib/coach/llm resolves it: unset means `mock` outside a production app. Scripted answers are
  // never traced.
  const provider = env.COACH_LLM_PROVIDER?.trim() || (env.NEXT_PUBLIC_APP_ENV === "production" ? "openrouter" : "mock");
  return provider === "openrouter" ? config : null;
}

let sink: TraceSink | null = null;
let config: LlmTraceConfig | null | undefined;
let exporter: Promise<TraceSink | null> | null = null;
let loads = 0;

/** Test seam: prepared traces go to `next` instead of Langfuse (and tracing is on whatever the env says). */
export function setCoachTraceSink(next: TraceSink | null): () => void {
  const previous = sink;
  sink = next;
  return () => {
    sink = previous;
  };
}

/** Tests only: read env again, forget the loaded SDK. */
export function resetCoachTracingForTests(): void {
  config = undefined;
  exporter = null;
  loads = 0;
}

/** Tests only: how many times the Langfuse SDK was loaded in this process (0 while tracing is off). */
export function coachTracingLoads(): number {
  return loads;
}

function currentConfig(): LlmTraceConfig | null {
  if (config === undefined) {
    try {
      config = coachTraceConfig();
    } catch {
      config = null;
    }
  }
  return config;
}

/** The trace id of the request's Sentry span, to find the same request in Sentry (null without Sentry). */
function sentryTraceId(): string | null {
  try {
    return loadedSentry()?.getActiveSpan()?.spanContext().traceId ?? null;
  } catch {
    return null;
  }
}

/**
 * Starts recording one trace, or returns null when tracing is off or this trace is not sampled. Call it inside the
 * request (the Sentry trace id is read from the active span). Every later call takes the null.
 */
export function startCoachTrace(start: TraceStart, random: () => number = Math.random): CoachTrace | null {
  try {
    if (!sink) {
      const c = currentConfig();
      if (!c || random() >= c.sampleRate) return null;
    }
    const sentry = sentryTraceId();
    return new LlmTraceRecorder({ ...start, metadata: { ...(start.metadata ?? {}), ...(sentry ? { sentry_trace_id: sentry } : {}) } });
  } catch {
    return null;
  }
}

// ── Model calls ─────────────────────────────────────────────────────────────────────────────────────────────────
function requestParameters(req: LlmRequest): Record<string, string | number | null | undefined> {
  return {
    purpose: req.purpose,
    max_tokens: req.maxTokens,
    response_format: req.responseFormat?.name,
    tools: req.tools?.length,
  };
}

function finalMetadata(f: LlmFinal): TraceMetadata {
  return {
    provider: f.provider,
    stop: f.stop,
    native_finish_reason: f.nativeFinishReason,
    attempts: f.attempts,
    openrouter_generation_id: f.generationId,
    usage_estimated: f.usage.estimated,
    ...(f.capabilityFallbacks.length > 0 ? { capability_fallbacks: f.capabilityFallbacks } : {}),
    ...(f.effort !== undefined ? { effort: f.effort } : {}),
    ...(f.emptyRetry ? { empty_retry: true } : {}),
    ...(f.emptyReason ? { empty_reason: f.emptyReason } : {}),
    ...(f.refusalCategory ? { refusal_category: f.refusalCategory } : {}),
  };
}

function finalOutput(f: LlmFinal): unknown {
  return {
    role: "assistant",
    content: f.text,
    ...(f.refusal ? { refusal: f.refusal } : {}),
    ...(f.toolCalls.length > 0 ? { tool_calls: f.toolCalls.map((c) => ({ id: c.id, name: c.name, arguments: c.arguments })) } : {}),
  };
}

function recordCall(trace: CoachTrace, name: string, req: LlmRequest, startMs: number, settled: { final: LlmFinal } | { error: unknown }, extra: TraceMetadata): void {
  try {
    const endMs = trace.nowMs();
    if ("final" in settled) {
      const f = settled.final;
      trace.generation(
        generationOf({
          name,
          startMs,
          endMs,
          messages: req.messages,
          model: f.model || f.requestedModel,
          requestedModel: f.requestedModel,
          output: finalOutput(f),
          usage: f.usage,
          cost: f.cost,
          firstTokenMs: f.firstTokenMs,
          modelParameters: requestParameters(req),
          metadata: { ...finalMetadata(f), ...extra },
          // (`aborted` is the pipeline's own stop: the sentence cap, the member's Stop, a deadline.)
          warning: f.stop === "refusal" || f.stop === "max_tokens" || f.stop === "error" ? `stop: ${f.stop}` : null,
        }),
      );
      return;
    }
    const err = settled.error;
    const spent = err instanceof LlmError ? err.spent : null;
    trace.generation(
      generationOf({
        name,
        startMs,
        endMs,
        messages: req.messages,
        model: spent?.model ?? "unknown",
        output: null,
        usage: spent?.usage ?? null,
        cost: spent?.cost ?? null,
        modelParameters: requestParameters(req),
        metadata: { ...(err instanceof LlmError ? { error_kind: err.kind, status: err.status, attempts: err.attempts, before_first_byte: err.beforeFirstByte } : {}), ...extra },
        error: err instanceof LlmError ? `${err.kind} (${err.status})` : err instanceof Error ? err.name : "error",
      }),
    );
  } catch {
    // Tracing never breaks the answer.
  }
}

/**
 * `llm` with every call recorded on `trace` as a generation. The events, the result and the errors of the provider
 * pass through unchanged. With no trace it returns `llm` itself; the mock provider discards the trace (scripted
 * answers are not traced) unless a test sink is installed.
 */
export function tracedLlm(llm: LlmProvider, trace: CoachTrace | null, label: (req: LlmRequest, call: number) => { name: string; metadata?: TraceMetadata } = () => ({ name: "llm" })): LlmProvider {
  if (!trace) return llm;
  if (llm.name === "mock" && !sink) {
    trace.discard();
    return llm;
  }
  let calls = 0;
  const begin = (req: LlmRequest) => {
    calls += 1;
    let name = "llm";
    let metadata: TraceMetadata = {};
    try {
      const l = label(req, calls);
      name = l.name;
      metadata = l.metadata ?? {};
    } catch {
      // The default name.
    }
    return { name, metadata, startMs: trace.nowMs() };
  };
  return {
    name: llm.name,
    stream(req: LlmRequest): LlmStream {
      const inner = llm.stream(req);
      const b = begin(req);
      let recorded = false;
      const settle = (settled: { final: LlmFinal } | { error: unknown }) => {
        if (recorded) return;
        recorded = true;
        recordCall(trace, b.name, req, b.startMs, settled, b.metadata);
      };
      // The pipeline may never call `final()` (a stream that failed while it was read): the call is recorded as soon as
      // the provider's own result settles, whoever asked for it first.
      let watched = false;
      const watch = (): Promise<LlmFinal> => {
        const p = inner.final();
        if (!watched) {
          watched = true;
          p.then(
            (final) => settle({ final }),
            (error: unknown) => settle({ error }),
          );
        }
        return p;
      };
      return {
        abort: (reason?: string) => inner.abort(reason),
        final: () => watch(),
        [Symbol.asyncIterator]: () => {
          const iterator = inner[Symbol.asyncIterator]();
          try {
            void watch();
          } catch {
            // Tracing never breaks the answer.
          }
          return iterator;
        },
      };
    },
    async complete(req: LlmRequest): Promise<LlmFinal> {
      const b = begin(req);
      try {
        const final = await llm.complete(req);
        recordCall(trace, b.name, req, b.startMs, { final }, b.metadata);
        return final;
      } catch (error) {
        recordCall(trace, b.name, req, b.startMs, { error }, b.metadata);
        throw error;
      }
    },
  };
}

// ── Engine searches (the coach's tools) ─────────────────────────────────────────────────────────────────────────
function engineOutput(res: EngineResult): unknown {
  if (!res.ok) return { ok: false, reason: res.reason, ...(res.status !== undefined ? { status: res.status } : {}) };
  return {
    ok: true,
    depth: res.result.depth,
    nodes: res.result.nodes,
    cached: res.result.cached,
    lines: res.result.lines.slice(0, 3).map((l) => ({ pv: l.pvUci.slice(0, 12).join(" "), ...(l.mate !== null ? { mate: l.mate } : { cp: l.cp }) })),
  };
}

/**
 * `engine` with every search recorded on `trace` as a tool observation: the position and moves asked, a summary of
 * the lines found, the duration. The search's purpose is the `reqId` prefix the pipeline gives it (`whatif`, `line`,
 * `fresh`, `null`, …). The result passes through unchanged.
 */
export function tracedEngine(engine: EngineClient, trace: CoachTrace | null): EngineClient {
  if (!trace) return engine;
  return async (body, opts) => {
    const startMs = trace.nowMs();
    const res = await engine(body, opts);
    try {
      const purpose = /^[a-z0-9]+(?:-base)?/i.exec(String(body.reqId))?.[0] ?? "search";
      trace.tool({
        name: `engine.${purpose}`,
        startMs,
        endMs: trace.nowMs(),
        input: { fen: body.fen, ...(body.moves?.length ? { moves: body.moves } : {}), multipv: body.multipv, ...(body.nodes !== undefined ? { nodes: body.nodes } : {}) },
        output: engineOutput(res),
        metadata: { engine_ms: Math.round(res.ms), ...(res.ok ? { cached: res.result.cached } : {}) },
        ...(res.ok ? {} : { level: "WARNING" as const, statusMessage: `engine ${res.reason}` }),
      });
    } catch {
      // Tracing never breaks the answer.
    }
    return res;
  };
}

// ── Sending ─────────────────────────────────────────────────────────────────────────────────────────────────────
type Tracing = typeof import("@langfuse/tracing");

/** Replays a prepared trace into the Langfuse SDK: the root, then its children, each with its own start and end. */
function replay(tracing: Tracing, p: PreparedTrace): void {
  const made: { otelSpan: import("@opentelemetry/api").Span; end(endTime?: Date): void }[] = [];
  for (const o of p.observations) {
    const parent = o.parent === null ? undefined : made[o.parent];
    const options = { startTime: o.startTime, ...(parent ? { parentSpanContext: parent.otelSpan.spanContext() } : {}) };
    const obs =
      o.asType === "generation"
        ? tracing.startObservation(o.name, o.attributes, { ...options, asType: "generation" })
        : o.asType === "tool"
          ? tracing.startObservation(o.name, o.attributes, { ...options, asType: "tool" })
          : o.asType === "agent"
            ? tracing.startObservation(o.name, o.attributes, { ...options, asType: "agent" })
            : tracing.startObservation(o.name, o.attributes, options);
    // Session, user, tags and name go on every span; the trace's metadata only on the root, so a child's own
    // fields are not buried under a copy of it.
    obs.otelSpan.setAttributes(o.parent === null ? p.traceAttributes : Object.fromEntries(Object.entries(p.traceAttributes).filter(([k]) => !k.startsWith("langfuse.trace.metadata."))));
    made.push(obs);
  }
  for (let i = made.length - 1; i >= 0; i -= 1) made[i]!.end(p.observations[i]!.endTime);
}

async function loadExporter(c: LlmTraceConfig): Promise<TraceSink | null> {
  try {
    loads += 1;
    const [{ BasicTracerProvider }, { LangfuseSpanProcessor }, tracing, api] = await Promise.all([
      import("@opentelemetry/sdk-trace-base"),
      import("@langfuse/otel"),
      import("@langfuse/tracing"),
      import("@opentelemetry/api"),
    ]);
    const processor = new LangfuseSpanProcessor({
      publicKey: c.publicKey,
      secretKey: c.secretKey,
      baseUrl: c.baseUrl,
      environment: c.environment,
      ...(c.release ? { release: c.release } : {}),
      // The text is masked when the trace is prepared; this is the SDK's own hook over the same data.
      mask: ({ data }: { data: unknown }) => (typeof data === "string" ? maskSecrets(data) : maskValue(data)),
      mediaUploadEnabled: false,
      timeout: LANGFUSE_FLUSH_TIMEOUT_MS / 1000,
    });
    // Never registered as the global provider: Sentry's stays the only one.
    const provider = new BasicTracerProvider({ spanProcessors: [processor] });
    tracing.setLangfuseTracerProvider(provider);
    return async (prepared) => {
      api.context.with(api.ROOT_CONTEXT, () => replay(tracing, prepared));
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          processor.forceFlush(),
          new Promise<void>((resolve) => {
            timer = setTimeout(resolve, LANGFUSE_FLUSH_TIMEOUT_MS);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    };
  } catch {
    return null;
  }
}

/**
 * Closes `trace` and sends it (run it in `after()`): to the test sink, else to Langfuse. A trace with no model call
 * and no engine search (a stored or reused answer, a code answer) is not sent: there is nothing to look at, and every
 * observation is a billed unit. Never throws; resolves when the export is done or 3 s have passed.
 */
export async function sendCoachTrace(
  trace: CoachTrace | null,
  end: { output?: unknown; metadata?: TraceMetadata; level?: TraceLevel; statusMessage?: string | null } = {},
): Promise<void> {
  if (!trace) return;
  try {
    const recorded = trace.finish(end);
    if (!recorded || recorded.observations.length === 0) return;
    const prepared = prepareTrace(recorded);
    if (sink) {
      await sink(prepared);
      return;
    }
    const c = currentConfig();
    if (!c) return;
    exporter ??= loadExporter(c);
    const send = await exporter;
    if (send) await send(prepared);
  } catch {
    // Tracing never fails a request.
  }
}

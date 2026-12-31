// Langfuse tracing of the review text (owner decision 2026-12-31, docs/decisions.md "Langfuse"): the worker's twin of
// apps/web/lib/coach/langfuse.server.ts. One trace per REVIEW_TEXT job that calls the model, with a generation for each
// call (the system prompt and facts sent, the answer, the served model, tokens, cost) and the outcome (READY /
// FALLBACK, the fields that kept the server's text, a regenerate) as trace metadata. This is the ONE place prompt and
// answer text may go; Sentry, PostHog and the logs keep their no-text rule.
//
// OFF unless LANGFUSE_PUBLIC_KEY and LANGFUSE_SECRET_KEY are both set, REVIEW_LLM_TEXT is on and the provider is
// OpenRouter (config/env.ts `coach.langfuse`); LANGFUSE_TRACING=off is the kill switch. While off, `createLlmTracing`
// returns null: no SDK is imported, nothing is recorded, nothing is sent.
//
// A trace is recorded as plain data while the job runs (@repo/contracts/internal/llm-trace) and replayed into the
// Langfuse SDK when the job ends; the job never waits for the export (`send` is not awaited by the handler) and no
// error of the SDK reaches it. @sentry/node keeps the global OpenTelemetry tracer provider: Langfuse gets its own,
// never-registered provider (the "isolated TracerProvider" set-up Langfuse documents next to Sentry), spans are made
// in ROOT_CONTEXT with explicit parents, and the trace's session, user and tags are set on the spans themselves.
import {
  generationOf,
  LANGFUSE_FLUSH_TIMEOUT_MS,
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
import { LlmError, type JsonResult } from "../llm";

export type LlmTrace = LlmTraceRecorder;
export type TraceEnd = { output?: unknown; metadata?: TraceMetadata; level?: TraceLevel; statusMessage?: string | null };

export interface LlmTracing {
  /** Starts recording a trace; null when this one is not sampled, or the provider is the mock (never traced). */
  start(start: TraceStart, provider: string): LlmTrace | null;
  /** Closes and sends a trace. Never rejects; the caller does not need to await it. */
  send(trace: LlmTrace | null, end?: TraceEnd): Promise<void>;
  /** Flushes what is still queued (worker shutdown), for at most `timeoutMs`. */
  flush(timeoutMs: number): Promise<void>;
}

type Tracing = typeof import("@langfuse/tracing");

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

function within(p: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p.then(
      () => undefined,
      () => undefined,
    ),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

type Exporter = { send: TraceSink; flush(timeoutMs: number): Promise<void> };

async function loadExporter(c: LlmTraceConfig): Promise<Exporter | null> {
  try {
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
      mask: ({ data }: { data: unknown }) => (typeof data === "string" ? maskSecrets(data) : maskValue(data)),
      mediaUploadEnabled: false,
      timeout: LANGFUSE_FLUSH_TIMEOUT_MS / 1000,
    });
    // Never registered as the global provider: Sentry's stays the only one.
    const provider = new BasicTracerProvider({ spanProcessors: [processor] });
    tracing.setLangfuseTracerProvider(provider);
    return {
      send: async (prepared) => {
        api.context.with(api.ROOT_CONTEXT, () => replay(tracing, prepared));
        await within(processor.forceFlush(), LANGFUSE_FLUSH_TIMEOUT_MS);
      },
      flush: (timeoutMs) => within(processor.forceFlush(), timeoutMs),
    };
  } catch {
    return null;
  }
}

/**
 * The worker's tracing, or null when it is off (`config` null and no test sink). `sink` (tests) receives the prepared
 * traces instead of Langfuse and also lets the mock provider be traced.
 */
export function createLlmTracing(config: LlmTraceConfig | null, opts: { sink?: TraceSink; random?: () => number } = {}): LlmTracing | null {
  const sink = opts.sink ?? null;
  if (!config && !sink) return null;
  const random = opts.random ?? Math.random;
  let exporter: Promise<Exporter | null> | null = null;
  return {
    start(start, provider) {
      try {
        if (!sink && (provider === "mock" || !config || random() >= config.sampleRate)) return null;
        return new LlmTraceRecorder(start);
      } catch {
        return null;
      }
    },
    async send(trace, end = {}) {
      if (!trace) return;
      try {
        const recorded = trace.finish(end);
        if (!recorded || recorded.observations.length === 0) return;
        const prepared = prepareTrace(recorded);
        if (sink) {
          await sink(prepared);
          return;
        }
        if (!config) return;
        exporter ??= loadExporter(config);
        await (await exporter)?.send(prepared);
      } catch {
        // Tracing never fails a job.
      }
    },
    async flush(timeoutMs) {
      try {
        if (exporter) await (await exporter)?.flush(timeoutMs);
      } catch {
        // Shutdown goes on.
      }
    },
  };
}

/** One review-text model call as a generation on `trace` (a result, or the error the call threw). Never throws. */
export function recordReviewCall(
  trace: LlmTrace | null,
  call: {
    name: string;
    startMs: number;
    system: string;
    messages: readonly { role: string; content: string }[];
    maxTokens: number;
    schemaName: string;
    settled: { result: JsonResult<unknown> } | { error: unknown };
  },
): void {
  if (!trace) return;
  try {
    const messages = [{ role: "system", content: call.system }, ...call.messages];
    const modelParameters = { max_tokens: call.maxTokens, response_format: call.schemaName };
    if ("result" in call.settled) {
      const r = call.settled.result;
      trace.generation(
        generationOf({
          name: call.name,
          startMs: call.startMs,
          endMs: trace.nowMs(),
          messages,
          model: r.model || r.requestedModel,
          requestedModel: r.requestedModel,
          output: { role: "assistant", content: r.raw },
          usage: r.usage,
          cost: r.cost,
          modelParameters: { ...modelParameters, ...(r.maxTokensSent ? { max_tokens: r.maxTokensSent } : {}), ...(r.reasoningBudget ? { reasoning_max_tokens: r.reasoningBudget } : {}) },
          metadata: {
            provider: r.provider,
            outcome: r.outcome,
            finish_reason: r.finishReason,
            native_finish_reason: r.nativeFinishReason,
            attempts: r.attempts,
            openrouter_generation_id: r.generationId,
            ...(r.issues.length > 0 ? { issues: r.issues.slice(0, 10) } : {}),
            ...(r.capabilityFallbacks.length > 0 ? { capability_fallbacks: r.capabilityFallbacks } : {}),
            ...(r.effort !== undefined ? { effort: r.effort } : {}),
            ...(r.emptyReason ? { empty_reason: r.emptyReason } : {}),
            ...(r.refusalCategory ? { refusal_category: r.refusalCategory } : {}),
          },
          warning: r.outcome === "ok" ? null : `outcome: ${r.outcome}`,
        }),
      );
      return;
    }
    const err = call.settled.error;
    trace.generation(
      generationOf({
        name: call.name,
        startMs: call.startMs,
        endMs: trace.nowMs(),
        messages,
        model: "unknown",
        output: null,
        modelParameters,
        metadata: err instanceof LlmError ? { error_kind: err.kind, status: err.status, attempts: err.attempts } : {},
        error: err instanceof LlmError ? `${err.kind} (${err.status})` : err instanceof Error ? err.name : "error",
      }),
    );
  } catch {
    // Tracing never fails a job.
  }
}

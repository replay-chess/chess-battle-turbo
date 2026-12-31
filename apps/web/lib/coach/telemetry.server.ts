// Server-side coach telemetry (phase-07 plan §10.1 server events, §10.2 Sentry). The SLO and cost sources live on the
// server (AP-15): PostHog server events carry no device properties and no text (lengths, counts, keys and enums only;
// the registry's zod schemas in @repo/analytics `coachServerEvents` are closed, so a wrong property set is dropped,
// never sent). `distinct_id` = the viewer's `User.referenceId`, `app_env` on every event. Sent from `after()`; skipped
// when no PostHog key is configured (local dev, unit tests). Nothing here ever throws into a request.
//
// Sentry (through lib/sentry/lazy.ts, a no-op without a DSN; the server has the SDK loaded by instrumentation.ts):
// spans `coach.*`, the metrics of §10.2 (`coach.first_sentence_ms`, `coach.answer_ms`, `coach.cost_micro_usd`,
// `coach.cache_read_ratio`, `coach.tool_ms`, `coach.verify_fail`, `coach.fallback`, `coach.stop_latency_ms`) and the
// warnings `coach.cost_unknown`, `coach.breaker_tripped`, `coach.price_table_invalid`. Never a prompt, a question, an
// answer or a FEN in any attribute.
import { coachServerEvents } from "@repo/analytics";
import { loadedSentry, withSentry } from "@/lib/sentry/lazy";
import type { z } from "zod";

type CoachServerEvents = typeof coachServerEvents;
export type CoachServerEventName = keyof CoachServerEvents;

type Capturer = {
  capture(e: { distinctId: string; event: string; properties: Record<string, unknown> }): void;
  flush(): Promise<void>;
};

export type CoachEventSink = (event: CoachServerEventName, properties: Record<string, unknown>, distinctId: string) => void;

let capturer: Capturer | null | undefined;
let sink: CoachEventSink | null = null;

/** Test seam: records events instead of sending them; returns a restore function. */
export function setCoachEventSink(next: CoachEventSink | null): () => void {
  const previous = sink;
  sink = next;
  return () => {
    sink = previous;
  };
}

async function getCapturer(): Promise<Capturer | null> {
  if (capturer !== undefined) return capturer;
  const key = process.env.POSTHOG_PROJECT_KEY || process.env.NEXT_PUBLIC_POSTHOG_KEY;
  if (!key) {
    capturer = null;
    return capturer;
  }
  const { PostHog } = await import("posthog-node");
  capturer = new PostHog(key, {
    host: process.env.POSTHOG_HOST || "https://us.i.posthog.com",
    flushAt: 1,
    flushInterval: 0,
    disableGeoip: true,
  });
  return capturer;
}

function appEnv(): "local" | "dev" | "test" | "production" {
  const env = process.env.NEXT_PUBLIC_APP_ENV;
  return env === "dev" || env === "test" || env === "production" ? env : "local";
}

/**
 * Sends one coach server event (validated against the registry first; an invalid property set is dropped and
 * reported as a Sentry warning with the event name only). Resolves `true` when the event was accepted.
 */
export async function captureCoachServerEvent<N extends CoachServerEventName>(
  event: N,
  props: z.input<CoachServerEvents[N]>,
  distinctId: string,
): Promise<boolean> {
  try {
    const parsed = coachServerEvents[event].safeParse(props);
    if (!parsed.success) {
      withSentry((Sentry) => Sentry.captureMessage("coach.telemetry_invalid", { level: "warning", tags: { event } }));
      return false;
    }
    const properties = { ...(parsed.data as Record<string, unknown>), app_env: appEnv() };
    if (sink) {
      sink(event, properties, distinctId);
      return true;
    }
    const client = await getCapturer();
    if (!client) return true;
    client.capture({ distinctId, event, properties });
    await client.flush();
    return true;
  } catch {
    // Telemetry never fails a request.
    return false;
  }
}

// ── Sentry ─────────────────────────────────────────────────────────────────────────────────────────────────────
export const COACH_METRICS = [
  "coach.first_sentence_ms",
  "coach.answer_ms",
  "coach.cost_micro_usd",
  "coach.cache_read_ratio",
  "coach.tool_ms",
  "coach.stop_latency_ms",
  "coach.context_ms",
  "coach.hint_ms",
] as const;
export type CoachMetric = (typeof COACH_METRICS)[number];

const UNITS: Partial<Record<CoachMetric, "millisecond" | "ratio" | "none">> = {
  "coach.cost_micro_usd": "none",
  "coach.cache_read_ratio": "ratio",
};

/** A distribution sample (attributes are enums and small numbers only). */
export function coachDistribution(name: CoachMetric, value: number, attributes: Record<string, string> = {}): void {
  withSentry((Sentry) => Sentry.metrics.distribution(name, value, { unit: UNITS[name] ?? "millisecond", attributes }));
}

/** A counter: `coach.verify_fail` (by rule), `coach.fallback` (by reason), `coach.hint` (by level and source). */
export function coachCount(name: "coach.verify_fail" | "coach.fallback" | "coach.hint", attributes: Record<string, string>): void {
  withSentry((Sentry) => Sentry.metrics.count(name, 1, { attributes }));
}

export type SpanAttributes = Record<string, string | number | boolean>;
/** Sets attributes on the running span once they are known (tokens, stop reason, …); a no-op without Sentry. */
export type SpanSetter = (attributes: SpanAttributes) => void;
const noSetter: SpanSetter = () => undefined;

/**
 * A `coach.*` or `llm.*` span (§10.2), the child of the active span (the `coach.request` root of an answer, else the
 * request's own span). `fn` gets a setter for attributes known only at the end. Without Sentry it just runs `fn`.
 */
export function coachSpan<T>(name: `coach.${string}` | `llm.${string}`, attributes: SpanAttributes, fn: (set: SpanSetter) => Promise<T>): Promise<T> {
  const Sentry = loadedSentry();
  if (!Sentry) return fn(noSetter);
  return Sentry.startSpan({ name, op: name.startsWith("llm.") ? "llm" : "coach", attributes }, (span) =>
    fn((a) => {
      try {
        span.setAttributes(a);
      } catch {
        // Telemetry never breaks the answer.
      }
    }),
  );
}

/**
 * The `coach.request` root of one CO-3/CO-4 answer (§10.2), tagged with the request's `x-request-id`. It outlives the
 * route handler: the stream is still running when the Response returns, so `fn` gets `end`, which the stream calls
 * with the outcome once the row is persisted. A request that fails before the stream (a 4xx) ends it at once.
 */
export async function coachRequestSpan<T>(
  ctx: { requestId: string },
  attributes: SpanAttributes,
  fn: (end: SpanSetter) => Promise<T>,
): Promise<T> {
  const Sentry = loadedSentry();
  if (!Sentry) return fn(noSetter);
  return Sentry.startSpanManual({ name: "coach.request", op: "coach", attributes: { ...attributes, request_id: ctx.requestId.slice(0, 64) } }, async (span) => {
    let ended = false;
    const end: SpanSetter = (a) => {
      if (ended) return;
      ended = true;
      try {
        span.setAttributes(a);
        span.end();
      } catch {
        // Telemetry never breaks the answer.
      }
    };
    try {
      return await fn(end);
    } catch (error) {
      end({ status: "rejected" });
      throw error;
    }
  });
}

/**
 * A span for work already done, from `startMs` to `endMs` (epoch ms): `coach.verify`, whose sentences are checked one
 * by one while the model streams, is reported once per draft with its totals.
 */
export function coachSpanDone(name: `coach.${string}`, attributes: SpanAttributes, startMs: number, endMs: number): void {
  const Sentry = loadedSentry();
  if (!Sentry) return;
  try {
    Sentry.startInactiveSpan({ name, op: "coach", attributes, startTime: startMs / 1000 }).end(endMs / 1000);
  } catch {
    // Telemetry never breaks the answer.
  }
}

/**
 * Plan §9.1 / §10.2 / R13: a thread's 2nd or later message with prompt caching on and 0 cache-read tokens raises a
 * sampled Sentry warning (the system prompt and facts are byte-identical across a thread, so a cache miss there means
 * the cache markers are not being honoured: the model or provider has no caching, or the prefix changed). Only for the
 * OpenRouter provider (the mock's token counts are estimates). Returns whether it was captured.
 */
export const ZERO_CACHE_READ_SAMPLE = 0.1;
export function reportZeroCacheRead(
  input: { provider: string; promptCache: boolean; historyPairs: number; promptTokens: number; cacheReadTokens: number; model: string | null },
  random: () => number = Math.random,
): boolean {
  if (input.provider !== "openrouter" || !input.promptCache || input.historyPairs < 1) return false;
  if (input.promptTokens <= 0 || input.cacheReadTokens > 0) return false;
  if (random() >= ZERO_CACHE_READ_SAMPLE) return false;
  withSentry((Sentry) =>
    Sentry.captureMessage("coach.zero_cache_read", {
      level: "warning",
      tags: { model: (input.model ?? "unknown").slice(0, 100) },
      extra: { historyPairs: input.historyPairs, promptTokens: input.promptTokens },
    }),
  );
  return true;
}

/**
 * A served model with neither `usage.cost` nor a `COACH_MODEL_PRICES` entry: the call is charged at
 * `UNKNOWN_MODEL_PRICE` (P7-R34; never blocks), and this warning names the model so the owner adds a price.
 */
export function reportCostUnknown(models: readonly string[], where: string): void {
  if (models.length === 0) return;
  withSentry((Sentry) =>
    Sentry.captureMessage("coach.cost_unknown", { level: "warning", tags: { where, model: models[0]!.slice(0, 100) }, extra: { models } }),
  );
}

/** `COACH_MODEL_PRICES` did not parse (the fallback price table is off until it is fixed). */
export function reportPriceTableInvalid(message: string): void {
  withSentry((Sentry) => Sentry.captureMessage("coach.price_table_invalid", { level: "warning", extra: { message: message.slice(0, 300) } }));
}

/** The global daily breaker tripped (plan §8.9, §10.2 alert "any"): Sentry + the `coach_breaker_tripped` event. */
export async function reportBreakerTripped(input: { spentMicroUsd: number; budgetMicroUsd: number; distinctId: string }): Promise<void> {
  const spendUsd = Math.round(input.spentMicroUsd) / 1_000_000;
  const budgetUsd = Math.round(input.budgetMicroUsd) / 1_000_000;
  withSentry((Sentry) => Sentry.captureMessage("coach.breaker_tripped", { level: "warning", extra: { spendUsd, budgetUsd } }));
  await captureCoachServerEvent("coach_breaker_tripped", { spendUsd, budgetUsd }, input.distinctId);
}

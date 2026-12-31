// Server-side Sentry metrics of Phase 10 (plan §10.2; FIX-1 verify-1 M10): `billing.details.degraded`,
// `billing.provider.latency_ms{call, ok}` (BILLING_PROVIDER_LATENCY_METRIC), `prefs.patch.conflicts`. The SDK is imported lazily (as lib/rate-limit-db.ts does),
// so a route that records nothing never loads it; a missing or failing SDK is ignored (metrics never break a request).
// A test seam records instead of sending.
import "server-only";
import { importSentry } from "@/lib/sentry/import";

export type ServerMetricKind = "count" | "distribution" | "gauge";
type Attributes = Record<string, string | number | boolean>;
type Recorder = (kind: ServerMetricKind, name: string, value: number, attributes: Attributes) => void;

let recorder: Recorder | null = null;
/** Test seam: records metrics instead of sending them; returns the restore function. */
export function setServerMetricRecorder(next: Recorder | null): () => void {
  const previous = recorder;
  recorder = next;
  return () => {
    recorder = previous;
  };
}

/** Every billing provider call's latency (lib/billing/timed-api.ts `timedBillingProvider`), success or failure. */
export const BILLING_PROVIDER_LATENCY_METRIC = "billing.provider.latency_ms";

/** The recorder `timedBillingProvider` takes: one distribution per provider call under its method name. */
export function recordBillingProviderLatency(call: string, ms: number, ok: boolean): void {
  serverMetric("distribution", BILLING_PROVIDER_LATENCY_METRIC, ms, { call, ok });
}

export function serverMetric(kind: ServerMetricKind, name: string, value: number, attributes: Attributes = {}): void {
  if (recorder) {
    recorder(kind, name, value, attributes);
    return;
  }
  void importSentry()
    .then((Sentry) => {
      if (kind === "count") Sentry.metrics.count(name, value, { attributes });
      else if (kind === "gauge") Sentry.metrics.gauge(name, value, { attributes });
      else Sentry.metrics.distribution(name, value, { attributes, unit: name.endsWith("_ms") ? "millisecond" : undefined });
    })
    .catch(() => undefined);
}

// `billing.dodo.latency_ms{call}` (phase-10 plan §10.2; FIX-1 verify-1 M10): every async method of the billing
// provider's API seam is timed, success or failure, under its method name (`listPayments`, `changePlan`, …). Pure: the
// recorder is injected (the real client records through lib/p10/metrics.server.ts). Provider-neutral: it wraps
// whatever object the seam returns.
export type LatencyRecorder = (call: string, ms: number, ok: boolean) => void;

export function timedProviderApi<T extends object>(api: T, record: LatencyRecorder, now: () => number = () => performance.now()): T {
  const out = {} as Record<string, unknown>;
  for (const [name, value] of Object.entries(api)) {
    if (typeof value !== "function") {
      out[name] = value;
      continue;
    }
    out[name] = async (...args: unknown[]) => {
      const started = now();
      try {
        const result = await (value as (...a: unknown[]) => Promise<unknown>).apply(api, args);
        record(name, Math.max(0, Math.round(now() - started)), true);
        return result;
      } catch (err) {
        record(name, Math.max(0, Math.round(now() - started)), false);
        throw err;
      }
    };
  }
  return out as T;
}

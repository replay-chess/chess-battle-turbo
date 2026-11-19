// Client telemetry of the openings surfaces (P8 plan §10.1: S9 catalogue, S10 stepper, S11 guide and drill). The event
// shapes are the registry's (`@repo/analytics` events/learn.ts); this module imports TYPES only, so zod never reaches a
// public chunk. Same rules as P5's trackTrain(): the e2e telemetry sink first (test builds), PostHog only when it is
// loaded and never on a `/dev/**` demo route, never throws. Properties are closed: lengths, counts, slugs, kinds — never
// the query text, a move or a FEN.
import type { EventProps, LearnClientEventName } from "@repo/analytics";
import { capturePosthog } from "@/lib/analytics/posthog-client";
import { pushToTelemetrySink } from "@/lib/analytics/shell-events";

export function trackLearn<N extends LearnClientEventName>(name: N, props: EventProps<N>): void {
  try {
    pushToTelemetrySink(name, props as Record<string, unknown>);
    if (typeof window === "undefined") return;
    const p = window.location.pathname;
    if (p === "/dev" || p.startsWith("/dev/")) return;
    capturePosthog(name, props as Record<string, unknown>);
  } catch {
    // Telemetry never breaks a page.
  }
}

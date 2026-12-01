// Hub client telemetry (phase-09 plan §10.1). Types only from `@repo/analytics` (zod never reaches the bundle); the e2e
// sink validates the captured events against the schemas. Never a query text, a name or a FEN. Never throws; nothing
// is sent from the /dev demo routes.
import type { EventProps, PlayClientEventName } from "@repo/analytics";
import { capturePosthog } from "@/lib/analytics/posthog-client";
import { pushToTelemetrySink } from "@/lib/analytics/shell-events";

export function trackHub<N extends PlayClientEventName>(name: N, props: EventProps<N>): void {
  try {
    if (typeof window === "undefined") return;
    const p = window.location.pathname;
    if (p === "/dev" || p.startsWith("/dev/")) return;
    pushToTelemetrySink(name, props as Record<string, unknown>);
    capturePosthog(name, props as Record<string, unknown>);
  } catch {
    // Telemetry never breaks the page.
  }
}

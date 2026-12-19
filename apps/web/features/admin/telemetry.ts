// Admin console telemetry, client side (phase-12 plan §10.1 admin rows). Every event is declared in `@repo/analytics`
// (src/events/admin.ts); this module imports TYPES only, so zod never reaches the admin chunks. Same rules as
// trackSettings(): the e2e telemetry sink first, PostHog only when loaded and not on a `/dev/**` demo route, never throws.
// Properties are enums and field NAMES only (never a FEN, a name or a ref).
import type { EventProps, adminClientEvents } from "@repo/analytics";
import { capturePosthog } from "@/lib/analytics/posthog-client";
import { pushToTelemetrySink } from "@/lib/analytics/shell-events";

export type AdminEventName = keyof typeof adminClientEvents;

export function trackAdmin<N extends AdminEventName>(name: N, props: EventProps<N>): void {
  try {
    if (typeof window === "undefined") return;
    const p = window.location.pathname;
    if (p === "/dev" || p.startsWith("/dev/")) return;
    pushToTelemetrySink(name, props as Record<string, unknown>);
    capturePosthog(name, props as Record<string, unknown>);
  } catch {
    // Telemetry never breaks the admin console.
  }
}

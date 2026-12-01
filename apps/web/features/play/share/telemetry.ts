// Shared-position telemetry (phase-09 plan §10.1: `shared_position_created`, `_viewed`, `_play`, `_revoked`). Every
// event is declared in `@repo/analytics` (src/events/play.ts); this module imports TYPES only, so zod never reaches the
// page's chunk. The e2e sink first, PostHog only when loaded and not on a `/dev/**` demo route; never throws. Never a
// FEN, a note or a code (the registry's closed schemas refuse them).
import type { EventProps, PlayClientEventName } from "@repo/analytics";
import { capturePosthog } from "@/lib/analytics/posthog-client";
import { pushToTelemetrySink } from "@/lib/analytics/shell-events";

export type ShareEventName = Extract<
  PlayClientEventName,
  "shared_position_created" | "shared_position_viewed" | "shared_position_play" | "shared_position_revoked"
>;

export function trackShare<N extends ShareEventName>(name: N, props: EventProps<N>): void {
  try {
    pushToTelemetrySink(name, props as Record<string, unknown>);
    if (typeof window === "undefined") return;
    const p = window.location.pathname;
    if (p === "/dev" || p.startsWith("/dev/")) return;
    capturePosthog(name, props as Record<string, unknown>);
  } catch {
    // Telemetry never breaks the page.
  }
}

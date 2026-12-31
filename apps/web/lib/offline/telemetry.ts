// Offline and update-prompt telemetry (phase-11 plan §10.1; registries packages/analytics/src/events/{offline,pwa}.ts).
// Types only from @repo/analytics (zod never reaches the browser bundle). Like trackSystem(): the test sink first,
// then PostHog when loaded (it queues until then), never on /dev demos, never throws. Used by the static /offline page
// (no providers), so it imports nothing heavy.
import type { EventProps } from "@repo/analytics";
import { capturePosthog } from "@/lib/analytics/posthog-client";
import { pushToTelemetrySink } from "@/lib/analytics/shell-events";

export type OfflineEventName =
  | "offline_viewed"
  | "offline_item_opened"
  | "offline_back_online"
  | "pwa_update_shown"
  | "pwa_update_applied"
  | "pwa_update_later"
  | "pwa_launch";

export function trackOffline<N extends OfflineEventName>(name: N, props: EventProps<N>): void {
  try {
    pushToTelemetrySink(name, props as Record<string, unknown>);
    if (typeof window !== "undefined" && /^\/dev(\/|$)/.test(window.location.pathname)) return;
    capturePosthog(name, props as Record<string, unknown>);
  } catch {
    // Telemetry never breaks the UI.
  }
}

/**
 * `offline_back_online`'s bucket. The same rule as @repo/analytics `offlineMsBucket` (telemetry.test.ts checks they
 * agree), written here because importing the registry module would bring zod into the page bundle.
 */
export function offlineBucket(ms: number): "lt_10s" | "lt_1m" | "lt_10m" | "lt_1h" | "gte_1h" {
  if (ms < 10_000) return "lt_10s";
  if (ms < 60_000) return "lt_1m";
  if (ms < 600_000) return "lt_10m";
  if (ms < 3_600_000) return "lt_1h";
  return "gte_1h";
}

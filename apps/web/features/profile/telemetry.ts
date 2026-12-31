// Profile and profile-edit telemetry, client side (phase-10 plan §10.1 "Profile", "Edit"). Same rules as
// trackSettings(): every event is declared in `@repo/analytics` (src/events/account.ts) and this module imports TYPES
// only (zod never reaches the profile chunks); the e2e telemetry sink first, then PostHog (posthog-client loads
// posthog-js itself on first use and only with consent), never on a `/dev/**` demo route; never throws. Properties
// are enums, counts and booleans: never a username, a search query, a bio or a note.
import type { EventProps, accountClientEvents } from "@repo/analytics";
import { capturePosthog } from "@/lib/analytics/posthog-client";
import { pushToTelemetrySink } from "@/lib/analytics/shell-events";

export type ProfileEventName = Extract<
  keyof typeof accountClientEvents,
  | `profile_${string}`
  | `games_${string}`
  | `player_${string}`
  | "h2h_review_clicked"
  | "guest_profile_cta_clicked"
  | `avatar_${string}`
>;

export function trackProfile<N extends ProfileEventName>(name: N, props: EventProps<N>): void {
  try {
    pushToTelemetrySink(name, props as Record<string, unknown>);
    if (typeof window === "undefined") return;
    const p = window.location.pathname;
    if (p === "/dev" || p.startsWith("/dev/")) return;
    capturePosthog(name, props as Record<string, unknown>);
  } catch {
    // Telemetry never breaks a profile.
  }
}

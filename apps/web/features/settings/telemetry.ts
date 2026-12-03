// Settings telemetry, client side (phase-10 plan §10.1 "Settings"). Every event is declared in `@repo/analytics`
// (src/events/account.ts); this module imports TYPES only, so zod never reaches the settings chunks. Same rules as
// trackCoach(): the e2e telemetry sink first, PostHog only when loaded and not on a `/dev/**` demo route, never throws.
// Properties are keys and enums only: `settings_changed` carries the leaf KEYS that changed, never their values.
import type { EventProps, accountClientEvents } from "@repo/analytics";
import { capturePosthog } from "@/lib/analytics/posthog-client";
import { pushToTelemetrySink } from "@/lib/analytics/shell-events";

export type SettingsEventName = keyof typeof accountClientEvents;

export function trackSettings<N extends SettingsEventName>(name: N, props: EventProps<N>): void {
  try {
    pushToTelemetrySink(name, props as Record<string, unknown>);
    if (typeof window === "undefined") return;
    const p = window.location.pathname;
    if (p === "/dev" || p.startsWith("/dev/")) return;
    capturePosthog(name, props as Record<string, unknown>);
  } catch {
    // Telemetry never breaks Settings.
  }
}

/** Prefs section → the Settings section it belongs to (the analytics enum). `play` has none (the hub's own events). */
const SECTION_OF = {
  board: "board",
  pieces: "pieces",
  sound: "sounds",
  appearance: "appearance",
  notifications: "notifications",
} as const;
export type SettingsSection = (typeof SECTION_OF)[keyof typeof SECTION_OF] | "training" | "account" | "connected" | "membership";

/**
 * One `settings_changed` per section of a saved PATCH: the leaf paths ("board.theme",
 * "notifications.channels.challenge.push") grouped by section, the section prefix dropped ("channels.challenge.push").
 */
export function settingsChangedEvents(paths: readonly string[]): { section: SettingsSection; keys: string[] }[] {
  const by = new Map<SettingsSection, string[]>();
  for (const path of paths) {
    const [head, ...rest] = path.split(".");
    const section = SECTION_OF[head as keyof typeof SECTION_OF];
    if (!section || !rest.length) continue;
    const list = by.get(section) ?? [];
    const key = rest.join(".");
    if (!list.includes(key) && list.length < 40) list.push(key);
    by.set(section, list);
  }
  return [...by].map(([section, keys]) => ({ section, keys }));
}

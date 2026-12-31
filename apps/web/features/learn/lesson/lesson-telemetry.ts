// Lesson client telemetry (phase-08 plan §10.1 S7/S8 "C" rows): the e2e sink first, PostHog when loaded and not on a
// `/dev/**` demo route, never throws. Types only from @repo/analytics, so zod stays out of the bundle. Its own module so
// the complete page (S8) does not load the outbox with it.
import type { EventProps, LearnClientEventName } from "@repo/analytics";
import { capturePosthog } from "@/lib/analytics/posthog-client";
import { pushToTelemetrySink } from "@/lib/analytics/shell-events";

/** Sampled events (plan §10.1: 10 %, 100 % under the e2e sink). */
const SAMPLED: ReadonlySet<string> = new Set(["learn_lesson_story_toggled", "learn_lesson_speed_changed"]);

export function trackLesson<N extends LearnClientEventName>(name: N, props: EventProps<N>, random: () => number = Math.random): void {
  try {
    pushToTelemetrySink(name, props as Record<string, unknown>);
    if (typeof window === "undefined") return;
    const p = window.location.pathname;
    if (p === "/dev" || p.startsWith("/dev/")) return;
    if (SAMPLED.has(name) && random() >= 0.1) return;
    capturePosthog(name, props as Record<string, unknown>);
  } catch {
    // Telemetry never breaks a lesson.
  }
}

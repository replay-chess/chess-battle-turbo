// Server-side lesson events (phase-08 plan §10.1 "S" rows of LRN-2): `learn_lesson_started`, `learn_lesson_checkpoint`,
// `learn_lesson_completed`, sent with posthog-node inside `after()` so telemetry never delays or fails the write.
// Validated against the `@repo/analytics` registry first (closed property sets: a slug, counts, a result; never a move,
// a FEN or a name). `distinct_id` is the member's public ref. Skipped when no PostHog key is configured; the e2e
// PostHog sink receives them through POSTHOG_HOST like every other server event.
import "server-only";
import { learnServerEvents, type EventProps, type LearnServerEventName } from "@repo/analytics";
import { serverAppEnv, serverCapturer } from "@/lib/analytics/server-capture";

export type LessonServerEvent = Extract<LearnServerEventName, "learn_lesson_started" | "learn_lesson_checkpoint" | "learn_lesson_completed">;
export type LearnEventSink = (event: LessonServerEvent, properties: Record<string, unknown>, distinctId: string) => void;

let sink: LearnEventSink | null = null;

/** Test seam: records events instead of sending them; returns a restore function. */
export function setLearnEventSink(next: LearnEventSink | null): () => void {
  const previous = sink;
  sink = next;
  return () => {
    sink = previous;
  };
}

/** Sends a batch of lesson events in order. Call it inside `after()`. Never throws; an event that fails its schema is dropped. */
export async function captureLessonEvents(
  events: readonly { [N in LessonServerEvent]: { event: N; props: EventProps<N> } }[LessonServerEvent][],
  distinctId: string,
): Promise<void> {
  if (!events.length) return;
  try {
    const client = sink ? null : await serverCapturer();
    for (const { event, props } of events) {
      const parsed = learnServerEvents[event].safeParse(props);
      if (!parsed.success) continue;
      const properties = { ...(parsed.data as Record<string, unknown>), app_env: serverAppEnv() };
      if (sink) sink(event, properties, distinctId);
      else client?.capture({ distinctId, event, properties });
    }
    await client?.flush();
  } catch {
    // Telemetry never fails a lesson write.
  }
}

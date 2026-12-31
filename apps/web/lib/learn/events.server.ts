// Server-side lesson events (phase-08 plan §10.1 "S" rows of LRN-2): `learn_lesson_started`, `learn_lesson_checkpoint`,
// `learn_lesson_completed`, sent with posthog-node inside `after()` so telemetry never delays or fails the write.
// Validated against the `@repo/analytics` registry first (closed property sets: a slug, counts, a result; never a move,
// a FEN or a name). `distinct_id` is the member's public ref. Skipped when no PostHog key is configured; the e2e
// PostHog sink receives them through POSTHOG_HOST like every other server event.
import "server-only";
import { learnServerEvents, type EventProps, type LearnServerEventName } from "@repo/analytics";

type Capturer = {
  capture(e: { distinctId: string; event: string; properties: Record<string, unknown> }): void;
  flush(): Promise<void>;
};

export type LessonServerEvent = Extract<LearnServerEventName, "learn_lesson_started" | "learn_lesson_checkpoint" | "learn_lesson_completed">;
export type LearnEventSink = (event: LessonServerEvent, properties: Record<string, unknown>, distinctId: string) => void;

let capturer: Capturer | null | undefined;
let sink: LearnEventSink | null = null;

/** Test seam: records events instead of sending them; returns a restore function. */
export function setLearnEventSink(next: LearnEventSink | null): () => void {
  const previous = sink;
  sink = next;
  return () => {
    sink = previous;
  };
}

async function getCapturer(): Promise<Capturer | null> {
  if (capturer !== undefined) return capturer;
  const key = process.env.POSTHOG_PROJECT_KEY || process.env.NEXT_PUBLIC_POSTHOG_KEY;
  if (!key) {
    capturer = null;
    return capturer;
  }
  const { PostHog } = await import("posthog-node");
  capturer = new PostHog(key, { host: process.env.POSTHOG_HOST || "https://us.i.posthog.com", flushAt: 1, flushInterval: 0, disableGeoip: true });
  return capturer;
}

function appEnv(): "local" | "dev" | "test" | "production" {
  const env = process.env.NEXT_PUBLIC_APP_ENV;
  return env === "dev" || env === "test" || env === "production" ? env : "local";
}

/** Sends a batch of lesson events in order. Call it inside `after()`. Never throws; an event that fails its schema is dropped. */
export async function captureLessonEvents(
  events: readonly { [N in LessonServerEvent]: { event: N; props: EventProps<N> } }[LessonServerEvent][],
  distinctId: string,
): Promise<void> {
  if (!events.length) return;
  try {
    const client = sink ? null : await getCapturer();
    for (const { event, props } of events) {
      const parsed = learnServerEvents[event].safeParse(props);
      if (!parsed.success) continue;
      const properties = { ...(parsed.data as Record<string, unknown>), app_env: appEnv() };
      if (sink) sink(event, properties, distinctId);
      else client?.capture({ distinctId, event, properties });
    }
    await client?.flush();
  } catch {
    // Telemetry never fails a lesson write.
  }
}

// Server-side review events from the web (phase-03 plan §10.1): `analysis_queued` when A3 created the job. Sent with
// posthog-node inside `after()`, `distinct_id` = the viewer's public ref, `app_env` on every event; validated against
// the registry schema first (`@repo/analytics` reviewServerEvents), so a wrong property set is dropped, not sent.
// Skipped when no PostHog key is configured (local dev, unit tests). Never throws.
import { reviewServerEvents } from "@repo/analytics";
import type { z } from "zod";
import { serverAppEnv, serverCapturer } from "@/lib/analytics/server-capture";

type ReviewServerEvents = typeof reviewServerEvents;
export type ReviewServerEventName = keyof ReviewServerEvents;

export type ReviewEventSink = (event: ReviewServerEventName, properties: Record<string, unknown>, distinctId: string) => void;

let sink: ReviewEventSink | null = null;

/** Test seam: records events instead of sending them; returns a restore function. */
export function setReviewEventSink(next: ReviewEventSink | null): () => void {
  const previous = sink;
  sink = next;
  return () => {
    sink = previous;
  };
}

/**
 * The distinct id of server events with no signed-in user behind them (the ISR render of `/r/<code>`). One constant:
 * a share code is a bearer capability, so it must never become a PostHog person (plan §10: distinct_id is
 * User.referenceId; anonymous server events share this id; FIX-1).
 */
export const ANONYMOUS_SERVER_DISTINCT_ID = "anonymous:server";

export async function captureReviewServerEvent<N extends ReviewServerEventName>(
  event: N,
  props: z.input<ReviewServerEvents[N]>,
  distinctId: string,
): Promise<void> {
  try {
    const parsed = reviewServerEvents[event].safeParse(props);
    if (!parsed.success) return;
    const properties = { ...(parsed.data as Record<string, unknown>), app_env: serverAppEnv() };
    if (sink) {
      sink(event, properties, distinctId);
      return;
    }
    const client = await serverCapturer();
    if (!client) return;
    client.capture({ distinctId, event, properties });
    await client.flush();
  } catch {
    // Telemetry never fails a request.
  }
}

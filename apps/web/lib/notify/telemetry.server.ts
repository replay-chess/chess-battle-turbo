// The notification server events of the web (phase-10 plan §10.1): `push_subscribed`, `notification_clicked`,
// `email_unsubscribed`. Validated against the @repo/analytics registry (a wrong property set is dropped), sent inside
// `after()` (`distinct_id` = the member's public ref, `app_env` on every event) when the account allows analytics
// (lib/analytics/server-capture.ts). Skipped without a PostHog key; never throws. The worker sends `notification_sent` / `_failed` itself.
import { EVENTS, isEventName, type AccountServerEventName } from "@repo/analytics";
import { serverAppEnv, serverCapturer } from "@/lib/analytics/server-capture";

type NotifyEventName = Extract<AccountServerEventName, "push_subscribed" | "notification_clicked" | "email_unsubscribed" | "milestone_awarded">;
export type NotifyEventSink = (event: NotifyEventName, properties: Record<string, unknown>, distinctId: string) => void;

let sink: NotifyEventSink | null = null;

/** Test seam: records validated events instead of sending them; returns a restore function. */
export function setNotifyEventSink(next: NotifyEventSink | null): () => void {
  const previous = sink;
  sink = next;
  return () => {
    sink = previous;
  };
}

export async function captureNotifyServerEvent(event: NotifyEventName, props: Record<string, unknown>, distinctId: string): Promise<boolean> {
  try {
    if (!isEventName(event)) return false;
    const parsed = (EVENTS[event] as unknown as { safeParse(v: unknown): { success: boolean; data?: unknown } }).safeParse(props);
    if (!parsed.success) return false;
    const properties = { ...(parsed.data as Record<string, unknown>), app_env: serverAppEnv() };
    if (sink) {
      sink(event, properties, distinctId);
      return true;
    }
    const client = await serverCapturer();
    if (!client) return true;
    client.capture({ distinctId, event, properties });
    await client.flush();
    return true;
  } catch {
    return false;
  }
}

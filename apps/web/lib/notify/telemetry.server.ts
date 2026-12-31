// The notification server events of the web (phase-10 plan §10.1): `push_subscribed`, `notification_clicked`,
// `email_unsubscribed`. Validated against the @repo/analytics registry (a wrong property set is dropped), sent with
// posthog-node inside `after()` (`distinct_id` = the member's public ref, `app_env` on every event), consent-exempt
// server events. Skipped without a PostHog key; never throws. The worker sends `notification_sent` / `_failed` itself.
import { EVENTS, isEventName, type AccountServerEventName } from "@repo/analytics";

type NotifyEventName = Extract<AccountServerEventName, "push_subscribed" | "notification_clicked" | "email_unsubscribed" | "milestone_awarded">;
export type NotifyEventSink = (event: NotifyEventName, properties: Record<string, unknown>, distinctId: string) => void;

type Capturer = { capture(e: { distinctId: string; event: string; properties: Record<string, unknown> }): void; flush(): Promise<void> };

let capturer: Capturer | null | undefined;
let sink: NotifyEventSink | null = null;

/** Test seam: records validated events instead of sending them; returns a restore function. */
export function setNotifyEventSink(next: NotifyEventSink | null): () => void {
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

export async function captureNotifyServerEvent(event: NotifyEventName, props: Record<string, unknown>, distinctId: string): Promise<boolean> {
  try {
    if (!isEventName(event)) return false;
    const parsed = (EVENTS[event] as unknown as { safeParse(v: unknown): { success: boolean; data?: unknown } }).safeParse(props);
    if (!parsed.success) return false;
    const properties = { ...(parsed.data as Record<string, unknown>), app_env: appEnv() };
    if (sink) {
      sink(event, properties, distinctId);
      return true;
    }
    const client = await getCapturer();
    if (!client) return true;
    client.capture({ distinctId, event, properties });
    await client.flush();
    return true;
  } catch {
    return false;
  }
}

// Server-side membership events (phase-10 plan §10.1 "Membership", the (S) rows): `membership_paused`,
// `membership_pause_cancelled`, `membership_resumed_now`, `membership_resumed`, `scheduled_change_cancelled`,
// `cancel_confirmed`, `plan_switch_confirmed`, `billing_degraded`. Validated against `@repo/analytics` first (a wrong
// property set is dropped, never sent), `distinct_id` = the member's public ref, `app_env` on every event; posthog-node
// in `after()`; skipped without a PostHog key; never throws. The e2e/int tests record them through the sink seam.
import "server-only";
import { accountServerEvents } from "@repo/analytics";
import type { z } from "zod";

type Events = typeof accountServerEvents;
export type MembershipServerEvent =
  | "membership_paused"
  | "membership_pause_cancelled"
  | "membership_resumed_now"
  | "membership_resumed"
  | "scheduled_change_cancelled"
  | "cancel_confirmed"
  | "plan_switch_confirmed"
  | "billing_degraded"
  | "payment_updated";
export type MembershipServerEventProps<N extends MembershipServerEvent> = z.input<Events[N]>;

export type MembershipEventSink = (event: MembershipServerEvent, properties: Record<string, unknown>, distinctId: string) => void;

type Capturer = { capture(e: { distinctId: string; event: string; properties: Record<string, unknown> }): void; flush(): Promise<void> };

let capturer: Capturer | null | undefined;
let sink: MembershipEventSink | null = null;

/** Test seam: records events instead of sending them; returns a restore function. */
export function setMembershipEventSink(next: MembershipEventSink | null): () => void {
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

export async function captureMembershipEvent<N extends MembershipServerEvent>(
  event: N,
  props: MembershipServerEventProps<N>,
  distinctId: string,
): Promise<void> {
  try {
    const schema = accountServerEvents[event] as unknown as { safeParse(v: unknown): { success: boolean; data?: unknown } };
    const parsed = schema.safeParse(props);
    if (!parsed.success) return;
    const properties = { ...(parsed.data as Record<string, unknown>), app_env: appEnv() };
    if (sink) {
      sink(event, properties, distinctId);
      return;
    }
    const client = await getCapturer();
    if (!client) return;
    client.capture({ distinctId, event, properties });
    await client.flush();
  } catch {
    // Telemetry never fails a membership action.
  }
}

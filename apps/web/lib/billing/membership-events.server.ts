// Server-side membership events (phase-10 plan §10.1 "Membership", the (S) rows): `membership_paused`,
// `membership_pause_cancelled`, `membership_resumed_now`, `membership_resumed`, `scheduled_change_cancelled`,
// `cancel_confirmed`, `plan_switch_confirmed`, `billing_degraded`. Validated against `@repo/analytics` first (a wrong
// property set is dropped, never sent), `distinct_id` = the member's public ref, `app_env` on every event; posthog-node
// in `after()`; skipped without a PostHog key; never throws. The e2e/int tests record them through the sink seam.
import "server-only";
import { accountServerEvents } from "@repo/analytics";
import type { z } from "zod";
import { serverAppEnv, serverCapturer } from "@/lib/analytics/server-capture";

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

let sink: MembershipEventSink | null = null;

/** Test seam: records events instead of sending them; returns a restore function. */
export function setMembershipEventSink(next: MembershipEventSink | null): () => void {
  const previous = sink;
  sink = next;
  return () => {
    sink = previous;
  };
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
    // Telemetry never fails a membership action.
  }
}

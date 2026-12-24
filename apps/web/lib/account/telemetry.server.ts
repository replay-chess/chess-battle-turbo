// The account server events of the web (phase-10 plan §10.1 "Account"): `data_export_requested`,
// `data_export_downloaded`, `account_delete_completed` (exactly once per deletion, `distinct_id` = the deleted
// member's old public ref) and `account_delete_failed {code}` (ME-15 refused or failed; FIX-1). Validated against the @repo/analytics registry (a wrong property set is dropped), sent
// inside `after()`, `app_env` on each, through the consent gate (lib/analytics/server-capture.ts): the export events
// need the stored consent, the deletion events are service events and go out without the ref. Skipped without a PostHog key; never
// throws. The worker sends `data_export_ready` itself. Same shape as lib/notify/telemetry.server.ts (WP3A).
import "server-only";
import { EVENTS, isEventName, type AccountServerEventName } from "@repo/analytics";
import { serverAppEnv, serverCapturer } from "@/lib/analytics/server-capture";

export type AccountEventName = Extract<
  AccountServerEventName,
  "data_export_requested" | "data_export_downloaded" | "account_delete_completed" | "account_delete_failed"
>;
export type AccountEventSink = (event: AccountEventName, properties: Record<string, unknown>, distinctId: string) => void;

let sink: AccountEventSink | null = null;

/** Test seam: records validated events instead of sending them; returns a restore function. */
export function setAccountEventSink(next: AccountEventSink | null): () => void {
  const previous = sink;
  sink = next;
  return () => {
    sink = previous;
  };
}

/** Sends one validated account server event. Returns false when it was dropped (unknown name, bad properties, error). */
export async function captureAccountServerEvent(event: AccountEventName, props: Record<string, unknown>, distinctId: string): Promise<boolean> {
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

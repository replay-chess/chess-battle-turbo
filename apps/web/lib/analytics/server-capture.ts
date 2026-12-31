// The web's server-side product events of fix-r28 (the "rendered" / API events that keep a visitor who declined
// analytics in feature usage, the acquisition and membership person properties). One helper for every server registry
// of @repo/analytics, in the shape of the older per-area helpers (lib/billing/server-events.ts,
// lib/accounts/telemetry.ts): posthog-node, `distinct_id` = the member's public ref, `app_env` on every event, GeoIP
// off. An event is sent only when
//   1. its name is a consent-exempt (server) event of the registry, and
//   2. its properties pass the event's strict schema (a wrong property set is dropped, never sent).
// Person properties (`$set`, `$set_once`) ride on the event after the check: they are PostHog's own keys, not event
// properties, and hold enums, dates (a day) and bands only. Call it from `after()`; it never throws. Skipped without a
// PostHog key (local dev, unit tests), where the test sink records it instead.
import { EVENTS, isConsentExempt, isEventName } from "@repo/analytics";

export type PersonValue = string | number | boolean | readonly string[];
export type PersonProps = {
  /** `$set`: overwritten on every event. */
  set?: Record<string, PersonValue>;
  /** `$set_once`: kept from the first event that carries it. */
  setOnce?: Record<string, PersonValue>;
};

export type ServerEventOptions = PersonProps & {
  /** No member behind the event (an anonymous contact message): PostHog creates no person profile for it. */
  anonymous?: boolean;
};

export type ServerEventSink = (event: string, properties: Record<string, unknown>, distinctId: string) => void;

type Capturer = { capture(e: { distinctId: string; event: string; properties: Record<string, unknown> }): void; flush(): Promise<void> };

let capturer: Capturer | null | undefined;
let sink: ServerEventSink | null = null;

/** Test seam: records validated events instead of sending them; returns a restore function. */
export function setServerEventSink(next: ServerEventSink | null): () => void {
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

export function serverAppEnv(): "local" | "dev" | "test" | "production" {
  const env = process.env.NEXT_PUBLIC_APP_ENV;
  return env === "dev" || env === "test" || env === "production" ? env : "local";
}

/** PostHog's person keys for an event (`$set`, `$set_once`), or nothing. */
export function personProperties(person: PersonProps | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (person?.set && Object.keys(person.set).length > 0) out.$set = person.set;
  if (person?.setOnce && Object.keys(person.setOnce).length > 0) out.$set_once = person.setOnce;
  return out;
}

/** The distinct id of an event with no member behind it. */
export const ANONYMOUS_DISTINCT_ID = "anonymous";

/** Validates against the registry, then sends (or hands to the test sink). Returns whether it was accepted. */
export async function captureServerEvent(
  event: string,
  props: Record<string, unknown>,
  distinctId: string,
  options: ServerEventOptions = {},
): Promise<boolean> {
  try {
    if (!isEventName(event) || !isConsentExempt(event)) return false;
    const parsed = (EVENTS[event] as unknown as { safeParse(v: unknown): { success: boolean; data?: unknown } }).safeParse(props);
    if (!parsed.success) return false;
    const properties: Record<string, unknown> = {
      ...(parsed.data as Record<string, unknown>),
      app_env: serverAppEnv(),
      ...(options.anonymous ? { $process_person_profile: false } : personProperties(options)),
    };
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

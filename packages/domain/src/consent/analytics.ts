// Server-side analytics and consent (docs/native/BACKEND-COMPLIANCE.md C1). One gate for every server that sends to
// PostHog (the web, the socket server, the worker): the answer to "may we send this?" is the account's stored choice
// (`user_settings.consent`, ConsentV1, written only by PUT /api/consent from the cookie bar, Settings and the apps).
//
//   the account allowed analytics  → the event goes out as it is, under the account's public reference
//   it did not, or never answered  → the event is dropped, unless the registry lists it as a service event
//                                    (@repo/analytics/service-events, each with its reason): then it goes out under
//                                    SERVICE_DISTINCT_ID, with no reference to the account and no person profile
//   no account behind it           → system ids ("system", "system:webhook:clerk", "anonymous:server") go out as
//                                    they are, without a person profile
//   the choice cannot be read      → treated as "did not allow" (fail closed)
//
// The rule lives here because the socket server depends on @repo/domain and not on the zod event registry.
import { Prisma } from "@repo/db";
import type { SqlClient } from "@repo/db/live";

/** The distinct id of a service event sent for an account that has not allowed analytics. */
export const SERVICE_DISTINCT_ID = "system:service";

export type ServerEvent = {
  distinctId: string;
  event: string;
  properties: Record<string, unknown>;
  /** When it happened (a queued event keeps its own time). */
  timestamp?: Date;
};

/** Which of these public account references allow analytics. */
export type AnalyticsConsentLookup = (refs: readonly string[]) => Promise<ReadonlySet<string>>;

export type AnalyticsGate = {
  allowed: AnalyticsConsentLookup;
  /** The registry's `isConsentExempt`; omitted: no event may go out without consent. */
  isServiceEvent?: (event: string) => boolean;
  /** The consent lookup failed (the events are treated as not allowed). */
  onError?: (error: unknown) => void;
};

/** An id that names no account. A public account reference is a cuid, which never has this form. */
export function isSystemDistinctId(id: string): boolean {
  return /^(?:system|anonymous)(?::|$)/.test(id);
}

export function analyticsConsentSql(refs: readonly string[]): Prisma.Sql {
  return Prisma.sql`
    SELECT u."referenceId" AS ref
      FROM users u
      JOIN user_settings s ON s."userId" = u.id
     WHERE u."referenceId" = ANY(${[...refs]}::text[])
       AND s.consent @> '{"v":1,"analytics":true}'::jsonb`;
}

/** The lookup over a Prisma-like client (the web and the socket server). One statement per batch of events. */
export function analyticsConsentLookup(db: Pick<SqlClient, "$queryRaw">): AnalyticsConsentLookup {
  return async (refs) => {
    if (refs.length === 0) return new Set();
    const rows = await db.$queryRaw<{ ref: string }[]>(analyticsConsentSql(refs));
    return new Set(rows.map((r) => r.ref));
  };
}

const withoutPerson = (e: ServerEvent, distinctId: string): ServerEvent => ({
  ...e,
  distinctId,
  // PostHog keeps no person profile for it.
  properties: { ...e.properties, $process_person_profile: false },
});

/** The events that may be sent, in order, as they may be sent (the table at the top). Never throws. */
export async function gateServerEvents(events: readonly ServerEvent[], gate: AnalyticsGate): Promise<ServerEvent[]> {
  const refs = [...new Set(events.map((e) => e.distinctId).filter((id) => !isSystemDistinctId(id)))];
  let allowed: ReadonlySet<string> = new Set();
  if (refs.length > 0) {
    try {
      allowed = await gate.allowed(refs);
    } catch (error) {
      gate.onError?.(error);
    }
  }
  return events.flatMap((e) => {
    if (isSystemDistinctId(e.distinctId)) return [withoutPerson(e, e.distinctId)];
    if (allowed.has(e.distinctId)) return [e];
    return gate.isServiceEvent?.(e.event) ? [withoutPerson(e, SERVICE_DISTINCT_ID)] : [];
  });
}

export type ConsentQueueOptions = AnalyticsGate & {
  /** Hands one permitted event to the PostHog client. */
  send: (event: ServerEvent) => void;
  /** How long an event waits for others, so a burst is one lookup. */
  delayMs?: number;
  /** A full batch is looked up at once. */
  maxBatch?: number;
  /** Beyond this many waiting events new ones are dropped (the database is not answering). */
  maxWaiting?: number;
  /** Runs the timer's lookup outside the caller's trace (the worker's Telemetry.untraced). */
  untraced?: <T>(fn: () => T) => T;
};

export type ConsentQueue = {
  /** Queues an event; never blocks and never throws. */
  push(event: ServerEvent): void;
  /** Looks up and sends everything queued so far. Never rejects. */
  drain(): Promise<void>;
};

/** The gate for callers that may not wait for a database read (the game server's reducer effects, the worker's jobs). */
export function createConsentQueue(options: ConsentQueueOptions): ConsentQueue {
  const { delayMs = 1_000, maxBatch = 100, maxWaiting = 2_000 } = options;
  const untraced = options.untraced ?? (<T,>(fn: () => T) => fn());
  let waiting: ServerEvent[] = [];
  let timer: ReturnType<typeof setTimeout> | null = null;
  let running: Promise<void> = Promise.resolve();

  const drain = (): Promise<void> => {
    if (timer) clearTimeout(timer);
    timer = null;
    // One batch after the other, so events keep their order.
    running = running.then(async () => {
      while (waiting.length > 0) {
        const batch = waiting.slice(0, maxBatch);
        waiting = waiting.slice(maxBatch);
        for (const event of await untraced(() => gateServerEvents(batch, options))) {
          try {
            options.send(event);
          } catch (error) {
            options.onError?.(error);
          }
        }
      }
    });
    return running;
  };

  return {
    push(event) {
      if (waiting.length >= maxWaiting) return;
      waiting.push({ ...event, timestamp: event.timestamp ?? new Date() });
      if (waiting.length >= maxBatch) void drain();
      else if (!timer) {
        timer = setTimeout(() => void drain(), delayMs);
        timer.unref?.();
      }
    },
    drain,
  };
}

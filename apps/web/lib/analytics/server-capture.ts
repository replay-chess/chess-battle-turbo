// The one way the web sends an event to PostHog from the server (docs/native/BACKEND-COMPLIANCE.md C1). Every sender
// (`lib/**/telemetry*.ts`, `server-events.ts`, …) asks serverCapturer() for a capturer, puts its events in and flushes
// inside `after()`. flush() passes them through the consent gate (@repo/domain/consent/analytics): the account's stored
// choice decides, one statement per flush; without consent an event is dropped, or, for the service events of
// @repo/analytics/service-events, sent without the account's reference. server-capture.test.ts fails when another
// module of the web imports posthog-node to send events.
//
// No key (local dev, unit tests): null, no client and no statement. Not `server-only`: the tsx contract tests load
// route modules that import the senders; nothing in the browser imports this.
import { isConsentExempt } from "@repo/analytics/service-events";
import { analyticsConsentLookup, gateServerEvents, type AnalyticsConsentLookup, type ServerEvent } from "@repo/domain/consent/analytics";

export type { ServerEvent };
export type ServerCapturer = {
  capture(event: ServerEvent): void;
  /** Checks the consent of the collected events and sends the permitted ones. */
  flush(): Promise<void>;
};

type Transport = { capture(event: ServerEvent): void; flush(): Promise<void> };
type Seams = { transport: Transport; allowed: AnalyticsConsentLookup };

let transport: Promise<Transport | null> | undefined;
let seams: Seams | null = null;

/** Test seam: a transport and a consent lookup instead of PostHog and the database; returns a restore function. */
export function setServerCaptureSeams(next: Seams | null): () => void {
  const previous = seams;
  seams = next;
  return () => {
    seams = previous;
  };
}

async function createTransport(): Promise<Transport | null> {
  const key = process.env.POSTHOG_PROJECT_KEY || process.env.NEXT_PUBLIC_POSTHOG_KEY;
  if (!key) return null;
  const { PostHog } = await import("posthog-node");
  return new PostHog(key, { host: process.env.POSTHOG_HOST || "https://us.i.posthog.com", flushAt: 1, flushInterval: 0, disableGeoip: true });
}

const storedConsent: AnalyticsConsentLookup = async (refs) => {
  const { prisma } = await import("@/lib/prisma");
  return analyticsConsentLookup(prisma)(refs);
};

/** `app_env` of every server event. */
export function serverAppEnv(): "local" | "dev" | "test" | "production" {
  const env = process.env.NEXT_PUBLIC_APP_ENV;
  return env === "dev" || env === "test" || env === "production" ? env : "local";
}

/** A capturer for one flush, or null when telemetry is off. Senders still catch: telemetry never fails a request. */
export async function serverCapturer(): Promise<ServerCapturer | null> {
  const target = seams?.transport ?? (await (transport ??= createTransport()));
  if (!target) return null;
  const allowed = seams?.allowed ?? storedConsent;
  let collected: ServerEvent[] = [];
  return {
    capture(event) {
      collected.push(event);
    },
    async flush() {
      const events = collected;
      collected = [];
      if (events.length === 0) return;
      for (const event of await gateServerEvents(events, { allowed, isServiceEvent: isConsentExempt })) target.capture(event);
      await target.flush();
    },
  };
}

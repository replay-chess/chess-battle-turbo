// `track()` (phase-11 plan §5.1 "Analytics track()", §10.1, D6; owner WP-G): the typed, consent-gated capture of every
// Phase 11 client event. The names and properties come from the one registry (@repo/analytics, src/events/<area>.ts);
// the import is type-only, so zod never reaches the browser.
//
// - Before analytics consent (NEXT_PUBLIC_CONSENT_BAR on) it does nothing: not PostHog, not the e2e sink
//   (lib/consent/store.ts `analyticsAllowed()`; both lower layers check it too).
// - After consent it mirrors the event into the e2e sink (test builds only) and captures it through the lazy PostHog
//   client, which queues until the client has loaded. `/dev/**` demo routes never reach PostHog.
// - fix-r28: while the consent bar is UNANSWERED (no stored choice yet) it holds the event in memory instead: up to
//   PENDING_MAX events with their name, properties and the time they happened (the buffer lives in
//   ./posthog-client.ts, so the per-area helpers that call `capturePosthog` directly are held the same way). Nothing is written to a cookie or to
//   storage and nothing is sent. `flushPendingEvents()` (lib/consent/apply.ts, when the visitor allows analytics)
//   sends them with their own timestamps; `dropPendingEvents()` (a rejection) and leaving the page forget them. A
//   visitor who already declined is never buffered. This keeps the first page's events (`landing_viewed`,
//   `auth_signup_viewed`) for the visitors who then accept, which is most of the top of the sign-up funnel.
// - It never throws.
import type { EventProps, P11ClientEventName } from "@repo/analytics";
import { analyticsAllowed } from "@/lib/consent/store";
import { PENDING_MAX, capturePosthog, dropPendingEvents, flushPendingEvents, holdPendingEvent, pendingEventCount } from "./posthog-client";
import { pushToTelemetrySink } from "./shell-events";

export type TrackOptions = {
  /** Design states on /dev/ui/** pass `demo` so a demo never records anything. */
  demo?: boolean;
};

function onDevRoute(): boolean {
  if (typeof window === "undefined") return false;
  const p = window.location.pathname;
  return p === "/dev" || p.startsWith("/dev/");
}

export { PENDING_MAX, dropPendingEvents, flushPendingEvents, pendingEventCount };

export function track<N extends P11ClientEventName>(name: N, props: EventProps<N>, opts: TrackOptions = {}): void {
  if (opts.demo) return;
  try {
    if (!analyticsAllowed()) {
      // Unanswered, in a browser, not a /dev demo: keep it for the answer. Declined: nothing, as before.
      if (typeof window !== "undefined" && !onDevRoute()) {
        const held = props as Record<string, unknown>;
        // The e2e sink sees the event when it is sent, as for an event tracked after the answer.
        holdPendingEvent(name, held, () => pushToTelemetrySink(name, held));
      }
      return;
    }
    const record = props as Record<string, unknown>;
    pushToTelemetrySink(name, record);
    if (onDevRoute()) return;
    capturePosthog(name, record);
  } catch {
    // Telemetry never breaks the UI.
  }
}

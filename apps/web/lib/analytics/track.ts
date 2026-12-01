// `track()` (phase-11 plan §5.1 "Analytics track()", §10.1, D6; owner WP-G): the typed, consent-gated capture of every
// Phase 11 client event. The names and properties come from the one registry (@repo/analytics, src/events/<area>.ts);
// the import is type-only, so zod never reaches the browser.
//
// - Before analytics consent (NEXT_PUBLIC_CONSENT_BAR on) it does nothing: not PostHog, not the e2e sink
//   (lib/consent/store.ts `analyticsAllowed()`; both lower layers check it too).
// - After consent it mirrors the event into the e2e sink (test builds only) and captures it through the lazy PostHog
//   client, which queues until the client has loaded. `/dev/**` demo routes never reach PostHog.
// - It never throws.
import type { EventProps, P11ClientEventName } from "@repo/analytics";
import { analyticsAllowed } from "@/lib/consent/store";
import { capturePosthog } from "./posthog-client";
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

export function track<N extends P11ClientEventName>(name: N, props: EventProps<N>, opts: TrackOptions = {}): void {
  if (opts.demo) return;
  try {
    if (!analyticsAllowed()) return;
    const record = props as Record<string, unknown>;
    pushToTelemetrySink(name, record);
    if (onDevRoute()) return;
    capturePosthog(name, record);
  } catch {
    // Telemetry never breaks the UI.
  }
}

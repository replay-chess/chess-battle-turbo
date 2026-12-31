// What the browser's Sentry may send before consent (fix-r4, staging 2026-12-15 finding 14; phase-11 plan D6, §8.5,
// §10.3 "Field performance", decision Q21 = No: "no anonymous Sentry performance metrics without consent").
//
// Measured on a production build with a fake DSN (the /monitoring tunnel intercepted in the browser): with consent
// rejected, a plain navigation with no error sent `session` envelopes (release health: one per page load and per
// in-app navigation, browserSessionIntegration) and `client_report` envelopes when the page was hidden; 10 % of
// pages also send a `transaction` (pageload / navigation spans), and `trace_metric` (lib/metrics.ts) and `log`
// (lib/logger.ts info/warn) items go whenever that code runs. Only error capture is essential (Q2, D6). This gate lets the essential items
// through always and everything else only with the analytics choice, read at send time (a withdrawal applies at once):
//
//   essential   event (errors), feedback, user_report, attachment (an error's)
//   analytics  session, sessions, transaction, span, profile, profile_chunk, trace_metric, statsd, metric_meta, log,
//               check_in, client_report, and anything unknown
//   replay      replay_event, replay_recording (the integration loads only with the replay choice; the gate checks too)
//
// Only with NEXT_PUBLIC_CONSENT_BAR on (instrumentation-client.ts); without the bar, today's behaviour is unchanged.
import { NO_CONSENT, readConsent, type ConsentChoice } from "@/lib/consent/cookie";

/** Item types sent without consent: error capture (Q2). */
export const ESSENTIAL_ITEM_TYPES: ReadonlySet<string> = new Set(["event", "feedback", "user_report", "attachment"]);
const REPLAY_ITEM_TYPES: ReadonlySet<string> = new Set(["replay_event", "replay_recording"]);

/** Whether an envelope item of `type` may leave the browser under `consent`. */
export function itemAllowed(type: string, consent: ConsentChoice): boolean {
  if (ESSENTIAL_ITEM_TYPES.has(type)) return true;
  if (REPLAY_ITEM_TYPES.has(type)) return consent.replay;
  return consent.analytics;
}

type Item = [{ type?: unknown }, ...unknown[]];
/** Sentry's envelope: `[headers, items]` (each item `[itemHeaders, payload]`). */
export type EnvelopeLike = [unknown, Item[]];

/** The envelope with only the items `consent` allows, or null when none is left (nothing is sent). */
export function filterEnvelope<E extends EnvelopeLike>(envelope: E, consent: ConsentChoice): E | null {
  const [headers, items] = envelope;
  const kept = items.filter((item) => itemAllowed(String(item?.[0]?.type ?? ""), consent));
  if (kept.length === 0) return null;
  return (kept.length === items.length ? envelope : ([headers, kept] as unknown as E));
}

/** The visitor's current choice from document.cookie (no choice yet = everything off). */
export function currentConsent(cookie: () => string | null = () => (typeof document === "undefined" ? null : document.cookie)): ConsentChoice {
  return readConsent(cookie()) ?? NO_CONSENT;
}

type TransportLike<E, R> = { send(envelope: E): PromiseLike<R>; flush(timeout?: number): PromiseLike<boolean> };

/**
 * Wraps Sentry's transport factory: every envelope is filtered at send time; an envelope with nothing allowed is
 * dropped without a request.
 */
export function consentGatedTransport<O, E extends EnvelopeLike, R extends object, T extends TransportLike<E, R>>(
  make: (options: O) => T & TransportLike<E, R>,
  consent: () => ConsentChoice = currentConsent,
): (options: O) => T {
  return (options) => {
    const inner = make(options);
    return {
      ...inner,
      // A dropped envelope answers like an accepted one without a request (Sentry reads no field of it).
      send: (envelope: E) => {
        const kept = filterEnvelope(envelope, consent());
        return kept ? inner.send(kept) : Promise.resolve({} as R);
      },
      flush: (timeout?: number) => inner.flush(timeout),
    };
  };
}

/** Client traces: the default rate with the analytics choice, none without it (Q21). */
export function consentTracesSampler(rate: number, consent: () => ConsentChoice = currentConsent): () => number {
  return () => (consent().analytics ? rate : 0);
}
